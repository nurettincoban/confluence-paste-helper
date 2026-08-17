// Confluence Paste Helper — main content script.
//
// Confluence's editor only uploads images that arrive on the clipboard as
// real files, and its paste parser understands a specific HTML dialect for
// panels and table layouts. This script intercepts enhanceable pastes inside
// the editor, optionally shows an options dialog, rewrites the clipboard
// HTML via PasteTransforms, and replays the content as synthetic paste
// chunks: HTML as text/html, each image as an image file.

const EDITOR_SELECTOR = '.ProseMirror, [contenteditable="true"]';
const HTML_CHUNK_DELAY_MS = 350;
const IMAGE_SETTLE_MS = 400;
const CARET_SETTLE_MS = 120;
const IMAGE_INSERT_TIMEOUT_MS = 20000;
const LOG_PREFIX = '[confluence-paste-helper]';

// Confluence's media plugin inserts the pasted image node asynchronously —
// at wherever the cursor is once its processing completes. Large images can
// take seconds, so a fixed delay isn't enough: paste the next chunk too
// early and every image lands at the end of the page. Instead, watch the
// editor until a new media node (or its uploading placeholder) shows up.
const MEDIA_NODE_SELECTOR = [
  '[data-node-type="mediaSingle"]',
  '.mediaSingleView-content-wrap',
  'div[class*="mediaSingle"]',
  '[data-testid*="media-card"]',
  '[data-testid*="media-file-card"]',
].join(', ');

document.addEventListener('paste', onPaste, true);

function onPaste(event) {
  // Synthetic pastes we dispatch ourselves have isTrusted === false.
  if (!event.isTrusted) return;

  const target = event.target instanceof Element ? event.target : null;
  const editor = target?.closest(EDITOR_SELECTOR);
  if (!editor) return;

  const clipboard = event.clipboardData;
  if (!clipboard) return;

  // Real files on the clipboard (screenshots): Confluence handles those.
  if ([...clipboard.items].some((item) => item.kind === 'file')) return;

  const html = clipboard.getData('text/html');
  if (!html) return;

  // Copies made inside a ProseMirror editor (e.g. another Confluence page in
  // edit mode) carry a lossless slice — native paste preserves it best.
  if (html.includes('data-pm-slice')) return;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const analysis = PasteTransforms.analyze(doc);
  if (!analysis.enhanceable) return; // fully native paste for boring content

  event.preventDefault();
  event.stopImmediatePropagation();

  routePaste(editor, doc, html, clipboard.getData('text/plain'), analysis).catch((err) => {
    console.error(`${LOG_PREFIX} enhanced paste failed, falling back to original HTML`, err);
    dispatchHtmlPaste(editor, html);
  });
}

async function routePaste(editor, doc, originalHtml, originalText, analysis) {
  const settings = await PasteSettings.load();
  let choices = settings;

  if (settings.showDialog) {
    choices = await PasteDialog.show(analysis, settings);
    if (choices === null) {
      console.info(`${LOG_PREFIX} paste cancelled`);
      return;
    }
    if (choices.plain) {
      dispatchRawPaste(editor, originalHtml, originalText);
      return;
    }
    await PasteSettings.save(choices);
  }

  PasteTransforms.apply(doc, choices);

  if (!choices.uploadImages || analysis.images === 0) {
    dispatchHtmlPaste(editor, doc.body.innerHTML);
    return;
  }

  const segments = segmentDocument(doc, choices);
  console.info(`${LOG_PREFIX} replaying paste as ${segments.length} chunk(s)`);
  await replaySegments(editor, segments);
}

// Split the transformed document into an ordered list of { type: 'html' }
// and { type: 'image' } segments. Range.cloneContents() handles partially-
// selected containers, so nesting stays valid even when an image sits deep
// inside lists or tables. A <figure> with a caption travels as one image
// segment so the caption text isn't duplicated in the HTML chunks.
function segmentDocument(doc, choices) {
  const segments = [];
  const range = doc.createRange();
  range.setStart(doc.body, 0);
  const consumed = new Set();

  for (const img of doc.body.querySelectorAll('img')) {
    const { boundary, caption } = PasteTransforms.imageBoundary(img);
    if (consumed.has(boundary)) continue;
    consumed.add(boundary);

    range.setEndBefore(boundary);
    pushHtmlSegment(doc, segments, range.cloneContents());
    segments.push({
      type: 'image',
      src: img.getAttribute('src') || '',
      caption: choices.keepCaptions ? caption : '',
      outerHTML: boundary.outerHTML,
    });
    range.setStartAfter(boundary);
  }

  range.setEnd(doc.body, doc.body.childNodes.length);
  pushHtmlSegment(doc, segments, range.cloneContents());
  return segments;
}

function pushHtmlSegment(doc, segments, fragment) {
  const container = doc.createElement('div');
  container.appendChild(fragment);
  const text = container.textContent;
  // Skip fragments that are pure structural leftovers around an image.
  if (text.trim() === '' && !container.querySelector('table, li, hr, video, iframe')) return;
  segments.push({ type: 'html', html: container.innerHTML, text });
}

async function replaySegments(editor, segments) {
  let imageIndex = 0;
  const imageTotal = segments.filter((s) => s.type === 'image').length;
  // Caption HTML waiting to be prepended to the next HTML chunk. Pasting a
  // caption on its own leaves the caret inside its paragraph, and ProseMirror
  // merges the next paste's first paragraph into the paragraph at the caret —
  // gluing caption and following text together. Shipping both in one paste
  // keeps them as separate paragraphs.
  let pendingCaptionHtml = '';
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    try {
    if (segment.type === 'html') {
      dispatchHtmlPaste(editor, pendingCaptionHtml + segment.html);
      pendingCaptionHtml = '';
      await sleep(HTML_CHUNK_DELAY_MS);
      continue;
    }

    imageIndex += 1;
    const mediaBefore = new Set(editor.querySelectorAll(MEDIA_NODE_SELECTOR));
    console.info(`${LOG_PREFIX} image ${imageIndex}/${imageTotal}: media nodes before = ${mediaBefore.size}`);
    const pasted = await pasteImageAsFile(editor, segment.src);
    if (!pasted) {
      // Keep the original markup (caption included) so nothing is lost.
      dispatchHtmlPaste(editor, segment.outerHTML);
      await sleep(HTML_CHUNK_DELAY_MS);
      continue;
    }
    const insertedMedia = await waitForMediaInsertion(editor, mediaBefore);
    let captionHandled = !segment.caption;
    if (insertedMedia) {
      // The editor re-renders media node views (e.g. after a caption edit),
      // detaching captured elements — keep a stable key to re-find this one.
      const mediaKey = mediaKeyOf(insertedMedia);
      if (segment.caption) {
        captionHandled = await tryNativeCaption(editor, insertedMedia, segment.caption, mediaKey);
      }
      // Confluence inserts the media node but leaves the caret BEFORE it, so
      // the next chunk would paste above the image, pushing every image to
      // the bottom of the page. Move the caret after the new media block;
      // ProseMirror syncs its selection from the DOM selection change.
      placeCaretAfter(editor, insertedMedia, mediaKey);
      await sleep(CARET_SETTLE_MS);
    } else {
      console.warn(
        `${LOG_PREFIX} media node not detected within ${IMAGE_INSERT_TIMEOUT_MS}ms — ` +
        'continuing; this image may land out of place'
      );
    }
    await sleep(IMAGE_SETTLE_MS);

    if (!captionHandled) {
      // Fallback: italic paragraph under the image.
      const captionHtml = `<p><em>${escapeHtml(segment.caption)}</em></p>`;
      const next = segments[i + 1];
      if (next && next.type === 'html') {
        pendingCaptionHtml = captionHtml;
      } else {
        // No following text to merge with, so a standalone paste is safe.
        dispatchHtmlPaste(editor, captionHtml, segment.caption);
        await sleep(HTML_CHUNK_DELAY_MS);
      }
    }
    } catch (err) {
      // One bad segment must never abort the replay (or worse, trigger a
      // full re-paste of the original HTML on top of partial content).
      console.error(`${LOG_PREFIX} segment ${i + 1}/${segments.length} failed — continuing`, err);
    }
  }
}

// Try to fill Confluence's real caption node under the image: select the
// media (which makes the editor render its caption slot), put the caret in
// the slot, and paste the caption text there. Returns true only when the
// caption text verifiably landed inside the media block.
async function tryNativeCaption(editor, mediaElement, caption, mediaKey) {
  try {
    let block = resolveMediaBlock(editor, mediaElement, mediaKey);
    if (!block) return false;
    let slot = findCaptionSlot(block);
    if (!slot) {
      clickElement(block.querySelector('img') || block); // selecting the media reveals the slot
      await sleep(250);
      block = resolveMediaBlock(editor, mediaElement, mediaKey);
      slot = block ? findCaptionSlot(block) : null;
    }
    if (!slot || !slot.isConnected) {
      console.info(`${LOG_PREFIX} no native caption slot found — using text fallback`);
      return false;
    }

    const doc = editor.ownerDocument;
    editor.focus();
    const range = doc.createRange();
    range.selectNodeContents(slot);
    range.collapse(false);
    const selection = doc.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    await sleep(CARET_SETTLE_MS);

    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', caption);
    dispatchPaste(editor, dataTransfer);
    await sleep(300);

    // The caption edit re-renders the node view — verify on a fresh lookup.
    block = resolveMediaBlock(editor, mediaElement, mediaKey);
    const landed = !!block && (block.textContent || '').includes(caption.slice(0, 20));
    console.info(`${LOG_PREFIX} native caption ${landed ? 'inserted' : 'did not land — using text fallback'}`);
    return landed;
  } catch (err) {
    console.warn(`${LOG_PREFIX} native caption attempt failed — using text fallback`, err);
    return false;
  }
}

// Stable identifier for a media element: the media UUID in its blob URL.
function mediaKeyOf(mediaElement) {
  const img = mediaElement.matches?.('img[src]')
    ? mediaElement
    : mediaElement.querySelector?.('img[src]');
  const match = (img?.getAttribute('src') || '').match(/[#&]id=([0-9a-f-]{36})/i);
  return match ? match[1] : null;
}

// Re-resolve the top-level block for a media element that may have been
// detached by an editor re-render. Falls back to the last media node in the
// editor as a best effort.
function resolveMediaBlock(editor, mediaElement, mediaKey) {
  let el = mediaElement?.isConnected ? mediaElement : null;
  if (!el && mediaKey) el = editor.querySelector(`img[src*="${mediaKey}"]`);
  if (!el) {
    const all = editor.querySelectorAll(MEDIA_NODE_SELECTOR);
    el = all[all.length - 1] || null;
  }
  return el ? el.closest('.ProseMirror > *') || el : null;
}

function findCaptionSlot(block) {
  return block.querySelector('figcaption, [data-caption], [data-testid*="caption"]');
}

function clickElement(el) {
  const rect = el.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    view: el.ownerDocument.defaultView,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  for (const type of ['mousedown', 'mouseup', 'click']) {
    el.dispatchEvent(new MouseEvent(type, init));
  }
}

function countMediaNodes(editor) {
  return editor.querySelectorAll(MEDIA_NODE_SELECTOR).length;
}

// Wait until a media node that wasn't in `beforeSet` appears; return the
// last new one in document order (the freshly inserted image), or null.
async function waitForMediaInsertion(editor, beforeSet) {
  // Diagnostic net: record what DOES get added to the editor while we wait,
  // so a selector mismatch is identifiable from the console output.
  const added = [];
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === 1 && added.length < 20) {
          const cls = node.getAttribute?.('class') || '';
          const testid = node.getAttribute?.('data-testid') || '';
          added.push(`<${node.tagName.toLowerCase()} class="${cls}" data-testid="${testid}">`);
        }
      }
    }
  });
  observer.observe(editor, { childList: true, subtree: true });

  const start = Date.now();
  const deadline = start + IMAGE_INSERT_TIMEOUT_MS;
  let inserted = null;
  while (Date.now() < deadline) {
    const current = editor.querySelectorAll(MEDIA_NODE_SELECTOR);
    if (current.length > beforeSet.size) {
      const fresh = [...current].filter((el) => !beforeSet.has(el));
      inserted = fresh[fresh.length - 1] || current[current.length - 1];
      break;
    }
    await sleep(150);
  }
  observer.disconnect();

  const elapsed = Date.now() - start;
  if (inserted) {
    console.info(`${LOG_PREFIX} media node detected after ${elapsed}ms`);
  } else {
    console.warn(
      `${LOG_PREFIX} NO media node detected in ${elapsed}ms. ` +
      'Elements added to the editor while waiting (selector candidates):',
      added.length ? added : '(none — insertion may happen elsewhere or later)'
    );
  }
  return inserted;
}

// Collapse the selection to just after the media node's top-level block.
// ProseMirror observes DOM selection changes and adopts them into its own
// state, so the next synthetic paste lands below the image instead of above.
function placeCaretAfter(editor, mediaElement, mediaKey) {
  const block = resolveMediaBlock(editor, mediaElement, mediaKey);
  if (!block) {
    console.warn(`${LOG_PREFIX} could not locate media block to place caret after`);
    return;
  }
  try {
    const doc = editor.ownerDocument;
    editor.focus();
    const range = doc.createRange();
    range.setStartAfter(block);
    range.collapse(true);
    const selection = doc.defaultView.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    console.info(`${LOG_PREFIX} caret placed after media block <${block.tagName.toLowerCase()}>`);
  } catch (err) {
    // Never let caret placement kill the replay — the next chunk may just
    // land one position off.
    console.warn(`${LOG_PREFIX} caret placement failed`, err);
  }
}

async function pasteImageAsFile(editor, src) {
  try {
    const file = await imageToFile(src);
    if (!file) return false;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    dispatchPaste(editor, dataTransfer);
    return true;
  } catch (err) {
    console.warn(`${LOG_PREFIX} could not fetch image, pasting original markup instead`, src, err);
    return false;
  }
}

async function imageToFile(src) {
  if (!src) return null;

  if (src.startsWith('data:')) {
    return dataUriToFile(src);
  }

  if (src.startsWith('http://') || src.startsWith('https://')) {
    // Cross-origin fetches are done by the service worker, which has
    // <all_urls> host permissions and sends cookies (needed for images
    // hosted on authenticated sites, e.g. another Confluence page).
    const res = await chrome.runtime.sendMessage({ type: 'fetch-image', url: src });
    if (!res?.ok) throw new Error(res?.error || 'no response from service worker');
    const bytes = base64ToBytes(res.base64);
    const mime = res.mime || 'image/png';
    return new File([bytes], fileNameFor(src, mime), { type: mime });
  }

  // blob: and relative URLs cannot be resolved from the target page.
  return null;
}

function dataUriToFile(uri) {
  const match = uri.match(/^data:([^;,]+)?((?:;[^;,]+)*),(.*)$/s);
  if (!match) return null;
  const mime = match[1] || 'text/plain';
  if (!mime.startsWith('image/')) return null;
  const isBase64 = (match[2] || '').includes(';base64');
  const bytes = isBase64
    ? base64ToBytes(match[3])
    : new TextEncoder().encode(decodeURIComponent(match[3]));
  return new File([bytes], fileNameFor('', mime), { type: mime });
}

function fileNameFor(src, mime) {
  try {
    const last = new URL(src).pathname.split('/').filter(Boolean).pop();
    if (last && /\.[a-z0-9]{2,5}$/i.test(last)) return decodeURIComponent(last);
  } catch {
    // not a parseable URL, fall through to the generated name
  }
  const ext = (mime.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/\+.*$/, '');
  return `pasted-image-${Math.random().toString(36).slice(2, 8)}.${ext}`;
}

function dispatchHtmlPaste(editor, html, text) {
  const dataTransfer = new DataTransfer();
  dataTransfer.setData('text/html', html);
  dataTransfer.setData('text/plain', text ?? htmlToText(html));
  dispatchPaste(editor, dataTransfer);
}

// The "plain paste" escape hatch: replay the clipboard exactly as copied.
function dispatchRawPaste(editor, html, text) {
  const dataTransfer = new DataTransfer();
  dataTransfer.setData('text/html', html);
  dataTransfer.setData('text/plain', text || htmlToText(html));
  dispatchPaste(editor, dataTransfer);
}

function dispatchPaste(editor, dataTransfer) {
  editor.focus();
  const event = new ClipboardEvent('paste', {
    clipboardData: dataTransfer,
    bubbles: true,
    cancelable: true,
  });
  editor.dispatchEvent(event);
}

function htmlToText(html) {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.textContent || '';
}

function escapeHtml(text) {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function base64ToBytes(base64) {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

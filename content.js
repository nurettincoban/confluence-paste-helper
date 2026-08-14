// Confluence Paste Helper
//
// Confluence's editor only uploads images that arrive on the clipboard as
// real files. A rich-HTML paste carries images as <img src="..."> references,
// which the editor silently drops. This script intercepts such pastes inside
// the editor, splits the HTML at each image, and replays the content as a
// sequence of synthetic paste events: HTML chunks as text/html, and each
// image fetched and re-pasted as an image file so Confluence uploads it.

const EDITOR_SELECTOR = '.ProseMirror, [contenteditable="true"]';
const HTML_CHUNK_DELAY_MS = 350;
const IMAGE_SETTLE_MS = 900;
const LOG_PREFIX = '[confluence-paste-helper]';

document.addEventListener('paste', onPaste, true);

function onPaste(event) {
  // Synthetic pastes we dispatch ourselves have isTrusted === false.
  if (!event.isTrusted) return;

  const target = event.target instanceof Element ? event.target : null;
  const editor = target?.closest(EDITOR_SELECTOR);
  if (!editor) return;

  const clipboard = event.clipboardData;
  if (!clipboard) return;

  // If the clipboard already carries real files (e.g. a screenshot),
  // Confluence handles those correctly on its own.
  if ([...clipboard.items].some((item) => item.kind === 'file')) return;

  const html = clipboard.getData('text/html');
  if (!html) return;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (!doc.body.querySelector('img')) return;

  event.preventDefault();
  event.stopImmediatePropagation();

  const segments = segmentDocument(doc);
  console.info(`${LOG_PREFIX} replaying paste as ${segments.length} chunk(s)`);

  replaySegments(editor, segments).catch((err) => {
    console.error(`${LOG_PREFIX} chunked paste failed, falling back to original HTML`, err);
    dispatchHtmlPaste(editor, html);
  });
}

// Split the parsed clipboard document into an ordered list of
// { type: 'html' } and { type: 'image' } segments. Range.cloneContents()
// handles partially-selected containers, so nesting stays valid even when
// an image sits deep inside lists or tables.
function segmentDocument(doc) {
  const segments = [];
  const range = doc.createRange();
  range.setStart(doc.body, 0);

  for (const img of doc.body.querySelectorAll('img')) {
    range.setEndBefore(img);
    pushHtmlSegment(doc, segments, range.cloneContents());
    segments.push({
      type: 'image',
      src: img.getAttribute('src') || '',
      outerHTML: img.outerHTML,
    });
    range.setStartAfter(img);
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
  for (const segment of segments) {
    if (segment.type === 'html') {
      dispatchHtmlPaste(editor, segment.html, segment.text);
      await sleep(HTML_CHUNK_DELAY_MS);
    } else {
      const pasted = await pasteImageAsFile(editor, segment.src);
      if (!pasted) {
        // Keep the original markup so nothing is lost, even if the image
        // itself could not be turned into a file.
        dispatchHtmlPaste(editor, segment.outerHTML);
      }
      await sleep(IMAGE_SETTLE_MS);
    }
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

function base64ToBytes(base64) {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

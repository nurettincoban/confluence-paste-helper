// Clipboard transform engine.
//
// Pure functions over the parsed clipboard Document: detect enhanceable
// content (images, captions, tables, callout-like blocks) and rewrite it
// into the HTML dialect Confluence's editor already understands:
//   <div data-panel-type="info|note|warning|error|success"> -> panel node
//   <table data-layout="wide|full-width" data-table-width="..."> -> table layout
// No DOM/UI dependencies here.

const PasteTransforms = (() => {
  const PANEL_TYPES = new Set(['info', 'note', 'warning', 'error', 'success']);

  // Class-token conventions -> Confluence panel type. Covers Bootstrap
  // alerts, admonitions, and generic callout/panel naming.
  const CLASS_TYPES = {
    'alert-info': 'info',
    'alert-primary': 'info',
    'alert-secondary': 'note',
    'alert-warning': 'warning',
    'alert-danger': 'error',
    'alert-error': 'error',
    'alert-success': 'success',
    'callout-info': 'info',
    'callout-note': 'note',
    'callout-tip': 'success',
    'callout-warning': 'warning',
    'callout-danger': 'error',
    'callout-error': 'error',
    'callout-success': 'success',
    'panel-info': 'info',
    'panel-note': 'note',
    'panel-warning': 'warning',
    'panel-danger': 'error',
    'panel-error': 'error',
    'panel-success': 'success',
    'admonition-note': 'info',
    'admonition-warning': 'warning',
    'admonition-tip': 'success',
    'admonition-danger': 'error',
    // bare names — only honored on block containers (see detectByClass)
    info: 'info',
    note: 'note',
    tip: 'success',
    hint: 'success',
    warning: 'warning',
    caution: 'warning',
    attention: 'warning',
    danger: 'error',
    error: 'error',
    important: 'note',
    success: 'success',
  };

  // GitHub-style blockquote alerts: > [!NOTE] ...
  const GITHUB_TYPES = {
    NOTE: 'info',
    TIP: 'success',
    IMPORTANT: 'note',
    WARNING: 'warning',
    CAUTION: 'error',
  };

  // Blocks that *start* with one of these markers.
  const EMOJI_TYPES = {
    'ℹ️': 'info',
    'ℹ': 'info',
    '💡': 'success',
    '✅': 'success',
    '📝': 'note',
    '⚠️': 'warning',
    '⚠': 'warning',
    '❗': 'error',
    '🚨': 'error',
  };
  const KEYWORD_TYPES = {
    info: 'info',
    note: 'info',
    tip: 'success',
    hint: 'success',
    success: 'success',
    important: 'note',
    warning: 'warning',
    caution: 'warning',
    error: 'error',
    danger: 'error',
  };
  const KEYWORD_RE = new RegExp(
    `^(${Object.keys(KEYWORD_TYPES).join('|')})\\s*[::]\\s*`,
    'i'
  );

  const BLOCK_TAGS = new Set(['DIV', 'ASIDE', 'SECTION', 'BLOCKQUOTE', 'P']);
  const FILENAME_RE = /\.(png|jpe?g|gif|webp|svg|bmp|tiff?)$/i;

  function analyze(doc) {
    const panelCandidates = detectPanelCandidates(doc);
    const convertiblePanels = panelCandidates.filter((c) => c.source !== 'native');

    const boundaries = new Set();
    let captions = 0;
    for (const img of doc.body.querySelectorAll('img')) {
      const { boundary, caption } = imageBoundary(img);
      if (boundaries.has(boundary)) continue;
      boundaries.add(boundary);
      if (caption) captions += 1;
    }

    const images = boundaries.size;
    const tables = doc.body.querySelectorAll('table').length;
    return {
      images,
      captions,
      tables,
      panelCandidates,
      convertiblePanels,
      enhanceable: images > 0 || tables > 0 || convertiblePanels.length > 0,
    };
  }

  // Layered detection, most specific first; outermost claimed element wins.
  function detectPanelCandidates(doc) {
    const candidates = [];
    for (const el of doc.body.querySelectorAll('*')) {
      if (candidates.some((c) => c.el.contains(el))) continue;
      if (!el.textContent.trim()) continue;
      const found = detectNative(el) || detectByClass(el) || detectGithubAlert(el) || detectLeadMarker(el);
      if (found) candidates.push({ el, ...found });
    }
    return candidates;
  }

  function detectNative(el) {
    const type = el.getAttribute?.('data-panel-type');
    return type && PANEL_TYPES.has(type) ? { type, source: 'native' } : null;
  }

  function detectByClass(el) {
    for (const token of el.classList) {
      const type = CLASS_TYPES[token.toLowerCase()];
      if (!type) continue;
      // Bare names ("note", "warning") only count on block containers to
      // avoid converting inline spans or layout classes by accident.
      const isPrefixed = token.includes('-');
      if (!isPrefixed && !BLOCK_TAGS.has(el.tagName)) continue;
      if (isPrefixed && !BLOCK_TAGS.has(el.tagName) && el.tagName !== 'TD') continue;
      return { type, source: 'class' };
    }
    return null;
  }

  function detectGithubAlert(el) {
    if (el.tagName !== 'BLOCKQUOTE') return null;
    const match = el.textContent.trimStart().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i);
    if (!match) return null;
    return { type: GITHUB_TYPES[match[1].toUpperCase()], source: 'github', prefix: match[0] };
  }

  function detectLeadMarker(el) {
    if (!BLOCK_TAGS.has(el.tagName)) return null;
    const text = el.textContent.trimStart();
    for (const [emoji, type] of Object.entries(EMOJI_TYPES)) {
      if (text.startsWith(emoji)) return { type, source: 'marker', prefix: emoji };
    }
    const match = text.match(KEYWORD_RE);
    if (match) return { type: KEYWORD_TYPES[match[1].toLowerCase()], source: 'marker', prefix: match[0] };
    return null;
  }

  // The element that travels as one unit with an image, plus its caption.
  function imageBoundary(img) {
    const figure = img.closest('figure');
    const figcaption = figure?.querySelector('figcaption');
    if (figure && figcaption) {
      return { boundary: figure, caption: figcaption.textContent.trim() };
    }
    return { boundary: img, caption: captionFromAttributes(img) };
  }

  function captionFromAttributes(img) {
    for (const value of [img.getAttribute('alt'), img.getAttribute('title')]) {
      const text = (value || '').trim();
      if (!text || FILENAME_RE.test(text) || !text.includes(' ')) continue;
      return text;
    }
    return '';
  }

  function apply(doc, options) {
    if (options.convertPanels) {
      for (const candidate of detectPanelCandidates(doc)) {
        convertToPanel(candidate);
      }
    }
    if (options.tableWidth === 'wide' || options.tableWidth === 'full-width') {
      const width = options.tableWidth === 'wide' ? '960' : '1800';
      for (const table of doc.body.querySelectorAll('table')) {
        // Set both dialects; older editors read data-layout, newer ones
        // read data-table-width. Whichever the parser knows wins.
        table.setAttribute('data-layout', options.tableWidth);
        table.setAttribute('data-table-width', width);
      }
    }
  }

  function convertToPanel({ el, type, source, prefix }) {
    if (source === 'native') return; // already in Confluence's dialect
    if (prefix) stripPrefix(el, prefix);

    const doc = el.ownerDocument;
    const panel = doc.createElement('div');
    panel.setAttribute('data-panel-type', type);
    if (el.tagName === 'P') {
      const p = doc.createElement('p');
      while (el.firstChild) p.appendChild(el.firstChild);
      panel.appendChild(p);
    } else {
      while (el.firstChild) panel.appendChild(el.firstChild);
    }
    el.replaceWith(panel);
  }

  // Remove a detected lead marker ("[!NOTE]", "Warning:", "⚠️") plus any
  // trailing separator. The marker may span text nodes (e.g. the keyword
  // sits inside <strong> while the following space is a sibling text node),
  // so consume it across the walker.
  function stripPrefix(el, prefix) {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let remaining = prefix.trim();
    let matching = false;
    let node;
    while ((node = walker.nextNode())) {
      if (!matching) {
        if (!node.data.trim()) continue;
        node.data = node.data.replace(/^\s+/, '');
        matching = true;
      }
      if (remaining) {
        const take = Math.min(remaining.length, node.data.length);
        if (node.data.slice(0, take) !== remaining.slice(0, take)) return; // unexpected content — leave it be
        node.data = node.data.slice(take);
        remaining = remaining.slice(take);
        if (remaining) continue; // marker continues in the next text node
      }
      node.data = node.data.replace(/^\s*[::]?\s*/, '');
      if (node.data) return;
      // node ended up empty — keep trimming into the next text node
    }
  }

  return { analyze, apply, imageBoundary };
})();

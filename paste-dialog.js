// In-page paste options dialog, rendered in a closed shadow root so
// Confluence's CSS can't touch it (and vice versa).
//
// PasteDialog.show(analysis, settings) resolves with:
//   - an options object (user clicked Paste)
//   - { plain: true }    (user chose a plain, untouched paste)
//   - null               (user cancelled — paste nothing)

const PasteDialog = (() => {
  const STYLE = `
    * { box-sizing: border-box; margin: 0; padding: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .backdrop { position: fixed; inset: 0; z-index: 2147483647;
        background: rgba(9, 30, 66, 0.45);
        display: flex; align-items: center; justify-content: center; }
    .card { background: #ffffff; color: #172b4d; width: 360px; max-width: 92vw;
        border-radius: 8px; padding: 20px; font-size: 14px;
        box-shadow: 0 8px 28px rgba(9, 30, 66, 0.35); }
    h1 { font-size: 15px; font-weight: 600; margin-bottom: 4px; }
    .summary { color: #6b778c; font-size: 12px; margin-bottom: 12px; }
    label { display: flex; gap: 8px; align-items: flex-start;
        padding: 5px 0; cursor: pointer; }
    input { margin-top: 2px; cursor: pointer; }
    fieldset { border: 0; padding: 6px 0 2px; }
    legend { font-size: 13px; padding-bottom: 2px; }
    .radios { display: flex; gap: 14px; }
    .radios label { padding: 2px 0; }
    .remember { border-top: 1px solid #ebecf0; margin-top: 10px; padding-top: 10px;
        font-size: 12px; color: #6b778c; }
    .buttons { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
    button { border: 0; border-radius: 4px; padding: 7px 12px; font-size: 13px;
        cursor: pointer; background: #f1f2f4; color: #172b4d; }
    button:hover { background: #e4e6ea; }
    button.primary { background: #0052cc; color: #ffffff; }
    button.primary:hover { background: #0747a6; }
    @media (prefers-color-scheme: dark) {
      .card { background: #22272b; color: #b6c2cf; }
      .summary, .remember { color: #8c9bab; }
      .remember { border-color: #3a424a; }
      button { background: #2c333a; color: #b6c2cf; }
      button:hover { background: #38414a; }
      button.primary { background: #579dff; color: #1d2125; }
      button.primary:hover { background: #85b8ff; }
    }
  `;

  function show(analysis, settings) {
    return new Promise((resolve) => {
      const host = document.createElement('div');
      const root = host.attachShadow({ mode: 'closed' });
      const convertible = analysis.convertiblePanels;

      root.innerHTML = `
        <style>${STYLE}</style>
        <div class="backdrop">
          <div class="card" role="dialog" aria-modal="true" aria-label="Confluence Paste Helper">
            <h1>Confluence Paste Helper</h1>
            <div class="summary">${summaryLine(analysis)}</div>
            ${analysis.images ? checkbox('uploadImages', `Upload ${plural(analysis.images, 'image')} as attachments`, settings.uploadImages) : ''}
            ${analysis.captions ? checkbox('keepCaptions', `Keep ${plural(analysis.captions, 'image caption')}`, settings.keepCaptions) : ''}
            ${convertible.length ? checkbox('convertPanels', `Convert callouts to panels (${countsByType(convertible)})`, settings.convertPanels) : ''}
            ${analysis.tables ? tableRadios(settings.tableWidth, analysis.tables) : ''}
            <label class="remember"><input type="checkbox" id="dontAsk"> Remember choices and don't ask again</label>
            <div class="buttons">
              <button id="cancel" type="button">Cancel</button>
              <button id="plain" type="button">Plain paste</button>
              <button id="paste" type="button" class="primary">Paste</button>
            </div>
          </div>
        </div>`;

      const $ = (sel) => root.querySelector(sel);
      const finish = (result) => {
        host.remove();
        resolve(result);
      };

      const collect = () => {
        const checked = (sel, fallback) => {
          const el = $(sel);
          return el ? el.checked : fallback;
        };
        return {
          uploadImages: checked('#uploadImages', settings.uploadImages),
          keepCaptions: checked('#keepCaptions', settings.keepCaptions),
          convertPanels: checked('#convertPanels', settings.convertPanels),
          tableWidth: $('input[name="tableWidth"]:checked')?.value ?? settings.tableWidth,
          showDialog: !$('#dontAsk').checked,
        };
      };

      $('#paste').addEventListener('click', () => finish(collect()));
      $('#plain').addEventListener('click', () => finish({ plain: true }));
      $('#cancel').addEventListener('click', () => finish(null));
      $('.backdrop').addEventListener('mousedown', (e) => {
        if (e.target === $('.backdrop')) finish(null);
      });

      $('.backdrop').addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        } else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
          e.preventDefault();
          finish(collect());
        } else if (e.key === 'Tab') {
          trapTab(e, $('.card'));
        }
      });

      document.documentElement.appendChild(host);
      $('#paste').focus();
    });
  }

  function trapTab(event, card) {
    const focusables = [...card.querySelectorAll('input, button')];
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && event.target === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function summaryLine(analysis) {
    const parts = [];
    if (analysis.images) {
      const cap = analysis.captions ? ` (${analysis.captions} captioned)` : '';
      parts.push(`${plural(analysis.images, 'image')}${cap}`);
    }
    if (analysis.convertiblePanels.length) {
      parts.push(`${plural(analysis.convertiblePanels.length, 'callout')} → panels`);
    }
    if (analysis.tables) parts.push(plural(analysis.tables, 'table'));
    return escapeHtml(parts.join(' · ')) || 'Nothing to enhance';
  }

  function countsByType(convertible) {
    const counts = {};
    for (const { type } of convertible) counts[type] = (counts[type] || 0) + 1;
    return Object.entries(counts)
      .map(([type, n]) => `${n} ${type}`)
      .join(', ');
  }

  function checkbox(id, label, isChecked) {
    return `<label><input type="checkbox" id="${id}" ${isChecked ? 'checked' : ''}> ${escapeHtml(label)}</label>`;
  }

  function tableRadios(current, count) {
    const option = (value, label) =>
      `<label><input type="radio" name="tableWidth" value="${value}" ${current === value ? 'checked' : ''}> ${label}</label>`;
    return `<fieldset>
        <legend>${escapeHtml(plural(count, 'table'))}:</legend>
        <div class="radios">
          ${option('default', 'Keep')}
          ${option('wide', 'Wide')}
          ${option('full-width', 'Full width')}
        </div>
      </fieldset>`;
  }

  function plural(n, word) {
    return `${n} ${word}${n === 1 ? '' : 's'}`;
  }

  function escapeHtml(text) {
    return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  return { show };
})();

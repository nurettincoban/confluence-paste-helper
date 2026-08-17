# Confluence Paste Helper

A Chrome extension (Manifest V3) that stops the Confluence Cloud editor from
**dropping images** when you paste rich content — and can optionally convert
callout-style blocks into real Confluence **panels**, set **table width**,
and keep **image captions**.

## The problem

When you paste rich content (a web page, a Google Doc, AI-generated HTML)
into Confluence, all images are silently dropped. Yet pasting a single image
on its own works fine. That's because Confluence only uploads images that
arrive on the clipboard as real **files**; a rich-HTML paste carries them as
`<img src="...">` references, which the editor ignores.

And after pasting, the manual cleanup starts: turning note/warning blocks
into panels, widening tables, re-adding captions.

## How it works

The extension intercepts pastes inside the Confluence editor. If the content
is *enhanceable* (contains images, callout-like blocks, or tables), a small
dialog appears:

- ☑ **Upload images as attachments** — each image is fetched (data URIs
  decoded locally; remote URLs fetched by the service worker so CORS and
  cookies are handled) and re-pasted as an image **file**, which triggers
  Confluence's normal attachment upload.
- ☑ **Keep image captions** — captions found in `<figcaption>` or a
  descriptive `alt`/`title` attribute are inserted into Confluence's native
  media caption under the image (falling back to an italic paragraph if the
  editor doesn't expose a caption slot).
- ☑ **Convert callouts to panels** — see the mapping table below.
- **Table width** — keep / wide / full width, applied via Confluence's own
  `data-layout` / `data-table-width` attributes.
- **Plain paste** — bypass the extension for this one paste.
- **Cancel** — paste nothing.

Your choices are remembered as defaults for next time. Tick *"Remember
choices and don't ask again"* to skip the dialog and apply your defaults
silently; re-enable it any time from the extension's toolbar popup, which
also lets you edit all defaults.

Pastes with nothing to enhance, pastes that already contain real files
(screenshots), and copies made inside another ProseMirror editor are passed
through natively, untouched. If an image can't be fetched, its original
markup is pasted so nothing is lost.

## Callout → panel mapping

No special authoring format is required — these common conventions are
detected automatically (first match wins, outermost element wins):

| Source convention | Example | Panel type |
|---|---|---|
| Native Confluence dialect | `<div data-panel-type="warning">` | as given (guaranteed) |
| Bootstrap alerts | `class="alert alert-danger"` | info / note / warning / error / success |
| Admonitions & bare classes | `class="admonition warning"`, `class="note"` | matching type |
| GitHub alerts | `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]` | info / success / note / warning / error |
| Emoji lead markers | block starting ℹ️ 💡 ✅ 📝 ⚠️ ❗ 🚨 | matching type |
| Keyword lead markers | block starting `Note:`, `Warning:`, `Tip:`, `Important:`, `Error:` … | matching type |

Lead markers and `[!…]` tokens are stripped during conversion.

## Generating HTML with AI

If you generate the source HTML with an AI, the conventions above map
automatically — Bootstrap alerts and `Note:`/`Warning:` prefixes just work.
For *guaranteed* mapping, add this to your generation prompt:

> Emit callouts as `<div data-panel-type="info|note|warning|error|success">…</div>`,
> tables as plain `<table>` elements, and image captions as
> `<figure><img …><figcaption>…</figcaption></figure>`.

## Install

No build step — plain JavaScript.

1. Clone this repository
2. Open `chrome://extensions`
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** and select the cloned folder

## Usage

Copy anything, open a Confluence page in edit mode, and paste (Cmd/Ctrl+V).
Pick your options in the dialog and hit **Paste** (Enter). The chunks appear
one after another over a second or two — don't click or type while that's
happening.

For troubleshooting, open the DevTools console on the Confluence tab and look
for `[confluence-paste-helper]` log lines. `test/fixtures.html` is a
copy-paste test corpus covering every supported convention — useful for
verifying behaviour against your Confluence instance.

## Configuration

- The content script only runs on `https://*.atlassian.net/*`. For a
  self-hosted / Data Center Confluence, add its origin to `matches` in
  `manifest.json`. (Note: the legacy Data Center editor runs TinyMCE in an
  iframe and is untested.)
- Chunk pacing lives at the top of `content.js` (`HTML_CHUNK_DELAY_MS`,
  `IMAGE_SETTLE_MS`). Increase them if pastes arrive out of order on slow
  pages.

## Known limitations

- Panel and table-width conversion relies on Confluence's editor parsing its
  own serialization dialect (`data-panel-type`, `data-layout` /
  `data-table-width`) from pasted HTML. This holds for the current Cloud
  editor but should be verified against yours with `test/fixtures.html`.
- Native media captions depend on the editor rendering a caption slot for
  the selected image; when it doesn't, the caption falls back to an italic
  paragraph under the image.
- Because content with images is replayed in several chunks, an image in the
  middle of a table or list can split the surrounding structure in two.
- `blob:` and relative image URLs can't be resolved from the Confluence tab
  and fall back to pasting the original markup.
- Images behind logins are fetched with cookies (`credentials: 'include'`),
  so sources you're logged into (e.g. another Confluence space) work, but
  images requiring header-based auth won't.
- Other Confluence paste-conversion quirks (fonts, colours, code blocks) are
  untouched — HTML chunks go through Confluence's own paste handler.

## Privacy

Everything runs locally in your browser. The extension only fetches the image
URLs already present in the content you copied, and sends nothing anywhere
else. Settings sync via your own Chrome profile (`chrome.storage.sync`). The
broad `<all_urls>` host permission exists solely so the service worker can
fetch those images across origins.

## Contributing

Issues and pull requests are welcome. Please keep changes small and describe
the source you copied from and the paste behaviour you observed — clipboard
HTML varies wildly between applications, and reproduction details matter.

Future ideas: per-block panel-type overrides in the dialog;
expand/status/decision-node mapping; Firefox port.

## License

[MIT](LICENSE)

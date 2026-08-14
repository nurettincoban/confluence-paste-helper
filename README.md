# Confluence Paste Helper

A Chrome extension (Manifest V3) that stops the Confluence Cloud editor from
**dropping images** when you paste rich content.

That is the extension's whole job. It does not change how Confluence converts
pasted text, tables, or formatting — see [Scope](#scope) below.

## The problem

When you paste rich content (a web page, a Google Doc, another Confluence
page) into Confluence, all images are silently dropped. Yet pasting a single
image on its own works fine.

That's because Confluence only uploads images that arrive on the clipboard as
real **files**. A rich-HTML paste carries images as `<img src="...">`
references instead, and the editor ignores them.

## The fix

This extension intercepts pastes inside the Confluence editor, splits the
clipboard HTML at each image, and replays the content as a sequence of
synthetic paste events:

1. HTML chunks are pasted as `text/html` (formatting preserved).
2. Each image is fetched (data URIs decoded locally; remote URLs fetched by
   the service worker so CORS and cookies are handled) and pasted as an image
   **file**, which triggers Confluence's normal attachment upload.

If an image can't be fetched, the original `<img>` markup is pasted instead so
nothing is lost. Pastes without images, and pastes that already contain real
files (screenshots), are passed through untouched.

## Scope

What this extension **does**: makes embedded images survive a rich paste by
uploading them as attachments, exactly as if you had pasted each image alone.

What it **does not** do: fix any of Confluence's other paste quirks. The HTML
chunks are handed to Confluence's own paste handler unchanged, so table
formatting, text colours and fonts from Word/Google Docs, code blocks, and
nested lists convert exactly as they would without the extension.

One trade-off to be aware of: because content with images is replayed in
several chunks, each chunk is parsed by Confluence independently. If an image
sits in the middle of a table or list, the surrounding structure can end up
split in two — where a native paste would have kept one structure but lost
the image.

## Install

No build step — plain JavaScript.

1. Clone this repository
2. Open `chrome://extensions`
3. Enable **Developer mode** (top right)
4. Click **Load unpacked** and select the cloned folder

## Usage

Copy anything, open a Confluence page in edit mode, and paste (Cmd/Ctrl+V).
The chunks appear one after another over a second or two — don't click or
type while that's happening.

For troubleshooting, open the DevTools console on the Confluence tab and look
for `[confluence-paste-helper]` log lines.

## Configuration

- The content script only runs on `https://*.atlassian.net/*`. For a
  self-hosted / Data Center Confluence, add its origin to `matches` in
  `manifest.json`. (Note: the legacy Data Center editor runs TinyMCE in an
  iframe and is untested.)
- Chunk pacing lives at the top of `content.js` (`HTML_CHUNK_DELAY_MS`,
  `IMAGE_SETTLE_MS`). Increase them if pastes arrive out of order on slow
  pages.

## Known limitations

- `blob:` and relative image URLs can't be resolved from the Confluence tab
  and fall back to pasting the original markup.
- Images behind logins are fetched with cookies (`credentials: 'include'`),
  so sources you're logged into (e.g. another Confluence space) work, but
  images requiring header-based auth won't.
- The synthetic-paste approach relies on Confluence's ProseMirror editor
  reading `event.clipboardData` from untrusted events — current Cloud editor
  behaviour, but an editor update could change it.

## Privacy

Everything runs locally in your browser. The extension only fetches the image
URLs already present in the content you copied, and sends nothing anywhere
else. The broad `<all_urls>` host permission exists solely so the service
worker can fetch those images across origins.

## Contributing

Issues and pull requests are welcome. Please keep changes small and describe
the source you copied from and the paste behaviour you observed — clipboard
HTML varies wildly between applications, and reproduction details matter.

## License

[MIT](LICENSE)

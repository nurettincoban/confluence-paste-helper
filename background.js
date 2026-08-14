// Fetches image URLs on behalf of the content script. Running the fetch here
// (with <all_urls> host permissions) bypasses the page's CORS restrictions,
// and credentials: 'include' lets it grab images that sit behind the same
// login as their source site (e.g. attachments on another Confluence page).

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'fetch-image') return;

  fetch(message.url, { credentials: 'include' })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.blob();
    })
    .then(async (blob) => {
      const buffer = await blob.arrayBuffer();
      sendResponse({ ok: true, mime: blob.type, base64: bufferToBase64(buffer) });
    })
    .catch((err) => {
      sendResponse({ ok: false, error: String(err) });
    });

  return true; // keep the message channel open for the async response
});

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000; // avoid call-stack limits on large images
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

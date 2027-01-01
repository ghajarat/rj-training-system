// Downloads a file from the API with the user's token (an <a href> could not
// send it), then hands it to the browser as a normal download.
//
//   await downloadFile('/me/plans/123/certificate', 'certificate.pdf');
//
// Used by report exports (Phase 8) and certificates (Phase 12).
import api from './client';

// "attachment; filename=\"rj-roi-2026-11-14.pdf\"" → "rj-roi-2026-11-14.pdf"
function fileNameFrom(disposition, fallback) {
  const match = /filename="?([^";]+)"?/i.exec(disposition || '');
  return match ? match[1] : fallback;
}

export async function downloadFile(url, fallbackName, { params, timeout } = {}) {
  let response;
  try {
    response = await api.get(url, { params, responseType: 'blob', ...(timeout ? { timeout } : {}) });
  } catch (err) {
    // With responseType 'blob' the JSON error body arrives as a Blob too.
    if (err.response?.data instanceof Blob) {
      try { err.response.data = JSON.parse(await err.response.data.text()); } catch { /* keep as is */ }
    }
    throw err;
  }
  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = fileNameFrom(response.headers['content-disposition'], fallbackName);
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Give the browser a moment to start the download before freeing it.
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
}

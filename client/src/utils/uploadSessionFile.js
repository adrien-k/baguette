import { MAX_SESSION_FILE_BYTES, formatSessionFileSize } from '@baguette/shared/session-files.js';

export async function uploadSessionFile(sessionId, file) {
  if (file.size > MAX_SESSION_FILE_BYTES) {
    throw new Error(
      `${file.name} exceeds the ${formatSessionFileSize(MAX_SESSION_FILE_BYTES)} limit`
    );
  }
  const params = new URLSearchParams({ filename: file.name });
  if (file.type) params.set('mimeType', file.type);

  const res = await window.fetch(`/api/sessions/${sessionId}/files?${params.toString()}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/octet-stream',
      ...(file.type ? { 'X-Mime-Type': file.type } : {}),
    },
    body: file,
  });
  if (!res.ok) {
    let message = `Upload failed (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch {
      /* non-JSON error body */
    }
    throw new Error(message);
  }
  return res.json();
}

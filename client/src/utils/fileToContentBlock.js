import {
  MAX_SESSION_FILE_BYTES,
  formatSessionFileSize,
  inferMimeTypeFromFilename,
} from '@baguette/shared/session-files.js';

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result.split(',')[1];
      resolve(base64);
    };
    reader.onerror = () => reject(new Error(`Failed to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

/** Encode a File for `sessions.create` `initial_files` (session id does not exist yet). */
export async function fileToInitialUpload(file) {
  if (file.size > MAX_SESSION_FILE_BYTES) {
    throw new Error(
      `"${file.name}" exceeds the ${formatSessionFileSize(MAX_SESSION_FILE_BYTES)} limit`
    );
  }
  const data = await readAsBase64(file);
  return {
    filename: file.name,
    mime_type: file.type || inferMimeTypeFromFilename(file.name),
    data,
  };
}

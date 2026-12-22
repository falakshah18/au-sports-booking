/**
 * Save a downloaded file (History and Activity log spreadsheets) through a temporary link, with
 * the server's filename (`filenameFromDisposition` already dropped any folder part).
 */
export function saveFile({ blob, filename }: { blob: Blob; filename: string }): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

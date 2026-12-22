// Saves a file the page made, a backup or a picture of the graph, through the browser's own
// downloads: nothing leaves the machine.

/** How long the file's address stays valid: the download has started long before. */
const KEEP_URL_MS = 60_000;

export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked later, not at once: a download that has not read the file yet would fail.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, KEEP_URL_MS);
}

/** `2026-12-22`, the day in the owner's time zone, for file names. */
export function dayStamp(at: number): string {
  const day = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(day.getFullYear())}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

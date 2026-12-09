export function gmailAddressList(value: string): string[] {
  return value.split(",").map((address) => address.trim()).filter(Boolean);
}

export function newGmailRequestId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (token) => {
    const random = Math.floor(Math.random() * 16);
    const value = token === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

export function attachmentTotalBytes(files: File[]): number {
  return files.reduce((total, file) => total + file.size, 0);
}

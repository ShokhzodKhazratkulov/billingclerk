/**
 * Document upload limits shared by file-bearing routes. Declared ONCE so a
 * second upload surface (the roadside report scan, SAF-5) does not re-type
 * the compliance upload route's private constants and drift from them
 * (src/app/api/compliance/documents/upload/route.ts:34-41 is the precedent
 * and may adopt this module in a follow-up — not edited here to avoid a
 * Wave B merge seam). ZERO-SERVER-IMPORT: constants only.
 */
export const DOCUMENT_UPLOAD_ALLOWED_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/heic",
] as const;

export const DOCUMENT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024; // 10MB

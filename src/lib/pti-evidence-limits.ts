/** Shared native/server limits. Zero runtime imports. */
export const PTI_PHOTO_CAP = 60;
// Measured on the deployed project: 6MB is rejected upstream; 4MB reaches auth.
export const PTI_SUBMIT_MAX_BYTES = 4_000_000;
export const PTI_SUBMIT_PHOTO_MAX_BYTES = 10 * 1024 * 1024;

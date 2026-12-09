export const invoiceDocumentKeyRoot = ["invoice-document"] as const;
export const invoiceDocumentKey = (loadId: string | null) =>
  [...invoiceDocumentKeyRoot, loadId] as const;

export const invoiceEmailPreviewKeyRoot = ["invoice-email-preview"] as const;
export const invoiceEmailPreviewKey = (loadId: string | null) =>
  [...invoiceEmailPreviewKeyRoot, loadId] as const;

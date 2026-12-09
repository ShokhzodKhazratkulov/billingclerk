import { describe, expect, it } from 'vitest';
import { ApiRequestError } from './api-error';
import {
  assertOfficeDocumentFile, OFFICE_DOCUMENT_MAX_BYTES, officeDocumentAccess,
  officeDocumentFailureMessage, officeDocumentLabel, officeDocumentMeta,
  officeDocumentUrlSchema, officeLoadDocumentsSchema,
} from './office-load-documents-contract';

describe('office document permissions and files', () => {
  it('keeps driver evidence separate and attaches only for API-authorized office roles', () => {
    expect(officeDocumentAccess('driver')).toEqual({ view: false, attach: false });
    for (const role of ['owner', 'admin', 'dispatcher'] as const) expect(officeDocumentAccess(role)).toEqual({ view: true, attach: true });
    for (const role of ['accountant', 'readonly'] as const) expect(officeDocumentAccess(role)).toEqual({ view: true, attach: false });
  });

  it('enforces real-byte size and accepted types before upload', () => {
    expect(() => assertOfficeDocumentFile('application/pdf', OFFICE_DOCUMENT_MAX_BYTES)).not.toThrow();
    expect(() => assertOfficeDocumentFile('application/pdf', OFFICE_DOCUMENT_MAX_BYTES + 1)).toThrow('too_large');
    expect(() => assertOfficeDocumentFile('text/html', 40)).toThrow('unsupported_type');
    for (const size of [0, -1, Number.NaN, 2.5]) expect(() => assertOfficeDocumentFile('image/jpeg', size)).toThrow('empty_file');
  });

  it('rejects non-HTTPS targets and credentials in returned URLs', () => {
    expect(officeDocumentUrlSchema.safeParse({ url: 'https://storage.example/file?signature=short' }).success).toBe(true);
    for (const url of ['http://storage.example/file', 'file:///cache/file', 'javascript:alert(1)', 'https://u:p@storage.example/file']) {
      expect(officeDocumentUrlSchema.safeParse({ url }).success).toBe(false);
    }
  });

  it('never displays HTML, provider details, or false failure certainty', () => {
    const error = new ApiRequestError(500, '<html>private internal details</html>');
    expect(officeDocumentFailureMessage(error, 'list')).not.toContain('html');
    expect(officeDocumentFailureMessage(error, 'upload')).toContain('not confirmed');
    expect(officeDocumentFailureMessage(error, 'upload')).toContain('Refresh');
    expect(officeDocumentFailureMessage(new ApiRequestError(403, 'secret'), 'open')).toContain('cannot perform');
  });

  it('keeps absent metadata readable without claiming evidence is verified', () => {
    const { documents: [document] } = officeLoadDocumentsSchema.parse({ documents: [{
      id: 'd1', filename: null, source: 'manual-attach', kind: 'evidence', mime: null,
      sizeBytes: null, createdAt: '2026-09-11T12:00:00.000Z',
    }] });
    expect(officeDocumentLabel(document)).toBe('Untitled document');
    expect(officeDocumentMeta(document)).toBe('Other evidence');
  });
});

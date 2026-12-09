import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiRequest } from './api';
import { bindActorScope } from './actor-scope';
import { attachOfficeLoadDocument, readOfficeDocumentUrl, readOfficeLoadDocuments } from './office-load-documents';

vi.mock('./api', () => ({ apiRequest: vi.fn() }));
vi.mock('./multipart-file', () => ({ multipartFile: (uri: string, name: string, type: string) => new Blob([uri + name], { type }) }));
const actor = { userId: 'office-1', orgId: 'org-1' };
beforeEach(() => { vi.clearAllMocks(); bindActorScope(actor); });

describe('authenticated office document transport', () => {
  it('encodes the load and document ID and explicitly requests JSON, never a redirect', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ url: 'https://storage.example/d1' });
    await expect(readOfficeDocumentUrl(actor, 'load/a', 'doc?a=1')).resolves.toBe('https://storage.example/d1');
    expect(apiRequest).toHaveBeenCalledWith('/api/loads/load%2Fa/documents?download=doc%3Fa%3D1&format=json', expect.anything());
  });

  it('refuses a workspace switch both before dispatch and before exposing a returned URL', async () => {
    bindActorScope({ userId: actor.userId, orgId: 'other-org' });
    expect(() => readOfficeLoadDocuments(actor, 'load-1')).toThrow('scope_changed');
    expect(apiRequest).not.toHaveBeenCalled();
    bindActorScope(actor);
    vi.mocked(apiRequest).mockImplementation(async () => {
      bindActorScope({ userId: 'other-user', orgId: actor.orgId });
      return { url: 'https://storage.example/d1' };
    });
    await expect(readOfficeDocumentUrl(actor, 'load-1', 'd1')).rejects.toThrow('scope_changed');
  });

  it('uploads only the chosen file and declared kind through the shared authenticated transport', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ id: 'doc-1', parsed: false, needsReview: false });
    await attachOfficeLoadDocument(actor, { loadId: 'load-1', uri: 'file:///cache/doc.pdf', filename: 'doc.pdf', mime: 'application/pdf', size: 200, kind: 'evidence' });
    const [path, , init] = vi.mocked(apiRequest).mock.calls[0];
    expect(path).toBe('/api/loads/load-1/documents');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toBeUndefined();
    const body = init?.body as FormData;
    expect([...body.keys()]).toEqual(['kind', 'file']);
    expect(body.get('kind')).toBe('evidence');
    expect(body.get('file')).toBeInstanceOf(Blob);
  });

  it('refuses invalid uploads before making a request', async () => {
    await expect(attachOfficeLoadDocument(actor, { loadId: 'load-1', uri: 'file:///cache/doc.html', filename: 'doc.html', mime: 'text/html', size: 200, kind: 'evidence' })).rejects.toThrow('unsupported_type');
    expect(apiRequest).not.toHaveBeenCalled();
  });
});

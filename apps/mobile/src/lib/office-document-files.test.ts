import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bindActorScope } from './actor-scope';
import { apiRequest } from './api';
import { openOfficeDocument, pickAndAttachOfficeDocument } from './office-document-files';

const { picker, viewer, removed, fileState } = vi.hoisted(() => ({
  picker: vi.fn(), viewer: vi.fn(), removed: vi.fn(),
  fileState: { size: 100, type: 'application/pdf', deleteThrows: false },
}));
vi.mock('expo-document-picker', () => ({ getDocumentAsync: picker }));
vi.mock('expo-web-browser', () => ({ openBrowserAsync: viewer, WebBrowserResultType: { LOCKED: 'locked' } }));
vi.mock('expo-file-system', () => ({
  Paths: { cache: { uri: 'file:///cache/' } },
  File: class {
    exists = true;
    size = fileState.size;
    type = fileState.type;
    constructor(readonly uri: string) {}
    delete() { if (fileState.deleteThrows) throw new Error('locked file'); removed(this.uri); }
  },
}));
vi.mock('./api', () => ({ apiRequest: vi.fn() }));
vi.mock('./multipart-file', () => ({ multipartFile: () => new Blob(['document'], { type: 'application/pdf' }) }));
const actor = { userId: 'office', orgId: 'org-one' };
const asset = { uri: 'file:///cache/picker/doc.pdf', name: 'doc.pdf', mimeType: 'application/pdf' };
const document = { id: 'doc-1', filename: 'doc.pdf', mime: 'application/pdf', sizeBytes: 100, source: 'manual-attach', kind: 'evidence', createdAt: '2026-09-11T12:00:00.000Z' };

beforeEach(() => {
  vi.clearAllMocks();
  bindActorScope(actor);
  fileState.size = 100;
  fileState.type = 'application/pdf';
  fileState.deleteThrows = false;
  picker.mockResolvedValue({ canceled: false, assets: [asset] });
  vi.mocked(apiRequest).mockResolvedValue({ id: 'doc-1', parsed: false, needsReview: false });
  viewer.mockResolvedValue({ type: 'dismiss' });
});

describe('Files picker lifecycle', () => {
  it('cancellation does not upload or delete any file', async () => {
    picker.mockResolvedValue({ canceled: true, assets: null });
    expect(await pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).toBeNull();
    expect(apiRequest).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
  });

  it('uploads the chosen copy and removes it after success', async () => {
    const stage = vi.fn();
    expect(await pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', stage)).toMatchObject({ id: 'doc-1', filename: 'doc.pdf' });
    expect(stage).toHaveBeenCalledOnce();
    expect(removed).toHaveBeenCalledWith(asset.uri);
    expect(picker).toHaveBeenCalledWith(expect.objectContaining({ copyToCacheDirectory: true, multiple: false }));
  });

  it('cleans only its cache copy after an uncertain upload and retains the failure', async () => {
    vi.mocked(apiRequest).mockRejectedValue(new Error('connection lost'));
    await expect(pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).rejects.toThrow('connection lost');
    expect(removed).toHaveBeenCalledWith(asset.uri);
    picker.mockResolvedValue({ canceled: false, assets: [{ ...asset, uri: 'file:///documents/original.pdf' }] });
    removed.mockClear();
    await expect(pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).rejects.toThrow('connection lost');
    expect(removed).not.toHaveBeenCalled();
  });

  it('rejects actual oversize bytes and removes the picker copy before any upload', async () => {
    fileState.size = 11 * 1024 * 1024;
    await expect(pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).rejects.toThrow('too_large');
    expect(apiRequest).not.toHaveBeenCalled();
    expect(removed).toHaveBeenCalledWith(asset.uri);
  });

  it('refuses a workspace change while the picker was open and cleans its copy', async () => {
    picker.mockImplementation(async () => {
      bindActorScope({ ...actor, orgId: 'org-two' });
      return { canceled: false, assets: [asset] };
    });
    await expect(pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).rejects.toThrow('scope_changed');
    expect(apiRequest).not.toHaveBeenCalled();
    expect(removed).toHaveBeenCalledWith(asset.uri);
  });

  it('does not swallow a temporary-file cleanup failure', async () => {
    fileState.deleteThrows = true;
    await expect(pickAndAttachOfficeDocument(actor, 'load-1', 'evidence', vi.fn())).rejects.toThrow('cleanup_failed');
  });
});

describe('system document viewer', () => {
  it('opens only the freshly authorized URL, without application headers', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ url: 'https://storage.example/doc.pdf' });
    await openOfficeDocument(actor, 'load-1', document);
    expect(viewer).toHaveBeenCalledWith('https://storage.example/doc.pdf', { enableDefaultShareMenuItem: false });
  });

  it('reports a blocked viewer and does not mislabel cancellation as failure', async () => {
    vi.mocked(apiRequest).mockResolvedValue({ url: 'https://storage.example/doc.pdf' });
    viewer.mockResolvedValueOnce({ type: 'locked' });
    await expect(openOfficeDocument(actor, 'load-1', document)).rejects.toThrow('unavailable');
    viewer.mockResolvedValueOnce({ type: 'cancel' });
    await expect(openOfficeDocument(actor, 'load-1', document)).resolves.toBeUndefined();
  });
});

import { getDocumentAsync } from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import { openBrowserAsync, WebBrowserResultType } from 'expo-web-browser';
import type { ActorScope } from './actor-scope';
import { assertOfficeDocumentActor, attachOfficeLoadDocument, readOfficeDocumentUrl } from './office-load-documents';
import {
  OfficeDocumentError, OFFICE_DOCUMENT_MIME_TYPES,
  type OfficeDocumentKind, type OfficeLoadDocument,
} from './office-load-documents-contract';

/** Delete only the Files picker's explicit cache copy, never the source file. */
function removePickerCopy(uri: string) {
  if (!uri.startsWith(`${Paths.cache.uri.replace(/\/$/, '')}/`)) return;
  try {
    const copy = new File(uri);
    if (copy.exists) copy.delete();
  } catch {
    throw new OfficeDocumentError('cleanup_failed');
  }
}

export async function pickAndAttachOfficeDocument(
  scope: ActorScope,
  loadId: string,
  kind: OfficeDocumentKind,
  onUploading: () => void
) {
  assertOfficeDocumentActor(scope);
  const picked = await getDocumentAsync({
    type: [...OFFICE_DOCUMENT_MIME_TYPES], multiple: false, copyToCacheDirectory: true,
  });
  if (picked.canceled) return null;
  const asset = picked.assets[0];
  if (!asset) throw new OfficeDocumentError('empty_file');
  try {
    assertOfficeDocumentActor(scope);
    const file = new File(asset.uri);
    onUploading();
    const result = await attachOfficeLoadDocument(scope, {
      loadId, uri: asset.uri, filename: asset.name, mime: asset.mimeType || file.type,
      size: file.size, kind,
    });
    return { ...result, filename: asset.name };
  } finally {
    removePickerCopy(asset.uri);
  }
}

/** View only: this action neither exports a file nor selects a recipient. */
export async function openOfficeDocument(scope: ActorScope, loadId: string, document: OfficeLoadDocument) {
  const url = await readOfficeDocumentUrl(scope, loadId, document.id);
  assertOfficeDocumentActor(scope);
  const result = await openBrowserAsync(url, { enableDefaultShareMenuItem: false });
  if (result.type === WebBrowserResultType.LOCKED) throw new OfficeDocumentError('unavailable');
}

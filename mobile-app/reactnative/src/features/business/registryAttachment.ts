// Attachments for the registry rails that CAC only answers when a document is supplied.
//
// Two rails need this: annual-returns filing (every year needs its supporting document as
// base64) and the BN/LLC application steps that carry evidentiary files. CAC's own guard is
// explicit — `filing_data[i] needs the base64 supporting document for <year>` — and it fires
// AFTER the wallet debit, because the purchase is priced before the provider is consulted. So
// the client must refuse to send a year with no file; that pre-flight is the whole reason this
// module exists rather than a plain picker.
//
// Nothing here persists the bytes. The base64 lives in this call's memory and in the request
// body; the server stores only {subject, entityType} plus the fee snapshot on the task row, and
// hands document bytes out once in the response that produced them.

import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';

export interface RegistryAttachment {
  /** File name as the picker reported it — also what we send as the label on screen. */
  name: string;
  mimeType: string;
  /** Plain base64 (no data: prefix), which is the shape CAC's `file` field expects. */
  base64: string;
  /** Decoded byte size, used for the cap and for the on-screen figure. */
  bytes: number;
}

/**
 * Cap on one attachment, decoded bytes. CAC's documented samples are small PDFs; a body this
 * large is either a scan taken with the wrong setting or the wrong file, and pasting it into a
 * JSON field that a gateway may reject is worse than asking for a lighter file up front.
 */
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** Thrown by pickRegistryAttachment when the file is real but unusable — the message is user-facing. */
export class AttachmentRejected extends Error {}

function bytesFromBase64(b64: string): number {
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

async function readNativeBase64(uri: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
  return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
}

async function readWebBase64(uri: string): Promise<string> {
  const res = await fetch(uri);
  if (!res.ok) throw new AttachmentRejected('The picked file could not be read. Try again or choose another file.');
  const bytes = new Uint8Array(await res.arrayBuffer());
  // Chunked so String.fromCharCode never gets 5M arguments (that overflows the call stack).
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + 8192)));
  }
  return btoa(binary);
}

/**
 * Open the system document picker and return base64 for the chosen file, or null when the user
 * cancels. A cancel is not an error: the screen keeps the year selected with no attachment.
 */
export async function pickRegistryAttachment(): Promise<RegistryAttachment | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/pdf', 'image/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const uri = typeof asset.uri === 'string' ? asset.uri : '';
  if (!uri) throw new AttachmentRejected('The picker returned no readable file.');

  const base64 = Platform.OS === 'web' ? await readWebBase64(uri) : await readNativeBase64(uri);
  const bytes = bytesFromBase64(base64);
  if (!base64 || bytes === 0) throw new AttachmentRejected(`${asset.name || 'That file'} is empty.`);
  if (bytes > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentRejected(
      `${asset.name || 'That file'} is ${Math.round(bytes / (1024 * 1024))} MB. Attach a copy under 5 MB.`,
    );
  }
  return {
    name: asset.name || 'supporting-document',
    mimeType: asset.mimeType || 'application/pdf',
    base64,
    bytes,
  };
}

/** Human size for the chip: "312 KB". */
export function attachmentSizeLabel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

import React from 'react';
import { View, Text, StyleSheet, Linking, Platform, ActivityIndicator, Pressable } from 'react-native';
import FileDown from 'lucide-react-native/icons/file-down';
import FileText from 'lucide-react-native/icons/file-text';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import { getErrorMessage } from '@/utils/errorMapper';
import type { RegistryDocument } from '@/types/registry';

interface Props {
  document?: RegistryDocument;
  /** What the document is, e.g. "Incorporation certificate". */
  caption?: string;
  /** Shown instead of the open button when the rail returned a record but no file. */
  emptyLabel?: string;
}

/**
 * A document CAC returned for one rail.
 *
 * The server hands out either a hosted URL or the bytes, and the bytes exist only in the response
 * that produced them — nothing writes a PDF into the task row. So this component is the one place
 * that decides how a member gets the file, and it must not be "re-openable" later: a screen that
 * needs the document again re-runs the rail, which is why a replayed purchase returns a URL and
 * never fresh base64.
 */
export function RegistryDocumentCard({ document, caption, emptyLabel }: Props) {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');

  const url = document?.url?.trim() ?? '';
  const base64 = document?.base64 ?? '';
  const fileName = document?.fileName?.trim() || (caption ?? 'document').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const mimeType = document?.mimeType?.trim() || 'application/pdf';

  if (!url && !base64) {
    return (
      <View style={[styles.card, shadow1]}>
        <Text style={styles.title}>{caption ?? 'Document'}</Text>
        <Text style={styles.muted}>{emptyLabel ?? 'No file was returned for this rail.'}</Text>
      </View>
    );
  }

  const open = async () => {
    setError('');
    setBusy(true);
    try {
      if (url) {
        // Hosted by CAC or our own storage; supplied by our backend, so opening it externally is intended.
        await Linking.openURL(url);
        return;
      }
      await saveBase64(base64, fileName, mimeType);
    } catch (err) {
      setError(getErrorMessage(err) || 'Could not open the document.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.card, shadow1]}>
      <View style={styles.head}>
        <View style={styles.icon}>
          <FileText size={18} color={Colors.primary} strokeWidth={2} />
        </View>
        <View style={styles.headBody}>
          <Text style={styles.title}>{caption ?? 'Document'}</Text>
          <Text style={styles.muted} numberOfLines={1}>{document?.fileName || 'Issued by CAC'}</Text>
        </View>
      </View>

      <Pressable
        onPress={open}
        disabled={busy}
        style={({ pressed }) => [styles.btn, pressed && { opacity: 0.9 }]}
        accessibilityRole="button"
        accessibilityLabel={url ? 'Open document' : 'Save document'}
      >
        {busy ? <ActivityIndicator size="small" color={Colors.primary} /> : <FileDown size={18} color={Colors.primary} strokeWidth={2} />}
        <Text style={styles.btnText}>{busy ? 'Opening…' : url ? 'Open document' : 'Save document'}</Text>
      </Pressable>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {!url ? <Text style={styles.hint}>This file is shown once. Save it now — reopening the rail charges again.</Text> : null}
    </View>
  );
}

/** Web downloads the bytes; native writes them to the cache dir and hands the file to the share sheet. */
async function saveBase64(base64: string, fileName: string, mimeType: string): Promise<void> {
  if (!base64) throw new Error('No document bytes to save.');
  const safeName = fileName.replace(/[^\w.-]+/g, '_');

  if (Platform.OS === 'web') {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(objectUrl);
    return;
  }

  // Lazily required so a web bundle never pulls in the native modules.
  const FileSystem = require('expo-file-system/legacy') as typeof import('expo-file-system/legacy');
  if (!FileSystem.cacheDirectory) throw new Error('This device cannot store the document. Please try again.');
  const target = `${FileSystem.cacheDirectory}${safeName}`;
  await FileSystem.writeAsStringAsync(target, base64, { encoding: FileSystem.EncodingType.Base64 });
  const Sharing = require('expo-sharing');
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(target, { mimeType, dialogTitle: 'CAC document', UTI: 'com.adobe.pdf' });
    return;
  }
  await Linking.openURL(`file://${target}`);
}

const styles = StyleSheet.create({
  card:     { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.surfaceContainerHigh },
  head:     { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.md },
  icon:     { width: 36, height: 36, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  headBody: { flex: 1, gap: 2 },
  title:    { ...Typography.labelMd, color: Colors.onSurface },
  muted:    { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  btn:      { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingVertical: Spacing.md, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.primary },
  btnText:  { ...Typography.labelMd, color: Colors.primary, fontWeight: '700' },
  error:    { ...Typography.labelSm, color: Colors.error, marginTop: Spacing.sm },
  hint:     { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginTop: Spacing.sm, lineHeight: 17 },
});

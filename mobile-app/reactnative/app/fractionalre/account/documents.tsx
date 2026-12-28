import Download from 'lucide-react-native/icons/download';
import FileText from 'lucide-react-native/icons/file-text';
import React from 'react';
import { View, Text, FlatList, Pressable, StyleSheet, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import { useDocuments } from '@/features/fractionalre/hooks';
import { relativeDate } from '@/features/fractionalre/utils';

export default function DocumentsVault() {
  const docs = useDocuments();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Documents vault" />
      {docs.isLoading ? (
        <StateView kind="loading" message="Loading documents…" />
      ) : (docs.data?.length ?? 0) === 0 ? (
        <StateView kind="empty" title="No documents yet" message="Certificates, statements and signed disclosures appear here." icon="FileText" />
      ) : (
        <FlatList
          data={docs.data}
          keyExtractor={(d) => d.id}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => (
            <Pressable style={styles.row} onPress={() => Linking.openURL(item.url).catch(() => {})}>
              <View style={styles.iconBox}><FileText size={18} color={Colors.secondary} strokeWidth={2} /></View>
              <View style={styles.text}>
                <Text style={styles.title} numberOfLines={1}>{item.label}</Text>
                <Text style={styles.sub}>{item.offeringTitle} · {relativeDate(item.issuedAt)} · {item.sizeKb} KB</Text>
              </View>
              <Download size={18} color={Colors.onSurfaceVariant} strokeWidth={2} />
            </Pressable>
          )}
          showsVerticalScrollIndicator={false}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  list: { padding: Spacing.containerMargin, gap: Spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md, borderWidth: 1, borderColor: Colors.outlineVariant },
  iconBox: { width: 40, height: 40, borderRadius: Radius.md, backgroundColor: Colors.iconBgBlue, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1 },
  title: { ...Typography.labelLg, color: Colors.onSurface },
  sub: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
});

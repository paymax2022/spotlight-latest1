import ChevronRight from 'lucide-react-native/icons/chevron-right';
import React from 'react';
import { View, Text, Image, StyleSheet, Pressable, FlatList } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import StatusBadge from '@/features/realtor/components/StatusBadge';
import { useApplications } from '@/features/realtor/hooks/useRealtor';
import { APPLICATION_STATUS_META } from '@/features/realtor/constants/realtor.constants';
import { timeAgo } from '@/features/realtor/utils/realtorFormatters';

export default function ApplicationsScreen() {
  const apps = useApplications();

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="My applications" subtitle="Rental applications you've sent" />

      {apps.isLoading ? (
        <StateView kind="loading" message="Loading your applications…" />
      ) : apps.isError ? (
        <StateView kind="error" title="Couldn't load applications" actionLabel="Retry" onAction={() => apps.refetch()} />
      ) : (apps.data?.length ?? 0) === 0 ? (
        <StateView
          kind="empty"
          icon="FileText"
          title="No applications yet"
          message="Apply for a rental from any listing and track its progress here."
          actionLabel="Browse listings"
          onAction={() => router.replace('/realtor/search')}
        />
      ) : (
        <FlatList
          data={apps.data}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          ItemSeparatorComponent={() => <View style={{ height: Spacing.md }} />}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => {
            const meta = APPLICATION_STATUS_META[item.status];
            return (
              <Pressable style={styles.card} onPress={() => router.push(`/realtor/application/${item.id}`)}>
                <Image source={{ uri: item.listingCoverUrl }} style={styles.thumb} />
                <View style={styles.cardBody}>
                  <Text style={styles.cardTitle} numberOfLines={1}>{item.listingTitle}</Text>
                  <Text style={styles.cardSub}>{item.area}, {item.city} · {timeAgo(item.createdAt)}</Text>
                  <StatusBadge label={meta.label} tone={meta.tone} />
                </View>
                <ChevronRight size={18} color={Colors.outline} strokeWidth={2} />
              </Pressable>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  list: { paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm, paddingBottom: Spacing.xxl },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md,
    backgroundColor: Colors.surfaceContainerLowest,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.outlineVariant,
    padding: Spacing.sm,
    ...shadow1,
  },
  thumb: { width: 72, height: 72, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerHigh },
  cardBody: { flex: 1, gap: 6 },
  cardTitle: { ...Typography.labelLg, color: Colors.onSurface },
  cardSub: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
});

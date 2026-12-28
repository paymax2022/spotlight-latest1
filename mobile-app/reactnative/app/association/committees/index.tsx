import Check from 'lucide-react-native/icons/check';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Clock from 'lucide-react-native/icons/clock';
import Plus from 'lucide-react-native/icons/plus';
import Users from 'lucide-react-native/icons/users';
import React from 'react';
import { View, Text, FlatList, Pressable, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import SectionHeader from '@/components/SectionHeader';
import StateView from '@/components/StateView';
import { useCommittees, useCreateCommittee } from '@/features/association/hooks';
import { useAdminAccess } from '@/features/association/hooks';
import {CommitteeFormModal} from '@/features/association/components';
import { alertAsync } from '@/lib/confirm';
import { canManageCommittees } from '@/features/association/utils';
import { formatCount } from '@/features/association/utils';
import type { CommitteeSummary } from '@/features/association/types';

export default function CommitteesList() {
  const committees = useCommittees();
  const access = useAdminAccess();
  const create = useCreateCommittee();
  const [formOpen, setFormOpen] = React.useState(false);

  // Owner only — and the rule lives in committeePermissions so it is unit
  // tested and cannot drift between this screen and the detail screen.
  const orgId = access.data?.organisationId ?? null;
  const canManage = canManageCommittees(access.data);

  const mine = (committees.data ?? []).filter((c) => c.joinStatus === 'MEMBER');
  const others = (committees.data ?? []).filter((c) => c.joinStatus !== 'MEMBER');

  const submit = async (input: { name: string; description?: string | null }) => {
    try {
      await create.mutateAsync({ orgId: orgId as string, input });
      setFormOpen(false);
    } catch {
      await alertAsync({ title: "Couldn't create that committee", message: 'Please try again.' });
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="Committees"
        rightSlot={canManage ? (
          <Pressable
            onPress={() => setFormOpen(true)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="New committee"
            style={({ pressed }) => [styles.headerBtn, pressed && styles.pressed]}
          >
            <Plus size={20} color={Colors.primary} strokeWidth={2.4} />
          </Pressable>
        ) : undefined}
      />
      {committees.isLoading ? (
        <StateView kind="loading" message="Loading committees…" />
      ) : committees.isError ? (
        <StateView kind="error" title="Couldn't load" message="Please try again." actionLabel="Retry" onAction={() => committees.refetch()} />
      ) : (committees.data?.length ?? 0) === 0 ? (
        <StateView
          kind="empty"
          icon="Users"
          title="No committees"
          message={canManage ? 'Create the first committee for your association.' : 'Committees will appear here.'}
          actionLabel={canManage ? 'New committee' : undefined}
          onAction={canManage ? () => setFormOpen(true) : undefined}
        />
      ) : (
        <FlatList
          data={others}
          keyExtractor={(c) => c.id}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.list}
          ListHeaderComponent={
            mine.length > 0 ? (
              <>
                <SectionHeader title="My committees" style={styles.firstHeader} />
                <View style={styles.gap}>
                  {mine.map((c) => <CommitteeCard key={c.id} committee={c} />)}
                </View>
                {others.length > 0 ? <SectionHeader title="Discover" style={styles.sectionGap} /> : null}
              </>
            ) : <SectionHeader title="All committees" style={styles.firstHeader} />
          }
          renderItem={({ item }) => <CommitteeCard committee={item} />}
          ItemSeparatorComponent={() => <View style={{ height: Spacing.md }} />}
        />
      )}
      <CommitteeFormModal
        visible={formOpen}
        busy={create.isPending}
        onCancel={() => setFormOpen(false)}
        onSubmit={submit}
      />
    </SafeAreaView>
  );
}

function CommitteeCard({ committee: c }: { committee: CommitteeSummary }) {
  return (
    <Pressable
      onPress={() => router.push(`/association/committees/${c.id}`)}
      accessibilityRole="button"
      accessibilityLabel={c.name}
      style={({ pressed }) => [styles.card, shadow1, pressed && styles.pressed]}
    >
      <View style={styles.iconBox}><Users size={20} color={Colors.primary} strokeWidth={2} /></View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={styles.name} numberOfLines={1}>{c.name}</Text>
        <Text style={styles.purpose} numberOfLines={1}>{c.purpose}</Text>
        <Text style={styles.meta}>{formatCount(c.memberCount, 'members')}</Text>
      </View>
      {c.joinStatus === 'MEMBER' ? (
        <View style={[styles.statusChip, { backgroundColor: Colors.iconBgTeal }]}>
          {c.myRole && c.myRole !== 'Member' ? <Text style={[styles.statusText, { color: Colors.teal }]}>{c.myRole}</Text>
            : <><Check size={11} color={Colors.teal} strokeWidth={2.6} /><Text style={[styles.statusText, { color: Colors.teal }]}>Member</Text></>}
        </View>
      ) : c.joinStatus === 'PENDING' ? (
        <View style={[styles.statusChip, { backgroundColor: Colors.iconBgGold }]}>
          <Clock size={11} color={Colors.gold} strokeWidth={2.4} /><Text style={[styles.statusText, { color: Colors.onWarning }]}>Pending</Text>
        </View>
      ) : (
        <ChevronRight size={18} color={Colors.outline} strokeWidth={2} />
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  list: { paddingHorizontal: Spacing.containerMargin, paddingBottom: 120 },
  firstHeader: { paddingHorizontal: 0, marginTop: Spacing.sm },
  sectionGap: { paddingHorizontal: 0, marginTop: Spacing.lg },
  gap: { gap: Spacing.md },
  card: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.outlineVariant, padding: Spacing.md },
  pressed: { opacity: 0.9 },
  iconBox: { width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.iconBgPurple, alignItems: 'center', justifyContent: 'center' },
  name: { ...Typography.labelLg, color: Colors.onSurface },
  purpose: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  meta: { ...Typography.caption, color: Colors.outline },
  statusChip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 5 },
  statusText: { ...Typography.caption, fontWeight: '700' as const },
  headerBtn: { padding: 4 },
});

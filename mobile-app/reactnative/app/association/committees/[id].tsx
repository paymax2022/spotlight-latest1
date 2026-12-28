import CalendarDays from 'lucide-react-native/icons/calendar-days';
import Check from 'lucide-react-native/icons/check';
import Clock from 'lucide-react-native/icons/clock';
import Crown from 'lucide-react-native/icons/crown';
import FileText from 'lucide-react-native/icons/file-text';
import ListTodo from 'lucide-react-native/icons/list-todo';
import MessageCircle from 'lucide-react-native/icons/message-circle';
import Pencil from 'lucide-react-native/icons/pencil';
import Trash2 from 'lucide-react-native/icons/trash';
import UserMinus from 'lucide-react-native/icons/user-minus';
import UserPlus from 'lucide-react-native/icons/user-plus';
import X from 'lucide-react-native/icons/x';
import React from 'react';
import { View, Text, Image, ScrollView, Pressable, StyleSheet, Modal } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import { shadow1 } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import StateView from '@/components/StateView';
import PrimaryButton from '@/components/PrimaryButton';
import { useCommittee, useRequestJoinCommittee, useUpdateCommittee, useDeleteCommittee, useAddCommitteeMembers } from '@/features/association/hooks';
import {CommitteeFormModal} from '@/features/association/components';
import CommitteeMemberPicker from '@/features/association/components/CommitteeMemberPicker';
import { canManageCommittees } from '@/features/association/utils';
import { useAdminAccess } from '@/features/association/hooks';
import { useQueryClient } from '@tanstack/react-query';
import { decideCommitteeRequest, removeCommitteeMember, setCommitteeMemberRole } from '@/features/association/api/authoring.api';
import { confirmAsync, alertAsync } from '@/lib/confirm';
import { initials, formatCount } from '@/features/association/utils';

// The server stores positions as CHAIR | SECRETARY | TREASURER | MEMBER.
const ROLE_OPTIONS: Array<{ value: string; label: string; help: string }> = [
  { value: 'CHAIR', label: 'Chairperson', help: 'Leads the committee. Only one at a time.' },
  { value: 'SECRETARY', label: 'Secretary', help: 'Keeps records and minutes. Only one at a time.' },
  { value: 'TREASURER', label: 'Treasurer', help: 'Looks after committee funds. Only one at a time.' },
  { value: 'MEMBER', label: 'Member', help: 'No special position.' },
];

function roleLabel(role?: string | null): string {
  const key = (role ?? 'MEMBER').toUpperCase();
  if (key === 'CHAIRPERSON') return 'Chairperson';
  return ROLE_OPTIONS.find((o) => o.value === key)?.label ?? (role || 'Member');
}

export default function CommitteeDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const committee = useCommittee(id);
  const join = useRequestJoinCommittee();
  const access = useAdminAccess();
  const isAdmin = Boolean(access.data?.isAdmin);
  // Roster work (approve/decline/remove) rides on isAdmin. Renaming or deleting
  // the committee itself is the owner's, gated on the narrower capability —
  // the server enforces the same split via requireCommitteeAdmin.
  const canManage = canManageCommittees(access.data);
  const update = useUpdateCommittee();
  const del = useDeleteCommittee();
  const [editOpen, setEditOpen] = React.useState(false);
  const addMembers = useAddCommitteeMembers();
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const [roleTarget, setRoleTarget] = React.useState<{ membershipId: string; name: string; role: string } | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ['association', 'committee', id] });

  const decide = async (membershipId: string, name: string, approve: boolean) => {
    if (busy) return;
    const ok = await confirmAsync({
      title: approve ? `Approve ${name}?` : `Decline ${name}?`,
      message: approve
        ? 'They will join the committee.'
        : 'They can ask to join again later.',
      confirmLabel: approve ? 'Approve' : 'Decline',
      destructive: !approve,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await decideCommitteeRequest(id as string, membershipId, approve);
      refresh();
    } catch {
      await alertAsync({ title: "Couldn't save that", message: 'Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (input: { name: string; description?: string | null }) => {
    try {
      await update.mutateAsync({ id: id as string, input });
      setEditOpen(false);
    } catch {
      await alertAsync({ title: "Couldn't save that", message: 'Please try again.' });
    }
  };

  const destroy = async (name: string, memberCount: number) => {
    const ok = await confirmAsync({
      title: `Delete ${name}?`,
      // Say what actually happens: DeleteCommittee drops every
      // assoc_committee_members row along with the committee.
      message: memberCount > 0
        ? `This committee and its ${memberCount} member${memberCount === 1 ? '' : 's'} will be removed. This cannot be undone.`
        : 'This committee will be removed. This cannot be undone.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    try {
      await del.mutateAsync(id as string);
      router.back();
    } catch {
      await alertAsync({ title: "Couldn't delete that committee", message: 'Please try again.' });
    }
  };

  const addPicked = async (membershipIds: string[]) => {
    try {
      const res = await addMembers.mutateAsync({ id: id as string, membershipIds });
      setPickerOpen(false);
      // The server drops anyone outside this committee's organisation or not
      // ACTIVE rather than failing the batch, so say how many actually landed.
      if (res.added < res.requested) {
        await alertAsync({
          title: res.added === 0 ? 'No one was added' : `Added ${res.added} of ${res.requested}`,
          message: 'Only active members of this organisation can join a committee.',
        });
      }
    } catch {
      await alertAsync({ title: "Couldn't add members", message: 'Please try again.' });
    }
  };

  const appoint = async (role: string) => {
    const target = roleTarget;
    if (!target || busy) return;
    setRoleTarget(null);
    if (role === target.role) return;
    setBusy(true);
    try {
      await setCommitteeMemberRole(id as string, target.membershipId, role);
      refresh();
    } catch {
      await alertAsync({ title: "Couldn't set that position", message: 'Only active members of the committee can hold a position. Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (membershipId: string, name: string) => {
    if (busy) return;
    const ok = await confirmAsync({
      title: `Remove ${name}?`,
      message: 'They will be taken off this committee.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await removeCommitteeMember(id as string, membershipId);
      refresh();
    } catch {
      await alertAsync({ title: "Couldn't remove them", message: 'Please try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (committee.isLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Committee" />
        <StateView kind="loading" message="Loading committee…" />
      </SafeAreaView>
    );
  }
  if (committee.isError || !committee.data) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <ScreenHeader title="Committee" />
        <StateView kind="error" title="Couldn't load" message="Please try again." actionLabel="Retry" onAction={() => committee.refetch()} />
      </SafeAreaView>
    );
  }

  const c = committee.data;
  const status = join.isSuccess ? 'PENDING' : c.joinStatus;
  const isMember = status === 'MEMBER';
  const members = c.members ?? [];

  const stats = [
    { icon: CalendarDays, label: 'Meetings', value: c.meetingsCount ?? 0, to: '/association/meetings' },
    { icon: ListTodo, label: 'Tasks', value: c.tasksCount ?? 0, to: '/association/tasks' },
    { icon: FileText, label: 'Documents', value: c.docsCount ?? 0, to: '/association/documents' },
  ] as const;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader
        title="Committee"
        rightSlot={canManage ? (
          <View style={styles.ownerActions}>
            <Pressable
              onPress={() => setEditOpen(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Edit ${c.name}`}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressedBtn]}
            >
              <Pencil size={18} color={Colors.primary} strokeWidth={2.2} />
            </Pressable>
            <Pressable
              onPress={() => destroy(c.name, c.memberCount ?? 0)}
              disabled={del.isPending}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={`Delete ${c.name}`}
              style={({ pressed }) => [styles.headerBtn, pressed && styles.pressedBtn]}
            >
              <Trash2 size={18} color={Colors.error} strokeWidth={2.2} />
            </Pressable>
          </View>
        ) : undefined}
      />
      <CommitteeFormModal
        visible={editOpen}
        initial={{ name: c.name, description: c.purpose }}
        busy={update.isPending}
        onCancel={() => setEditOpen(false)}
        onSubmit={saveEdit}
      />
      <CommitteeMemberPicker
        visible={pickerOpen}
        excludeIds={members.map((m) => m.membershipId).filter((v): v is string => Boolean(v))}
        busy={addMembers.isPending}
        onCancel={() => setPickerOpen(false)}
        onSubmit={addPicked}
      />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        <Text style={styles.name}>{c.name}</Text>
        <Text style={styles.purpose}>{c.purpose} · {formatCount(c.memberCount, 'members')}</Text>
        <Text style={styles.body}>{c.description}</Text>

        {/* Leadership — either office may be vacant / absent from the DTO. */}
        <View style={[styles.card, shadow1]}>
          <View style={styles.leadRow}>
            <Crown size={16} color={Colors.gold} strokeWidth={2} />
            <Text style={styles.leadLabel}>Chairperson</Text>
            <Text style={styles.leadName}>{c.chair || 'Not appointed'}</Text>
          </View>
          <View style={[styles.leadRow, styles.leadDivider]}>
            <Pencil size={16} color={Colors.secondary} strokeWidth={2} />
            <Text style={styles.leadLabel}>Secretary</Text>
            <Text style={styles.leadName}>{c.secretary || 'Not appointed'}</Text>
          </View>
        </View>

        {/* Stats / quick links (members only) */}
        {isMember ? (
          <View style={styles.statsRow}>
            {stats.map((s) => {
              const Icon = s.icon;
              return (
                <Pressable key={s.label} style={[styles.statCard, shadow1]} onPress={() => router.push(s.to as never)} accessibilityRole="button" accessibilityLabel={`${s.value} ${s.label}`}>
                  <Icon size={18} color={Colors.primary} strokeWidth={2} />
                  <Text style={styles.statValue}>{s.value}</Text>
                  <Text style={styles.statLabel}>{s.label}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {isMember && c.chatThreadId ? (
          <Pressable style={[styles.chatRow, shadow1]} onPress={() => router.push(`/association/chat/${c.chatThreadId}`)} accessibilityRole="button" accessibilityLabel="Open committee chat">
            <MessageCircle size={18} color={Colors.primary} strokeWidth={2} />
            <Text style={styles.chatText}>Open committee chat</Text>
          </Pressable>
        ) : null}

        {/* Members */}
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Members</Text>
          {isAdmin ? (
            <Pressable
              onPress={() => setPickerOpen(true)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Add members to this committee"
              style={({ pressed }) => [styles.addBtn, pressed && styles.pressedBtn]}
            >
              <UserPlus size={16} color={Colors.primary} strokeWidth={2.2} />
              <Text style={styles.addBtnText}>Add members</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={[styles.card, shadow1]}>
          {members.length === 0 ? (
            <Text style={styles.emptyText}>No members listed for this committee yet.</Text>
          ) : members.map((m, i) => {
            // (+ `membershipId`). Accept either rather than rendering blank.
            const displayName = m.fullName ?? m.name ?? m.membershipId ?? 'Member';
            return (
              <View key={m.id} style={[styles.memberRow, i > 0 && styles.memberDivider]}>
                <View style={styles.avatar}>
                  {m.photoUrl ? <Image source={{ uri: m.photoUrl }} style={styles.avatarImg} /> : <Text style={styles.avatarText}>{initials(displayName)}</Text>}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.memberName}>{displayName}</Text>
                  {/* PENDING means they asked and nobody has answered. Before
                      this screen could answer, that row was a dead end. */}
                  {m.status === 'PENDING' ? <Text style={styles.pendingTag}>Awaiting approval</Text> : null}
                </View>
                {isAdmin && m.membershipId && m.status !== 'PENDING' ? (
                  <Pressable
                    onPress={() => setRoleTarget({ membershipId: m.membershipId as string, name: displayName, role: (m.role ?? 'MEMBER').toUpperCase() })}
                    disabled={busy}
                    hitSlop={8}
                    style={styles.roleChip}
                    accessibilityRole="button"
                    accessibilityLabel={`Position for ${displayName}: ${roleLabel(m.role)}. Tap to change`}
                  >
                    <Text style={styles.roleChipText}>{roleLabel(m.role)}</Text>
                    <Pencil size={11} color={Colors.primary} strokeWidth={2.4} />
                  </Pressable>
                ) : (
                  <Text style={styles.memberRole}>{roleLabel(m.role)}</Text>
                )}
                {isAdmin && m.membershipId ? (
                  m.status === 'PENDING' ? (
                    <View style={styles.adminActions}>
                      <Pressable onPress={() => decide(m.membershipId as string, displayName, true)} disabled={busy} hitSlop={8} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={`Approve ${displayName}`}>
                        <Check size={16} color={Colors.tertiaryContainer} strokeWidth={2.4} />
                      </Pressable>
                      <Pressable onPress={() => decide(m.membershipId as string, displayName, false)} disabled={busy} hitSlop={8} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={`Decline ${displayName}`}>
                        <X size={16} color={Colors.error} strokeWidth={2.4} />
                      </Pressable>
                    </View>
                  ) : (
                    <Pressable onPress={() => remove(m.membershipId as string, displayName)} disabled={busy} hitSlop={8} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel={`Remove ${displayName}`}>
                      <UserMinus size={16} color={Colors.onSurfaceVariant} strokeWidth={2} />
                    </Pressable>
                  )
                ) : null}
              </View>
            );
          })}
        </View>
      </ScrollView>

      {/* Appoint a position */}
      <Modal visible={roleTarget !== null} transparent animationType="fade" onRequestClose={() => setRoleTarget(null)}>
        <Pressable style={styles.backdrop} onPress={() => setRoleTarget(null)} accessibilityLabel="Close">
          <Pressable style={styles.sheet} onPress={() => undefined}>
            <Text style={styles.sheetTitle}>Position for {roleTarget?.name}</Text>
            <Text style={styles.sheetHelp}>Choosing Chairperson, Secretary or Treasurer replaces the current holder.</Text>
            {ROLE_OPTIONS.map((o) => {
              const active = roleTarget?.role === o.value;
              return (
                <Pressable
                  key={o.value}
                  onPress={() => void appoint(o.value)}
                  style={[styles.sheetOption, active && styles.sheetOptionActive]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.sheetOptionLabel, active && { color: Colors.primary }]}>{o.label}</Text>
                    <Text style={styles.sheetOptionHelp}>{o.help}</Text>
                  </View>
                  {active ? <Check size={18} color={Colors.primary} strokeWidth={2.6} /> : null}
                </Pressable>
              );
            })}
          </Pressable>
        </Pressable>
      </Modal>

      {/* Join CTA */}
      {!isMember ? (
        <View style={styles.footer}>
          {status === 'PENDING' ? (
            <View style={styles.pendingRow}>
              <Clock size={18} color={Colors.gold} strokeWidth={2} />
              <Text style={styles.pendingText}>Join request pending approval</Text>
            </View>
          ) : (
            <PrimaryButton label="Request to join" onPress={() => join.mutate(c.id)} loading={join.isPending} />
          )}
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm, paddingBottom: 120, gap: Spacing.md },
  name: { ...Typography.headlineMd, color: Colors.onSurface },
  purpose: { ...Typography.labelMd, color: Colors.onSurfaceVariant },
  body: { ...Typography.bodyMd, color: Colors.onSurfaceVariant },
  card: { backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.outlineVariant, padding: Spacing.md },
  leadRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm },
  leadDivider: { borderTopWidth: 1, borderTopColor: Colors.outlineVariant },
  leadLabel: { ...Typography.labelMd, color: Colors.onSurfaceVariant, width: 96 },
  leadName: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1, textAlign: 'right' },
  statsRow: { flexDirection: 'row', gap: Spacing.sm },
  statCard: { flex: 1, alignItems: 'center', gap: 4, backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.outlineVariant, paddingVertical: Spacing.md },
  statValue: { ...Typography.titleMd, color: Colors.onSurface },
  statLabel: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  emptyText: { ...Typography.bodySm, color: Colors.onSurfaceVariant },
  chatRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, backgroundColor: Colors.iconBgPurple, borderRadius: Radius.lg, padding: Spacing.md },
  chatText: { ...Typography.labelMd, color: Colors.primary, flex: 1 },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  addBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 4, paddingHorizontal: Spacing.sm },
  addBtnText: { ...Typography.labelMd, color: Colors.primary },
  sectionTitle: { ...Typography.titleMd, color: Colors.onSurface, marginTop: Spacing.xs },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm },
  pendingTag: { ...Typography.labelSm, color: Colors.onWarning },
  adminActions: { flexDirection: 'row', gap: 4 },
  ownerActions: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  headerBtn: { padding: 4 },
  pressedBtn: { opacity: 0.6 },
  iconBtn: {
    width: 30, height: 30, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center',
    backgroundColor: Colors.surfaceContainerLowest, borderWidth: 1, borderColor: Colors.outlineVariant,
  },
  memberDivider: { borderTopWidth: 1, borderTopColor: Colors.outlineVariant },
  avatar: { width: 36, height: 36, borderRadius: Radius.full, backgroundColor: Colors.surfaceContainerHigh, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarImg: { width: '100%', height: '100%' },
  avatarText: { ...Typography.labelSm, color: Colors.primary, fontWeight: '700' as const },
  memberName: { ...Typography.bodyMd, color: Colors.onSurface, flex: 1 },
  memberRole: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  roleChip: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: Spacing.sm, paddingVertical: 4, borderRadius: Radius.full, backgroundColor: Colors.iconBgPurple },
  roleChipText: { ...Typography.labelSm, color: Colors.primary, fontWeight: '700' as const },
  backdrop: { flex: 1, backgroundColor: 'rgba(11,28,48,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Colors.background, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.containerMargin, gap: Spacing.sm, paddingBottom: Spacing.xl },
  sheetTitle: { ...Typography.titleMd, color: Colors.onSurface },
  sheetHelp: { ...Typography.labelSm, color: Colors.onSurfaceVariant, marginBottom: Spacing.xs },
  sheetOption: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, padding: Spacing.md, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLowest },
  sheetOptionActive: { borderColor: Colors.primary },
  sheetOptionLabel: { ...Typography.labelLg, color: Colors.onSurface },
  sheetOptionHelp: { ...Typography.labelSm, color: Colors.onSurfaceVariant },
  footer: { paddingHorizontal: Spacing.containerMargin, paddingTop: Spacing.sm, paddingBottom: Spacing.lg, backgroundColor: Colors.background, borderTopWidth: 1, borderTopColor: Colors.outlineVariant },
  pendingRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingVertical: Spacing.sm },
  pendingText: { ...Typography.labelMd, color: Colors.onWarning },
});

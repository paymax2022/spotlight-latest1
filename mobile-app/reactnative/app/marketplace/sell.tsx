// If the seller has listings → the My Listings command center (status chips,
// per-listing stats, quick actions: renew / pause·resume / mark sold / boost).
// If not → the zero-friction Sell entry CTA into the camera-first composer.
// States: skeletons (not spinners) on cold load; empty → Sell entry.
import Camera from 'lucide-react-native/icons/camera';
import CheckCircle2 from 'lucide-react-native/icons/circle-check';
import Circle from 'lucide-react-native/icons/circle';
import Eye from 'lucide-react-native/icons/eye';
import Heart from 'lucide-react-native/icons/heart';
import ListChecks from 'lucide-react-native/icons/list-checks';
import Pause from 'lucide-react-native/icons/pause';
import Pencil from 'lucide-react-native/icons/pencil';
import Play from 'lucide-react-native/icons/play';
import Plus from 'lucide-react-native/icons/plus';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Tag from 'lucide-react-native/icons/tag';
import Trash2 from 'lucide-react-native/icons/trash';
import TrendingUp from 'lucide-react-native/icons/trending-up';
import X from 'lucide-react-native/icons/x';
import Zap from 'lucide-react-native/icons/zap';
import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, Image, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Colors } from '@/constants/tokens';
import { Typography } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import { MarketColors, formatNaira, conditionLabel } from '@/features/marketplace';
import type { Listing, ListingStatus } from '@/features/marketplace';
import { confirmAsync } from '@/lib/confirm';
import { showToast } from '@/store/toastStore';
import { getErrorMessage } from '@/utils/errorMapper';
import {
  useMyListings,
  usePauseListing,
  useResumeListing,
  useRenewListing,
  useMarkSold,
  useBulkListings,
  useDeleteListing,
  usePurgeListing,
} from '@/features/marketplace/sell.hooks';

const STATUS_META: Record<ListingStatus, { label: string; color: keyof typeof MarketColors; bg: keyof typeof MarketColors }> = {
  active: { label: 'Live', color: 'ok', bg: 'okBg' },
  pending_review: { label: 'Pending review', color: 'warnText', bg: 'warnBg' },
  paused: { label: 'Paused', color: 'muted', bg: 'surfaceAlt' },
  sold: { label: 'Sold', color: 'brand', bg: 'okBg' },
  expired: { label: 'Expired', color: 'danger', bg: 'dangerBg' },
  draft: { label: 'Draft', color: 'muted', bg: 'surfaceAlt' },
  removed_policy: { label: 'Removed', color: 'danger', bg: 'dangerBg' },
  removed_user: { label: 'Removed', color: 'muted', bg: 'surfaceAlt' },
};

export default function SellTab() {
  const listingsQuery = useMyListings();
  const listings = listingsQuery.data ?? [];

  // Cold load → skeletons (offline-first convention, never a spinner on content).
  if (listingsQuery.isLoading) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <View style={styles.headerRow}>
          <Text style={styles.pageTitle}>My listings</Text>
        </View>
        <View style={styles.listPad}>
          {[0, 1, 2].map((i) => <ListingSkeleton key={i} />)}
        </View>
      </SafeAreaView>
    );
  }

  if (listingsQuery.isError) {
    return (
      <SafeAreaView style={styles.safe} edges={['top']}>
        <StateView kind="error" title="Couldn't load your listings" message="Check your connection and try again." actionLabel="Retry" onAction={() => listingsQuery.refetch()} />
      </SafeAreaView>
    );
  }

  if (listings.length === 0) return <SellEntry />;

  return <MyListings listings={listings} refreshing={listingsQuery.isRefetching} onRefresh={() => listingsQuery.refetch()} />;
}

function SellEntry() {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.sellEntryScroll} showsVerticalScrollIndicator={false}>
        <View style={styles.entryWrap}>
          <Text style={styles.entryTitle}>Sell on Spotlight</Text>
          <Text style={styles.entryBody}>List an item in minutes — snap a few photos and our composer does the rest. Escrow-ready by default, so buyers trust you faster.</Text>
          <View style={styles.entryCta}>
            <PrimaryButton label="Start a listing" onPress={() => router.push('/marketplace/sell/compose' as never)} />
          </View>
          <View style={styles.entryPoints}>
            <EntryPoint icon={CheckCircle2} text="Auto-approved categories go live in under 5 minutes" />
            <EntryPoint icon={CheckCircle2} text="Buyer-protection escrow built in" />
            <EntryPoint icon={CheckCircle2} text="Fair-price guidance so you price to sell" />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function EntryPoint({ icon: Icon, text }: { icon: React.ComponentType<{ size?: number; color?: string }>; text: string }) {
  return (
    <View style={styles.entryPointRow}>
      <Icon size={16} color={MarketColors.ok} />
      <Text style={styles.entryPointText}>{text}</Text>
    </View>
  );
}

function MyListings({ listings, refreshing, onRefresh }: { listings: Listing[]; refreshing: boolean; onRefresh: () => void }) {
  const [filter, setFilter] = useState<'all' | ListingStatus>('all');
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const bulk = useBulkListings();

  const filtered = filter === 'all' ? listings : listings.filter((l) => l.status === filter);
  const statusesPresent = Array.from(new Set(listings.map((l) => l.status)));

  const toggleSelect = (id: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const exitSelect = () => { setSelectMode(false); setSelected(new Set()); };

  const runBulk = async (action: 'delete' | 'pause') => {
    const ids = [...selected];
    if (ids.length === 0) return;

    // confirmAsync, never a raw multi-button Alert.alert: that is a silent no-op
    // on react-native-web, so the confirmation never rendered, doIt() never ran
    // and Delete did nothing at all on the web build.
    if (action === 'delete') {
      // Copy matches what the server actually does: DELETE /listings/:id is a
      // SOFT removal (status -> removed_user, row retained), so the old
      // "Permanently delete … can't be undone" was telling the seller something
      // untrue. Nothing in the backend hard-deletes a listing.
      const ok = await confirmAsync({
        title: `Remove ${ids.length} listing${ids.length === 1 ? '' : 's'}`,
        message: 'Buyers will no longer see them. They stay in your Removed filter.',
        confirmLabel: 'Remove',
        destructive: true,
      });
      if (!ok) return;
    }

    bulk.mutate({ ids, action }, {
      onSuccess: (r) => {
        showToast({
          variant: r.failed > 0 ? 'info' : 'success',
          title: action === 'delete' ? 'Listings removed' : 'Listings paused',
          message: r.failed > 0
            ? `${r.ok} done, ${r.failed} failed.`
            : `${r.ok} listing${r.ok === 1 ? '' : 's'} ${action === 'delete' ? 'removed' : 'paused'}.`,
        });
        exitSelect();
      },
      // Previously absent, so a failed bulk action was indistinguishable from a
      // successful one: nothing changed on screen either way.
      onError: () => showToast({
        variant: 'error',
        title: action === 'delete' ? 'Could not remove' : 'Could not pause',
        message: 'Please try again.',
      }),
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.headerRow}>
        <Text style={styles.pageTitle}>{selectMode ? `${selected.size} selected` : 'My listings'}</Text>
        {selectMode ? (
          <Pressable style={styles.selectBtn} onPress={exitSelect} accessibilityLabel="Cancel selection">
            <X size={16} color={MarketColors.brand} />
            <Text style={styles.selectBtnText}>Cancel</Text>
          </Pressable>
        ) : (
          <View style={{ flexDirection: 'row', gap: Spacing.xs }}>
            <Pressable style={styles.selectBtn} onPress={() => setSelectMode(true)} accessibilityLabel="Select listings">
              <ListChecks size={16} color={MarketColors.brand} />
              <Text style={styles.selectBtnText}>Select</Text>
            </Pressable>
            <Pressable style={styles.newBtn} onPress={() => router.push('/marketplace/sell/compose' as never)} accessibilityLabel="New listing">
              <Plus size={18} color="#FFFFFF" />
              <Text style={styles.newBtnText}>New</Text>
            </Pressable>
          </View>
        )}
      </View>

      {!selectMode && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          <FilterChip label="All" active={filter === 'all'} onPress={() => setFilter('all')} />
          {statusesPresent.map((s) => (
            <FilterChip key={s} label={STATUS_META[s].label} active={filter === s} onPress={() => setFilter(s)} />
          ))}
        </ScrollView>
      )}

      <ScrollView
        contentContainerStyle={styles.listPad}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={MarketColors.brand} />}
      >
        {filtered.length === 0 ? (
          <StateView kind="empty" title="Nothing here" message="No listings with this status." compact />
        ) : (
          filtered.map((l) => (
            <ListingRow key={l.id} listing={l} selectMode={selectMode} selected={selected.has(l.id)} onToggleSelect={() => toggleSelect(l.id)} />
          ))
        )}
        <View style={{ height: selectMode ? 120 : 100 }} />
      </ScrollView>

      {selectMode && selected.size > 0 && (
        <View style={styles.bulkBar}>
          {[...selected].some((id) => listings.find((l) => l.id === id)?.status === 'active') && (
            <Pressable style={styles.bulkAction} onPress={() => runBulk('pause')} disabled={bulk.isPending} accessibilityLabel="Pause selected">
              <Pause size={18} color={MarketColors.brand} />
              <Text style={styles.bulkActionText}>Pause</Text>
            </Pressable>
          )}
          <Pressable style={[styles.bulkAction, styles.bulkDelete]} onPress={() => runBulk('delete')} disabled={bulk.isPending} accessibilityLabel="Remove selected">
            <Trash2 size={18} color={MarketColors.danger} />
            <Text style={[styles.bulkActionText, { color: MarketColors.danger }]}>{bulk.isPending ? 'Working…' : 'Remove'}</Text>
          </Pressable>
        </View>
      )}
    </SafeAreaView>
  );
}

function FilterChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.filterChip, active && styles.filterChipActive]} onPress={onPress}>
      <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ListingRow({ listing, selectMode = false, selected = false, onToggleSelect }: { listing: Listing; selectMode?: boolean; selected?: boolean; onToggleSelect?: () => void }) {
  const pause = usePauseListing();
  const resume = useResumeListing();
  const renew = useRenewListing();
  const markSold = useMarkSold();
  const del = useDeleteListing();
  const purge = usePurgeListing();
  const meta = STATUS_META[listing.status];
  const cover = listing.media?.[0];
  const busy = pause.isPending || resume.isPending || renew.isPending || markSold.isPending || del.isPending || purge.isPending;

  // Two sequential booleans rather than one three-option Alert.alert. The Alert
  // form is a silent no-op on web, and confirmAsync is boolean-only — asking
  // "sold?" then "how?" keeps all three outcomes, including the abort path that
  // a single two-option prompt would drop.
  const confirmMarkSold = async () => {
    const proceed = await confirmAsync({
      title: 'Mark as sold',
      message: `Mark “${listing.title}” as sold? It will stop showing to buyers.`,
      confirmLabel: 'Mark sold',
    });
    if (!proceed) return;
    const viaEscrow = await confirmAsync({
      title: 'How did you sell it?',
      message: 'Escrow sales count towards your seller-protection record.',
      confirmLabel: 'Via Spotlight escrow',
      cancelLabel: 'Sold elsewhere',
    });
    markSold.mutate({ id: listing.id, viaEscrow });
  };

  // Permanent deletion is offered only AFTER a listing is removed, so erasing is
  // a deliberate second step rather than something reachable by mis-tapping the
  // primary action. removed_policy is excluded: a moderation removal is not the
  // seller's record to erase.
  const confirmPurge = async () => {
    const ok = await confirmAsync({
      title: 'Delete permanently?',
      message: `“${listing.title}” will be erased for good. This cannot be undone, and it is different from removing it — a removed listing can still be seen here.`,
      confirmLabel: 'Delete forever',
      destructive: true,
    });
    if (!ok) return;
    purge.mutate(listing.id, {
      onSuccess: () => showToast({ variant: 'success', title: 'Listing deleted permanently', message: listing.title }),
      // The server refuses when the listing carries orders, boosts, offers or
      // buyer threads. Surface ITS message — it names the actual blocker.
      onError: (e) => showToast({ variant: 'error', title: 'Could not delete permanently', message: getErrorMessage(e) }),
    });
  };

  const confirmDelete = async () => {
    const ok = await confirmAsync({
      title: 'Remove listing',
      message: `Take “${listing.title}” off the marketplace? Buyers will no longer see it. It stays in your Removed filter.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    del.mutate(listing.id, {
      onSuccess: () => showToast({ variant: 'success', title: 'Listing removed', message: listing.title }),
      onError: () => showToast({ variant: 'error', title: 'Could not remove', message: 'Please try again.' }),
    });
  };

  return (
    <View style={[styles.card, selectMode && selected && styles.cardSelected]}>
      <Pressable
        style={styles.cardTop}
        onPress={() => (selectMode ? onToggleSelect?.() : router.push(`/marketplace/listing/${listing.id}` as never))}
      >
        {selectMode ? (
          <View style={styles.checkWrap}>
            {selected ? <CheckCircle2 size={24} color={MarketColors.brand} /> : <Circle size={24} color={MarketColors.muted} />}
          </View>
        ) : null}
        {cover?.urlThumb ? <Image source={{ uri: cover.urlThumb }} style={styles.cardThumb} /> : <View style={[styles.cardThumb, styles.cardThumbEmpty]}><Tag size={20} color={MarketColors.muted} /></View>}
        <View style={styles.cardBody}>
          <Text style={styles.cardTitle} numberOfLines={1}>{listing.title}</Text>
          <Text style={styles.cardPrice}>{formatNaira(listing.priceKobo)}</Text>
          <View style={styles.cardMetaRow}>
            <View style={[styles.statusChip, { backgroundColor: MarketColors[meta.bg] }]}>
              <Text style={[styles.statusChipText, { color: MarketColors[meta.color] }]}>{meta.label}</Text>
            </View>
            <Text style={styles.cardCondition}>{conditionLabel(listing.condition)}</Text>
          </View>
        </View>
      </Pressable>

      {!selectMode && (
        <>
          <View style={styles.statsRow}>
            <Stat icon={Eye} value={listing.viewCount} label="views" />
            <Stat icon={Heart} value={listing.saveCount} label="saves" />
          </View>

          <View style={styles.actionsRow}>
            {listing.status !== 'sold' && listing.status !== 'removed_policy' && listing.status !== 'removed_user' ? (
              <QuickAction icon={Pencil} label="Edit" onPress={() => router.push(`/marketplace/sell/edit/${listing.id}` as never)} disabled={busy} />
            ) : null}
            {listing.status === 'active' ? (
              <QuickAction icon={Pause} label="Pause" onPress={() => pause.mutate(listing.id)} disabled={busy} />
            ) : listing.status === 'paused' ? (
              <QuickAction icon={Play} label="Resume" onPress={() => resume.mutate(listing.id)} disabled={busy} />
            ) : null}
            {listing.status === 'expired' ? (
              <QuickAction icon={RefreshCw} label="Renew" onPress={() => renew.mutate(listing.id)} disabled={busy} />
            ) : null}
            {listing.status !== 'sold' ? (
              <QuickAction icon={CheckCircle2} label="Mark sold" onPress={confirmMarkSold} disabled={busy} />
            ) : null}
            {(listing.status === 'active' || listing.status === 'paused') ? (
              <QuickAction icon={Zap} label="Boost" onPress={() => router.push(`/marketplace/boost/${listing.id}` as never)} disabled={busy} highlight />
            ) : null}
            <QuickAction icon={TrendingUp} label="Insights" onPress={() => router.push(`/marketplace/insights/${listing.id}` as never)} disabled={busy} />
            {listing.status !== 'removed_user' && listing.status !== 'removed_policy' ? (
              <QuickAction icon={Trash2} label={del.isPending ? 'Removing…' : 'Remove'} onPress={confirmDelete} disabled={busy} danger />
            ) : null}
            {listing.status === 'removed_user' ? (
              <QuickAction icon={Trash2} label={purge.isPending ? 'Deleting…' : 'Delete permanently'} onPress={confirmPurge} disabled={busy} danger />
            ) : null}
          </View>
        </>
      )}
    </View>
  );
}

function Stat({ icon: Icon, value, label }: { icon: React.ComponentType<{ size?: number; color?: string }>; value: number; label: string }) {
  return (
    <View style={styles.stat}>
      <Icon size={14} color={MarketColors.muted} />
      <Text style={styles.statValue}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

function QuickAction({ icon: Icon, label, onPress, disabled, highlight, danger }: { icon: React.ComponentType<{ size?: number; color?: string }>; label: string; onPress: () => void; disabled?: boolean; highlight?: boolean; danger?: boolean }) {
  const tint = danger ? MarketColors.danger : highlight ? MarketColors.brand : MarketColors.text;
  return (
    <Pressable
      style={[styles.action, highlight && styles.actionHighlight, danger && styles.actionDanger, disabled && styles.actionDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Icon size={15} color={tint} />
      <Text style={[styles.actionText, { color: tint }]}>{label}</Text>
    </Pressable>
  );
}

function ListingSkeleton() {
  return (
    <View style={styles.card}>
      <View style={styles.cardTop}>
        <View style={[styles.cardThumb, styles.skel]} />
        <View style={styles.cardBody}>
          <View style={[styles.skelBar, { width: '70%' }]} />
          <View style={[styles.skelBar, { width: '40%', marginTop: 8 }]} />
          <View style={[styles.skelBar, { width: '30%', marginTop: 8 }]} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.sm },
  pageTitle: { ...Typography.headlineMd, color: Colors.onSurface },
  newBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: MarketColors.brand, borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 8 },
  newBtnText: { ...Typography.labelMd, color: '#FFFFFF', fontWeight: '700' },
  selectBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1.5, borderColor: MarketColors.brand, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6 },
  selectBtnText: { ...Typography.labelMd, color: MarketColors.brand, fontWeight: '700' },
  checkWrap: { alignItems: 'center', justifyContent: 'center', paddingRight: Spacing.xs },
  cardSelected: { borderColor: MarketColors.brand, borderWidth: 1.5, backgroundColor: MarketColors.okBg },
  bulkBar: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', gap: Spacing.sm, padding: Spacing.md, paddingBottom: Spacing.lg, backgroundColor: MarketColors.surface, borderTopWidth: 1, borderTopColor: MarketColors.border },
  bulkAction: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1.5, borderColor: MarketColors.brand, borderRadius: Radius.lg, paddingVertical: 12 },
  bulkActionText: { ...Typography.labelLg, color: MarketColors.brand, fontWeight: '700' },
  bulkDelete: { borderColor: MarketColors.danger },
  filterRow: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.xs, paddingBottom: Spacing.sm },
  filterChip: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: Radius.full, borderWidth: 1, borderColor: MarketColors.border, backgroundColor: MarketColors.surface },
  filterChipActive: { borderColor: MarketColors.brand, backgroundColor: MarketColors.okBg },
  filterChipText: { ...Typography.labelMd, color: MarketColors.muted },
  filterChipTextActive: { color: MarketColors.brand, fontWeight: '700' },
  listPad: { paddingHorizontal: Spacing.containerMargin, gap: Spacing.sm },
  card: { backgroundColor: MarketColors.surface, borderRadius: Radius.lg, borderWidth: 1, borderColor: MarketColors.border, padding: Spacing.md, gap: Spacing.sm },
  cardTop: { flexDirection: 'row', gap: Spacing.sm },
  cardThumb: { width: 72, height: 72, borderRadius: Radius.md, backgroundColor: MarketColors.surfaceAlt },
  cardThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
  cardBody: { flex: 1, gap: 2 },
  cardTitle: { ...Typography.titleMd, color: MarketColors.text },
  cardPrice: { ...Typography.titleMd, color: MarketColors.brand },
  cardMetaRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginTop: 2 },
  statusChip: { borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2 },
  statusChipText: { ...Typography.labelSm, fontWeight: '700' },
  cardCondition: { ...Typography.labelSm, color: MarketColors.muted },
  statsRow: { flexDirection: 'row', gap: Spacing.lg, paddingTop: Spacing.xs, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: MarketColors.border },
  stat: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  statValue: { ...Typography.labelMd, color: MarketColors.text, fontWeight: '700' },
  statLabel: { ...Typography.labelSm, color: MarketColors.muted },
  actionsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  action: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.full, borderWidth: 1, borderColor: MarketColors.border, backgroundColor: MarketColors.surface },
  actionHighlight: { borderColor: MarketColors.brand, backgroundColor: MarketColors.okBg },
  actionDanger: { borderColor: MarketColors.danger, backgroundColor: MarketColors.dangerBg },
  actionDisabled: { opacity: 0.5 },
  actionText: { ...Typography.labelSm, fontWeight: '600' },
  // entry
  sellEntryScroll: { flexGrow: 1 },
  entryWrap: { alignItems: 'center', paddingHorizontal: Spacing.containerMargin, paddingVertical: Spacing.lg, gap: Spacing.sm },
  entryIcon: { width: 80, height: 80, borderRadius: 22, backgroundColor: MarketColors.okBg, alignItems: 'center', justifyContent: 'center' },
  entryTitle: { ...Typography.headlineMd, color: Colors.onSurface },
  entryBody: { ...Typography.bodyMd, color: MarketColors.muted, textAlign: 'center' },
  entryCta: { alignSelf: 'stretch', marginTop: Spacing.sm },
  entryPoints: { alignSelf: 'stretch', gap: Spacing.sm, marginTop: Spacing.md },
  entryPointRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  entryPointText: { ...Typography.labelMd, color: MarketColors.text, flex: 1 },
  // skeleton
  skel: { backgroundColor: MarketColors.surfaceAlt },
  skelBar: { height: 12, borderRadius: 6, backgroundColor: MarketColors.surfaceAlt },
});

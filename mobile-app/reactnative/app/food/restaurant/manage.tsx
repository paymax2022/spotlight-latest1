import ClipboardList from 'lucide-react-native/icons/clipboard-list';
import Plus from 'lucide-react-native/icons/plus';
import Trash2 from 'lucide-react-native/icons/trash';
import Users from 'lucide-react-native/icons/users';
import Wallet from 'lucide-react-native/icons/wallet';
import React, { useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TextInput, Switch, Pressable, ActivityIndicator, Image,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { confirmAsync, alertAsync } from '@/lib/confirm';
import { Colors } from '@/constants/tokens';
import { Spacing } from '@/constants/tokens';
import { Radius } from '@/constants/tokens';
import ScreenHeader from '@/components/ScreenHeader';
import PrimaryButton from '@/components/PrimaryButton';
import StateView from '@/components/StateView';
import AddressAutocompleteInput, { type SelectedAddress } from '@/components/AddressAutocompleteInput';
import {
  useMyStores, useStoreDetail, useCreateStoreWithImages, useUpdateStore, useSetAvailability,
  useCreateCategory, useDeleteCategory, useCreateItem, useDeleteItem, usePayoutReadiness,
  useMenuTaxonomy, useCreateTaxonomyItem, useUpdateItem,
} from '@/features/restaurantmerchant/hooks';
import type { MerchantMenuCategory, MerchantMenuItem, MerchantStore, StoreGeoPoint } from '@/features/restaurantmerchant/types';
import {
  categoryEditingMode, subcategoriesFor, validateItemDraft,
  type ItemDraft, type ItemDraftErrors, type TaxonomyCategory,
} from '@/features/restaurantmerchant/taxonomy';
import { parsePackagingPrice, packagingPriceInput } from '@/features/restaurantmerchant/packagingPrice';
import { formatNaira, parseNaira, ITEM_PRICE_BOUNDS } from '@/features/restaurantmerchant/money';
import NairaField from '@/features/restaurantmerchant/NairaField';
import StoreImagePicker, {
  StorefrontDraftPicker, emptyStorefrontDraft, type StorefrontDraft,
} from '@/features/restaurantmerchant/StoreImagePicker';
import DishPhotoField from '@/features/restaurantmerchant/DishPhotoField';
import TradingHoursEditor from '@/features/restaurantmerchant/TradingHoursEditor';
import { resolveActiveOutlet } from '@/features/restaurantmerchant/activeOutlet';

// Every price on this screen is NGN: the naira sign, grouping, and kobo only when there are some.
const naira = formatNaira;

// Opening for orders requires an APPROVED business verification (KYB) — see
// backend SetAvailability (ADR-033, fail-closed): closing is always allowed,
// but the backend rejects turning the switch ON with
// "business verification must be approved before opening for orders" until
// had zero signal anywhere on this screen for WHY the switch wouldn't turn on
// — the PayoutReadinessBanner below covers payouts, not opening, and reports
// on a separate concern. This turns the same kybStatus (already fetched via
// usePayoutReadiness for that banner) into a status-specific, actionable
// message so the owner knows whether to wait or to act.
function availabilityKybNotice(
  kybStatus: string | undefined,
): { title: string; message: string; actionLabel?: string } | null {
  if (!kybStatus || kybStatus === 'approved') return null;
  switch (kybStatus) {
    case 'submitted':
    case 'under_review':
      return {
        title: 'Verification in review',
        message: "Your business verification is being reviewed. This usually takes a few days — no action needed. We'll let you know the moment it's approved so you can open for orders.",
        actionLabel: 'View status',
      };
    case 'needs_more_info':
      return {
        title: 'More information needed',
        message: 'Your business verification needs more details before it can be approved.',
        actionLabel: 'Update verification',
      };
    case 'rejected':
      return {
        title: 'Verification declined',
        message: 'Your business verification was declined, so orders stay off until it is resolved.',
        actionLabel: 'Reapply',
      };
    case 'none':
    case 'draft':
    default:
      return {
        title: 'Business verification required',
        message: "You haven't completed business verification yet, so you can't open for orders.",
        actionLabel: 'Complete verification',
      };
  }
}

export default function ManageStoreScreen() {
  const stores = useMyStores();
  // Which outlet the console acts on. This used to be `stores.data?.[0]`, so an
  // owner running several restaurants could only ever manage the first — while
  // the order queue already spanned them all. 61 owners in the live data run
  // 2–3 outlets.
  const [outletId, setOutletId] = useState<string | null>(null);
  const { active: store, multi, outlets } = resolveActiveOutlet(stores.data, outletId);

  if (stores.isLoading) {
    return (
      <Shell>
        <StateView kind="loading" title="Loading your store" />
      </Shell>
    );
  }
  if (stores.isError) {
    return (
      <Shell>
        <StateView kind="error" title="Couldn't load your store" message="Pull to retry or check your connection."
          actionLabel="Retry" onAction={() => stores.refetch()} />
      </Shell>
    );
  }
  if (!store) return <CreateStore onDone={() => stores.refetch()} />;
  return (
    <ManageStore
      storeId={store.id}
      outlets={outlets}
      activeOutletId={store.id}
      onSwitchOutlet={setOutletId}
    />
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScreenHeader title="Manage Store" />
      {children}
    </SafeAreaView>
  );
}

function CreateStore({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [geo, setGeo] = useState<StoreGeoPoint | null>(null);
  const [photos, setPhotos] = useState<StorefrontDraft>(emptyStorefrontDraft);
  const create = useCreateStoreWithImages();
  const submit = () => {
    if (!name.trim() || !address.trim()) return;
    create.mutate(
      { store: { name: name.trim(), address: address.trim(), geo: geo ?? undefined }, logo: photos.logo, banner: photos.banner },
      {
        onSuccess: ({ imageError }) => { reportImageError(imageError); onDone(); },
        onError: (e) => alertAsync({ title: 'Could not create your store', message: (e as Error).message }),
      },
    );
  };
  return (
    <Shell>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text style={styles.lead}>Set up your restaurant to start receiving orders.</Text>
        <Card>
          <Field label="Restaurant name" value={name} onChangeText={setName} placeholder="Blue Yam Kitchen" />
          <AddressField
            label="Address"
            value={address}
            onChangeText={(t) => { setAddress(t); setGeo(null); }}
            geo={geo}
            onGeoChange={setGeo}
            placeholder="12 Marina, Lagos"
          />
          <Text style={styles.label}>Storefront pictures (optional)</Text>
          <StorefrontDraftPicker value={photos} onChange={setPhotos} />
          <Text style={styles.muted}>
            Customers see these first. You can change either one later from Store details.
          </Text>
        </Card>
        <PrimaryButton label="Create store" onPress={submit}
          loading={create.isPending} disabled={!name.trim() || !address.trim()} />
      </ScrollView>
    </Shell>
  );
}

/**
 * The pictures picked during set-up are uploaded AFTER the outlet is created, because the
 * upload URL is minted under the outlet's id. So a failed upload does not mean set-up
 * failed — the outlet exists and its menu, hours and orders are all reachable. Say that,
 * and point at where to retry, instead of an error dialog that implies nothing was saved.
 */
function reportImageError(message: string | null) {
  if (!message) return;
  alertAsync({
    title: 'Your outlet is ready',
    message: `${message} You can add the picture again from Store details.`,
  });
}

function ManageStore({
  storeId, outlets, activeOutletId, onSwitchOutlet,
}: {
  storeId: string;
  /** Every outlet the owner runs. Chips render only when there is more than one,
   *  but "Add outlet" is offered either way — that is how a second one appears. */
  outlets: MerchantStore[];
  activeOutletId: string;
  onSwitchOutlet: (id: string) => void;
}) {
  const detail = useStoreDetail(storeId);
  const update = useUpdateStore(storeId);
  const createOutlet = useCreateStoreWithImages();
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newGeo, setNewGeo] = useState<StoreGeoPoint | null>(null);
  const [newPhotos, setNewPhotos] = useState<StorefrontDraft>(emptyStorefrontDraft);
  const availability = useSetAvailability(storeId);
  const readiness = usePayoutReadiness();
  const kybStatus = readiness.data?.find((o) => o.restaurantId === storeId)?.kybStatus;
  const kybNotice = availabilityKybNotice(kybStatus);

  const server = detail.data?.store;
  const [name, setName] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  // Untouched until the owner picks a place or types over the address — see
  // geoVal below for why this needs its own "touched" flag rather than
  // reusing `address == null` the way the other fields do.
  const [geoTouched, setGeoTouched] = useState(false);
  const [geo, setGeo] = useState<StoreGeoPoint | null>(null);

  // Fall back to server values until the field is edited.
  const nameVal = name ?? server?.name ?? '';
  const descVal = description ?? server?.description ?? '';
  const addrVal = address ?? server?.address ?? '';
  // Same fallback, but a plain `?? server pin` would be wrong once the owner
  // retypes the address by hand: that clears any confirmed pin (geo becomes
  // null on purpose), and `null ?? serverPin` would silently resurrect the
  // stale one. geoTouched distinguishes "never touched" from "touched, and
  // now has no pin".
  const serverGeo = server?.geoLat != null && server?.geoLng != null
    ? { lat: server.geoLat, lng: server.geoLng, plusCode: server.plusCode ?? undefined } : null;
  const geoVal = geoTouched ? geo : serverGeo;
  const dirty = useMemo(
    () => server != null && (
      nameVal !== server.name
      || descVal !== (server.description ?? '')
      || addrVal !== server.address
      || (geoTouched && (geoVal?.lat !== serverGeo?.lat || geoVal?.lng !== serverGeo?.lng))
    ),
    [server, nameVal, descVal, addrVal, geoTouched, geoVal, serverGeo],
  );

  const saveProfile = () => {
    if (!nameVal.trim()) return;
    update.mutate(
      { name: nameVal.trim(), description: descVal, address: addrVal.trim(), geo: geoTouched ? (geoVal ?? undefined) : undefined },
      { onSuccess: () => { setName(null); setDescription(null); setAddress(null); setGeoTouched(false); setGeo(null); } },
    );
  };

  if (detail.isLoading) return <Shell><StateView kind="loading" title="Loading store" /></Shell>;
  if (detail.isError || !server) {
    return <Shell><StateView kind="error" title="Couldn't load store"
      actionLabel="Retry" onAction={() => detail.refetch()} /></Shell>;
  }

  return (
    <Shell>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {/* Outlet switcher — only when the owner runs more than one. Every section
            below (profile, packaging, menu) acts on the selected outlet, so this
            is the control that decides which shop gets edited. */}
        {outlets.length > 0 && (
          <View style={{ gap: 6 }}>
            <Text style={styles.label}>{outlets.length > 1 ? 'Outlet' : 'Your outlets'}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: Spacing.xs }}>
              {(outlets.length > 1 ? outlets : []).map((o) => {
                const selected = o.id === activeOutletId;
                return (
                  <Pressable
                    key={o.id}
                    onPress={() => onSwitchOutlet(o.id)}
                    style={[styles.outletChip, selected && styles.outletChipOn]}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`Manage ${o.name}${o.isOpen ? '' : ', closed'}`}
                  >
                    <Text style={[styles.outletChipText, selected && styles.outletChipTextOn]} numberOfLines={1}>
                      {o.name}
                    </Text>
                    {!o.isOpen && <Text style={styles.outletChipClosed}>Closed</Text>}
                  </Pressable>
                );
              })}
              <Pressable
                onPress={() => setAdding(true)}
                style={[styles.outletChip, styles.outletChipAdd]}
                accessibilityRole="button"
                accessibilityLabel="Add another outlet"
              >
                <Plus size={14} color={Colors.primary} />
                <Text style={styles.outletChipTextOn}>Add outlet</Text>
              </Pressable>
            </ScrollView>
          </View>
        )}

        {adding && (
          <Card>
            <Text style={styles.cardTitle}>New outlet</Text>
            <Text style={styles.muted}>
              A separate shop with its own menu, hours and packaging price. Orders for every
              outlet arrive in the same queue.
            </Text>
            <Field label="Outlet name" value={newName} onChangeText={setNewName} placeholder="Blue Yam — Lekki" />
            <AddressField
              label="Address"
              value={newAddress}
              onChangeText={(t) => { setNewAddress(t); setNewGeo(null); }}
              geo={newGeo}
              onGeoChange={setNewGeo}
              placeholder="12 Admiralty Way, Lekki"
            />
            <Text style={styles.label}>Storefront pictures (optional)</Text>
            <StorefrontDraftPicker value={newPhotos} onChange={setNewPhotos} />
            <PrimaryButton
              label="Create outlet"
              onPress={() => {
                if (!newName.trim() || !newAddress.trim()) return;
                createOutlet.mutate(
                  {
                    store: { name: newName.trim(), address: newAddress.trim(), geo: newGeo ?? undefined },
                    logo: newPhotos.logo,
                    banner: newPhotos.banner,
                  },
                  {
                    onSuccess: (res) => {
                      setAdding(false); setNewName(''); setNewAddress(''); setNewGeo(null); setNewPhotos(emptyStorefrontDraft());
                      reportImageError(res.imageError);
                      // Switch straight to the new outlet: the owner created it to
                      // work on it, and leaving them on the old one reads as failure.
                      if (res.store?.id) onSwitchOutlet(res.store.id);
                    },
                    onError: (e) => alertAsync({ title: 'Could not create the outlet', message: (e as Error).message }),
                  },
                );
              }}
              loading={createOutlet.isPending}
              disabled={!newName.trim() || !newAddress.trim()}
            />
            <Pressable onPress={() => setAdding(false)} accessibilityRole="button">
              <Text style={styles.muted}>Cancel</Text>
            </Pressable>
          </Card>
        )}

        {/* FOOD-UAT-A-010 (Option A): menu-building stays open before approval so
            applicants can prepare; this says plainly they are not live yet. */}
        {kybNotice && (kybStatus === 'submitted' || kybStatus === 'under_review' || kybStatus === 'needs_more_info') ? (
          <Card>
            <Text style={styles.payoutWarnTitle}>Pending approval — not yet accepting orders</Text>
            <Text style={styles.muted}>You can keep building your menu while we review your business.</Text>
          </Card>
        ) : null}

        <PayoutReadinessBanner storeId={storeId} />

        {/* Quick links to orders + earnings. */}
        <View style={styles.linkRow}>
          <Pressable onPress={() => router.push('/food/restaurant')} style={[styles.ordersLink, { flex: 1 }]}>
            <ClipboardList size={18} color={Colors.primary} />
            <Text style={styles.ordersLinkText}>Orders</Text>
          </Pressable>
          <Pressable onPress={() => router.push('/food/restaurant/earnings')} style={[styles.ordersLink, { flex: 1 }]}>
            <Wallet size={18} color={Colors.primary} />
            <Text style={styles.ordersLinkText}>Earnings</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push(`/food/restaurant/staff?outlet=${storeId}`)}
            style={[styles.ordersLink, { flex: 1 }]}
          >
            <Users size={18} color={Colors.primary} />
            <Text style={styles.ordersLinkText}>Staff</Text>
          </Pressable>
        </View>

        {/* Availability */}
        <Card>
          <View style={styles.rowBetween}>
            <View style={{ flex: 1 }}>
              <Text style={styles.cardTitle}>{server.isOpen ? 'Open for orders' : 'Closed'}</Text>
              <Text style={styles.muted}>
                {server.isOpen ? 'Customers can order now.' : 'Turn on to start receiving orders.'}
              </Text>
            </View>
            <Switch
              value={server.isOpen}
              disabled={availability.isPending}
              onValueChange={(v) =>
                availability.mutate(v, {
                  onError: async (e) => {
                    if (kybNotice) {
                      const go = await confirmAsync({
                        title: kybNotice.title,
                        message: kybNotice.message,
                        confirmLabel: kybNotice.actionLabel ?? 'OK',
                        cancelLabel: 'Not now',
                      });
                      if (go) router.push(`/food/restaurant/kyb?outlet=${storeId}`);
                      return;
                    }
                    alertAsync({
                      title: "Couldn't update store status",
                      message: (e as Error)?.message ?? 'Please try again.',
                    });
                  },
                })
              }
              trackColor={{ true: Colors.primary, false: Colors.outlineVariant }}
            />
          </View>
          {/* Why the switch won't turn on, when it's KYB and not something transient —
              shown proactively so the owner never has to tap it just to find out. */}
          {!server.isOpen && kybNotice && (
            <View style={[styles.payoutWarn, { marginTop: Spacing.sm }]} accessibilityRole="alert">
              <Text style={styles.payoutWarnTitle}>{kybNotice.title}</Text>
              <Text style={styles.muted}>{kybNotice.message}</Text>
              {kybNotice.actionLabel && (
                <Pressable onPress={() => router.push(`/food/restaurant/kyb?outlet=${storeId}`)} hitSlop={8}>
                  <Text style={styles.kybLink}>{kybNotice.actionLabel} →</Text>
                </Pressable>
              )}
            </View>
          )}
        </Card>

        {/* Trading hours: which days this outlet opens and when it shuts. Outside the
            window the server refuses immediate orders and tells the customer when it
            opens again; scheduled orders still come in. */}
        <Text style={styles.section}>Opening hours</Text>
        <TradingHoursEditor storeId={storeId} />

        {/* Profile */}
        <Text style={styles.section}>Store details</Text>
        <Card>
          <StoreImagePicker storeId={storeId} logoUrl={server.logoUrl} bannerUrl={server.bannerUrl} />
          <Field label="Restaurant name" value={nameVal} onChangeText={setName} placeholder="Blue Yam Kitchen" />
          <Field label="Description" value={descVal} onChangeText={setDescription} placeholder="What you're known for" multiline />
          <AddressField
            label="Address"
            value={addrVal}
            onChangeText={(t) => { setAddress(t); setGeoTouched(true); setGeo(null); }}
            geo={geoVal}
            onGeoChange={(g) => { setGeoTouched(true); setGeo(g); }}
            near={serverGeo ?? undefined}
            placeholder="12 Marina, Lagos"
          />
          <PrimaryButton label="Save changes" onPress={saveProfile}
            loading={update.isPending} disabled={!dirty || !nameVal.trim()} />
        </Card>

        {/* Packaging */}
        <Text style={styles.section}>Takeaway packaging</Text>
        <PackagingPrice storeId={storeId} store={server} />

        {/* Menu */}
        <Text style={styles.section}>Menu</Text>
        <MenuBuilder storeId={storeId} categories={detail.data?.categories ?? []} />
      </ScrollView>
    </Shell>
  );
}

// Trading and being PAID are gated separately: the merchant capability lets a
// (PY-007). Until now nothing joined them, so an outlet could take orders, settle
// them, and be skipped by every payout run with no signal at all — 709 outlets
// are in exactly that state.
// Shown only when this outlet is blocked. A banner that appears when everything
// is fine is noise, and gets ignored when it matters.
function PayoutReadinessBanner({ storeId }: { storeId: string }) {
  const readiness = usePayoutReadiness();
  const mine = readiness.data?.find((o) => o.restaurantId === storeId);
  if (!mine || mine.payable) return null;

  // The hold is almost always "business verification isn't approved" — and the
  // reason text says so in words the owner can't act on. When that's the cause the
  // whole banner is the way to fix it: tapping goes to the verification screen,
  // labelled for where they are (start it, check its status, answer a request for
  // more information, reapply). A hold with any other cause stays a plain notice.
  const kybAction = availabilityKybNotice(mine.kybStatus);
  const goToVerification = () => router.push(`/food/restaurant/kyb?outlet=${storeId}`);

  const body = (
    <>
      <Text style={styles.payoutWarnTitle}>Payouts are on hold for this outlet</Text>
      <Text style={styles.muted}>{mine.reason}</Text>
      {mine.unpaidKobo > 0 && (
        <Text style={styles.payoutWarnAmount}>
          {naira(mine.unpaidKobo)} already earned is waiting to be paid out.
        </Text>
      )}
      {kybAction ? (
        <Text style={styles.kybLink}>{kybAction.actionLabel ?? 'Open verification'} →</Text>
      ) : null}
    </>
  );

  if (!kybAction) {
    return <View style={styles.payoutWarn} accessibilityRole="alert">{body}</View>;
  }
  return (
    <Pressable
      onPress={goToVerification}
      style={({ pressed }) => [styles.payoutWarn, pressed && { opacity: 0.85 }]}
      accessibilityRole="button"
      accessibilityLabel={`Payouts are on hold. ${kybAction.actionLabel ?? 'Open business verification'}`}
      hitSlop={4}
    >
      {body}
    </Pressable>
  );
}

// The customer pays this ONCE PER PACK, so the owner is setting a price every
// future order carries — worth its own card rather than a fourth input buried in
// the profile form. The copy says where the money goes, because the honest answer
// is unusually good for the merchant: all of it, with no platform or rider cut.
function PackagingPrice({ storeId, store }: { storeId: string; store: MerchantStore }) {
  const update = useUpdateStore(storeId);
  const serverKobo = store.packagingFeeKobo;

  // null while untouched, so the field tracks the server value until the owner
  // actually edits it — the same pattern the profile form above uses.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // `?? undefined` deliberately: an older payload that omits the field is UNKNOWN,
  // and seeding the box with "0" would invite the owner to save a price of free
  // that they never chose.
  const serverInput = serverKobo === undefined ? '' : packagingPriceInput(serverKobo);
  const value = draft ?? serverInput;

  const parsed = parsePackagingPrice(value);
  const dirty = value !== serverInput;
  const canSave = dirty && parsed.ok && !update.isPending;

  const save = () => {
    const result = parsePackagingPrice(value);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setError(null);
    update.mutate(
      { packagingFeeKobo: result.kobo },
      {
        // Drop back to tracking the server, so what is displayed is what was
        // actually saved rather than what was typed.
        onSuccess: () => setDraft(null),
        onError: () => setError('Couldn’t save that price. Check your connection and try again.'),
      },
    );
  };

  const perPack = parsed.ok ? parsed.kobo : null;

  return (
    <Card>
      <Text style={styles.muted}>
        Charged once for every takeaway pack in an order. You keep all of it — Spotlight and the
        rider take no cut.
      </Text>

      <NairaField
        label="Price per pack"
        value={value}
        onChangeText={(t) => { setDraft(t); if (error) setError(null); }}
        placeholder="200"
        error={error ?? (dirty && !parsed.ok ? parsed.error : null)}
      />

      {error ? null : perPack !== null ? (
        <Text style={styles.muted}>
          {perPack === 0
            ? 'Customers won’t be charged for packaging.'
            : `A 3-pack order adds ${naira(perPack * 3)} for the customer.`}
        </Text>
      ) : null}

      <PrimaryButton
        label="Save packaging price"
        onPress={save}
        loading={update.isPending}
        disabled={!canSave}
      />
    </Card>
  );
}

function MenuBuilder({ storeId, categories }: { storeId: string; categories: MerchantMenuCategory[] }) {
  const taxonomy = useMenuTaxonomy();
  // Legacy category management is only legal when the taxonomy route is not
  // mounted (a confirmed 404). Offering it while the read is pending or failed —
  // or merely because the tree is empty — surfaced a form whose POST always 403s.
  const mode = categoryEditingMode(taxonomy);
  const taxonomyOn = mode === 'taxonomy';
  const legacyOn = mode === 'legacy';
  const tree = taxonomy.data ?? [];
  const [newCat, setNewCat] = useState('');
  const createCat = useCreateCategory(storeId);
  const deleteCat = useDeleteCategory(storeId);
  const deleteItem = useDeleteItem(storeId);
  const updateItem = useUpdateItem(storeId);

  const setStock = (itemId: string, name: string, inStock: boolean) =>
    updateItem.mutate({ itemId, patch: { isAvailable: inStock } }, {
      onError: (e) => alertAsync({ title: `Could not update ${name}`, message: (e as Error).message }),
    });

  const addCategory = () => {
    if (!newCat.trim()) return;
    createCat.mutate(newCat.trim(), { onSuccess: () => setNewCat('') });
  };
  const confirmDeleteItem = async (itemId: string, itemName: string) => {
    const ok = await confirmAsync({ title: 'Remove item', message: `Delete "${itemName}"?`, confirmLabel: 'Delete', destructive: true });
    if (ok) deleteItem.mutate(itemId);
  };

  return (
    <View style={{ gap: Spacing.md }}>
      {taxonomyOn && tree.length > 0 ? <TaxonomyAddItem storeId={storeId} tree={tree} /> : null}

      {taxonomyOn && tree.length === 0 ? (
        <Text style={styles.muted}>
          Spotlight manages menu categories. None are available yet — check back shortly.
        </Text>
      ) : null}

      {legacyOn && categories.length === 0 ? (
        <Text style={styles.muted}>No categories yet. Add one below to start building your menu.</Text>
      ) : null}

      {categories.map((cat) => (
        <Card key={cat.id}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>{cat.name}</Text>
            {legacyOn ? (
              <Pressable
                onPress={() =>
                  cat.items.length > 0
                    ? alertAsync({ title: 'Category not empty', message: 'Remove its items before deleting the category.' })
                    : deleteCat.mutate(cat.id)
                }
                hitSlop={8}
              >
                <Trash2 size={18} color={Colors.error} />
              </Pressable>
            ) : null}
          </View>

          {cat.items.map((it) => (
            <View key={it.id} style={styles.itemRow}>
              {/* The photo the owner added, so the list reads like the menu customers
                  see. Rows without one stay as they were — a missing photo is not a
                  fault to point at, and a lapsed signed URL shows nothing. */}
              {it.imageUrl ? (
                <Image
                  source={{ uri: it.imageUrl }}
                  style={styles.thumb}
                  resizeMode="cover"
                  accessibilityLabel={`${it.name} photo`}
                />
              ) : null}
              <View style={{ flex: 1 }}>
                <Text style={styles.itemName}>{it.name}</Text>
                <Text style={styles.muted}>{naira(it.priceKobo)}{it.isAvailable ? '' : ' · out of stock'}</Text>
              </View>
              <View style={{ alignItems: 'center', gap: 2 }}>
                <Switch
                  value={it.isAvailable}
                  onValueChange={(v) => setStock(it.id, it.name, v)}
                  accessibilityLabel={`${it.name} in stock`}
                />
                <Text style={styles.muted}>{it.isAvailable ? 'In stock' : 'Out'}</Text>
              </View>
              <MaxQtyField item={it} storeId={storeId} />
              <Pressable onPress={() => confirmDeleteItem(it.id, it.name)} hitSlop={8}>
                <Trash2 size={16} color={Colors.outline} />
              </Pressable>
            </View>
          ))}

          {legacyOn ? <AddItem storeId={storeId} categoryId={cat.id} /> : null}
        </Card>
      ))}

      {/* Add category: owners cannot create categories once the admin taxonomy is on */}
      {legacyOn ? (
      <Card>
        <Text style={styles.cardTitle}>Add a category</Text>
        <View style={styles.inlineRow}>
          <TextInput
            value={newCat} onChangeText={setNewCat} placeholder="e.g. Mains"
            placeholderTextColor={Colors.outline} style={[styles.input, { flex: 1 }]}
          />
          <Pressable onPress={addCategory} style={styles.addBtn} disabled={createCat.isPending}>
            <Plus size={18} color="#fff" />
          </Pressable>
        </View>
      </Card>
      ) : null}
    </View>
  );
}

function TaxonomyAddItem({ storeId, tree }: { storeId: string; tree: TaxonomyCategory[] }) {
  const [draft, setDraft] = useState<ItemDraft>({ categoryId: null, subcategoryId: null, name: '', priceNaira: '', prepMinutes: '', imageUrl: '' });
  // Local preview of the picked dish photo. The draft carries the object key the item is
  // saved with; this is only what the box shows until the menu is re-read.
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [errors, setErrors] = useState<ItemDraftErrors>({});
  const createItem = useCreateTaxonomyItem(storeId);
  const subs = subcategoriesFor(tree, draft.categoryId);

  const submit = () => {
    const r = validateItemDraft(draft, tree);
    if (!r.ok) {
      setErrors(r.errors);
      return;
    }
    setErrors({});
    createItem.mutate(r.payload, {
      onSuccess: () => {
        setDraft((d) => ({ ...d, subcategoryId: null, name: '', priceNaira: '', prepMinutes: '', imageUrl: '' }));
        setPhotoUri(null);
      },
      onError: (e) => alertAsync({ title: 'Could not add the item', message: (e as Error).message }),
    });
  };

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>Add an item</Text>
      <Text style={styles.label}>Category</Text>
      <View style={styles.chipWrap}>
        {tree.map((c) => {
          const on = draft.categoryId === c.id;
          return (
            <Pressable key={c.id} accessibilityRole="button" accessibilityState={{ selected: on }}
              onPress={() => setDraft((d) => ({ ...d, categoryId: c.id, subcategoryId: null }))}
              style={[styles.outletChip, on && styles.outletChipOn]}>
              <Text style={[styles.outletChipText, on && styles.outletChipTextOn]}>{c.name}</Text>
            </Pressable>
          );
        })}
      </View>
      {errors.category ? <Text style={styles.errorText}>{errors.category}</Text> : null}

      {subs.length > 0 ? (
        <>
          <Text style={styles.label}>Sub-category (optional)</Text>
          <View style={styles.chipWrap}>
            {subs.map((s) => {
              const on = draft.subcategoryId === s.id;
              return (
                <Pressable key={s.id} accessibilityRole="button" accessibilityState={{ selected: on }}
                  onPress={() => setDraft((d) => ({ ...d, subcategoryId: on ? null : s.id }))}
                  style={[styles.outletChip, on && styles.outletChipOn]}>
                  <Text style={[styles.outletChipText, on && styles.outletChipTextOn]}>{s.name}</Text>
                </Pressable>
              );
            })}
          </View>
          {errors.subcategory ? <Text style={styles.errorText}>{errors.subcategory}</Text> : null}
        </>
      ) : null}

      <TextInput value={draft.name} onChangeText={(name) => setDraft((d) => ({ ...d, name }))} placeholder="Item name"
        placeholderTextColor={Colors.outline} style={styles.input} />
      {errors.name ? <Text style={styles.errorText}>{errors.name}</Text> : null}
      <NairaField
        label="Price"
        value={draft.priceNaira}
        onChangeText={(priceNaira) => setDraft((d) => ({ ...d, priceNaira }))}
        placeholder="2500"
        error={errors.price}
      />
      <TextInput value={draft.prepMinutes ?? ''} onChangeText={(prepMinutes) => setDraft((d) => ({ ...d, prepMinutes }))}
        placeholder="Prep time in minutes (optional, 5 to 180)" keyboardType="number-pad"
        placeholderTextColor={Colors.outline} style={styles.input} />
      {errors.prep ? <Text style={styles.errorText}>{errors.prep}</Text> : null}

      <DishPhotoField
        storeId={storeId}
        value={draft.imageUrl ?? ''}
        uri={photoUri}
        onChange={(key, uri) => { setDraft((d) => ({ ...d, imageUrl: key })); setPhotoUri(uri); }}
      />

      <PrimaryButton label="Add item" onPress={submit} loading={createItem.isPending} />
    </View>
  );
}

// Dietary labels and allergen warnings, stored together as the item's dietary_tags
// (the backend keeps one open-vocabulary tag set; customers see them on the menu).
const DIETARY_TAG_OPTIONS = ['vegan', 'vegetarian', 'halal', 'gluten-free', 'spicy'];
const ALLERGEN_TAG_OPTIONS = ['contains-nuts', 'contains-dairy', 'contains-eggs', 'contains-gluten', 'contains-shellfish', 'contains-soy', 'contains-fish'];

function AddItem({ storeId, categoryId }: { storeId: string; categoryId: string }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [photo, setPhoto] = useState<{ key: string; uri: string | null }>({ key: '', uri: null });
  const [error, setError] = useState<string | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const toggleTag = (t: string) => setTags((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]));
  const createItem = useCreateItem(storeId);
  const add = () => {
    if (!name.trim()) { setError('Enter the item name.'); return; }
    // Text -> integer kobo through the shared rules (> 0, <= the server ceiling, 2 decimals),
    // never `Math.round(Number(x) * 100)`.
    const parsed = parseNaira(price, ITEM_PRICE_BOUNDS);
    if (!parsed.ok) { setError(parsed.error); return; }
    setError(null);
    createItem.mutate(
      { categoryId, name: name.trim(), priceKobo: parsed.kobo, imageUrl: photo.key || undefined, dietaryTags: tags },
      { onSuccess: () => { setName(''); setPrice(''); setPhoto({ key: '', uri: null }); setTags([]); } },
    );
  };
  return (
    <View style={{ gap: 6 }}>
      <DishPhotoField
        storeId={storeId}
        value={photo.key}
        uri={photo.uri}
        onChange={(key, uri) => setPhoto({ key, uri })}
      />
      <TextInput value={name} onChangeText={(t) => { setName(t); if (error) setError(null); }} placeholder="Item name"
        placeholderTextColor={Colors.outline} style={styles.input} />
      <View style={[styles.inlineRow, { alignItems: 'flex-start' }]}>
        <NairaField
          flex={1}
          value={price}
          onChangeText={(t) => { setPrice(t); if (error) setError(null); }}
          placeholder="Price"
          accessibilityLabel="Item price in naira"
        />
        <Pressable onPress={add} style={styles.addBtn} disabled={createItem.isPending} accessibilityLabel="Add item">
          {createItem.isPending ? <ActivityIndicator color="#fff" size="small" /> : <Plus size={18} color="#fff" />}
        </Pressable>
      </View>
      <Text style={styles.label}>Dietary and allergens (optional)</Text>
      <View style={styles.chipWrap}>
        {[...DIETARY_TAG_OPTIONS, ...ALLERGEN_TAG_OPTIONS].map((t) => {
          const on = tags.includes(t);
          return (
            <Pressable key={t} accessibilityRole="button" accessibilityState={{ selected: on }}
              onPress={() => toggleTag(t)} style={[styles.outletChip, on && styles.outletChipOn]}>
              <Text style={[styles.outletChipText, on && styles.outletChipTextOn]}>{t}</Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </View>
  );
}

/** Per-order quantity cap for one item (FOOD-UAT-B-008). Blank = platform default. */
function MaxQtyField({ item, storeId }: { item: MerchantMenuItem; storeId: string }) {
  const update = useUpdateItem(storeId);
  const [val, setVal] = useState(item.maxQtyPerOrder ? String(item.maxQtyPerOrder) : '');
  const commit = () => {
    const trimmed = val.trim();
    const n = trimmed === '' ? 0 : Number(trimmed);
    if (!Number.isInteger(n) || n < 0 || n > 1000) {
      alertAsync({ title: 'Max per order', message: 'Enter a whole number from 1 to 1000, or leave blank for no limit.' });
      return;
    }
    if (n === (item.maxQtyPerOrder ?? 0)) return;
    update.mutate({ itemId: item.id, patch: { maxQtyPerOrder: n, expectedVersion: item.version } }, {
      onError: (e) => alertAsync({ title: `Could not update ${item.name}`, message: (e as Error).message }),
    });
  };
  return (
    <TextInput
      value={val} onChangeText={setVal} onBlur={commit} onSubmitEditing={commit}
      placeholder="Max/order" keyboardType="number-pad" placeholderTextColor={Colors.outline}
      accessibilityLabel={`${item.name} maximum quantity per order`}
      style={[styles.input, { width: 84, paddingVertical: 4 }]}
    />
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

function Field({
  label, value, onChangeText, placeholder, multiline, keyboardType,
}: {
  label: string; value: string; onChangeText: (t: string) => void; placeholder?: string; multiline?: boolean;
  keyboardType?: 'default' | 'decimal-pad';
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        value={value} onChangeText={onChangeText} placeholder={placeholder}
        placeholderTextColor={Colors.outline} multiline={multiline} keyboardType={keyboardType}
        style={[styles.input, multiline && { height: 76, textAlignVertical: 'top' }]}
      />
    </View>
  );
}

/**
 * Address field for a store's own location (create / new outlet / edit profile).
 * Wraps the shared map-backed AddressAutocompleteInput so the owner gets live
 * suggestions + confirm-on-map instead of a plain text box.
 *
 * `geo` is lifted to the caller (not local state) because the resolved pin is
 * more than UI state here: CreateRestaurant/UpdateRestaurant both accept an
 * optional geo_lat/geo_lng/plus_code and, when present, write it directly
 * instead of re-geocoding the address text — a pin the owner confirmed on the
 * map beats a rooftop-centroid guess from the string alone. `onChangeText`
 * must itself clear the caller's geo when the owner types over a resolved
 * address (see each call site), same as any other invalidated-on-edit field.
 *
 * Recent-address chips are switched off: those are a customer's past DELIVERY
 * spots, not relevant when an owner is entering their own restaurant's fixed
 * address.
 */
function AddressField({
  label, value, onChangeText, geo, onGeoChange, near, placeholder,
}: {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  geo: StoreGeoPoint | null;
  onGeoChange: (geo: StoreGeoPoint | null) => void;
  near?: { lat: number; lng: number };
  placeholder?: string;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={styles.label}>{label}</Text>
      <AddressAutocompleteInput
        value={value}
        onChangeText={onChangeText}
        onSelect={(a: SelectedAddress) => {
          onChangeText(a.label);
          onGeoChange({ lat: a.lat, lng: a.lng, plusCode: a.plusCode });
        }}
        near={near}
        resolved={Boolean(geo)}
        // Reopening a store whose location was already saved must show that pin —
        // otherwise the field looks like the address never took (see the prop).
        savedPlusCode={geo?.plusCode ?? null}
        surface="checkout"
        placeholder={placeholder}
        enableRecents={false}
        inlineDropdown
        // A shop's pin is a permanent, customer-facing fact — it decides who sees the
        // outlet in "near me" and where a rider drives. An offline placeholder coordinate
        // must never be written as that fact; the picker keeps the address as text instead
        // and the server geocodes the words.
        requireVerifiedPin
      />
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  body: { padding: Spacing.md, gap: Spacing.md, paddingBottom: Spacing.xxl },
  lead: { color: Colors.onSurfaceVariant, fontSize: 15 },
  section: { color: Colors.onSurface, fontSize: 16, fontWeight: '700', marginTop: Spacing.sm },
  card: {
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.lg, padding: Spacing.md,
    gap: Spacing.sm, borderWidth: 1, borderColor: Colors.outlineVariant,
  },
  cardTitle: { color: Colors.onSurface, fontSize: 16, fontWeight: '700' },
  muted: { color: Colors.onSurfaceVariant, fontSize: 13 },
  errorText: { color: Colors.error, fontSize: 13 },
  outletChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 220,
    paddingHorizontal: Spacing.sm, paddingVertical: 8, borderRadius: Radius.full,
    borderWidth: 1, borderColor: Colors.outlineVariant, backgroundColor: Colors.surfaceContainerLowest,
  },
  outletChipOn: { borderColor: Colors.primary, backgroundColor: Colors.surfaceContainerLow },
  outletChipAdd: { borderStyle: 'dashed', borderColor: Colors.primary },
  payoutWarn: {
    gap: 4, padding: Spacing.md, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: Colors.error, backgroundColor: Colors.surfaceContainerLowest,
  },
  payoutWarnTitle: { color: Colors.error, fontSize: 14, fontWeight: '700' },
  payoutWarnAmount: { color: Colors.onSurface, fontSize: 13, fontWeight: '600' },
  kybLink: { color: Colors.primary, fontSize: 13, fontWeight: '700', marginTop: 2 },
  outletChipText: { color: Colors.onSurfaceVariant, fontSize: 13, fontWeight: '600' },
  outletChipTextOn: { color: Colors.primary },
  outletChipClosed: { color: Colors.onSurfaceVariant, fontSize: 11 },
  label: { color: Colors.onSurfaceVariant, fontSize: 13, fontWeight: '600' },
  input: {
    borderWidth: 1, borderColor: Colors.outlineVariant, borderRadius: Radius.md,
    paddingHorizontal: Spacing.sm, paddingVertical: 10, color: Colors.onSurface, fontSize: 15,
    backgroundColor: Colors.background,
  },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  itemRow: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.sm,
    paddingVertical: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.outlineVariant,
  },
  itemName: { color: Colors.onSurface, fontSize: 15, fontWeight: '600' },
  // The dish photo in an item row: small, square, and never the row's focus.
  thumb: {
    width: 44, height: 44, borderRadius: Radius.md, backgroundColor: Colors.surfaceContainerLow,
  },
  addBtn: {
    backgroundColor: Colors.primary, borderRadius: Radius.md, height: 44, width: 44,
    alignItems: 'center', justifyContent: 'center',
  },
  linkRow: { flexDirection: 'row', gap: Spacing.sm },
  ordersLink: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.sm,
    backgroundColor: Colors.surfaceContainerLowest, borderRadius: Radius.md,
    borderWidth: 1, borderColor: Colors.outlineVariant, paddingHorizontal: Spacing.md, paddingVertical: 12,
  },
  ordersLinkText: { color: Colors.primary, fontSize: 15, fontWeight: '700' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
});

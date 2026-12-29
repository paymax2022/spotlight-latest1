// Typed data layer the screens code against. Mirrors fx.api.ts: mock-flagged.
// /api/finance/transport land.
// IRON RULES honoured here:
//  • fare floors/ceilings/commission come from the SERVER — never computed here.

import { mockAllowed } from '@/config/mockPolicy';
import { api } from '@/api/client';
import { SERVICE_INTERESTS, COVERAGE_FALLBACK, STATE_OPTIONS, resolveOnboardingOptions, pickStringArray } from '../deliveryOnboarding';
import type { AreaOption, OnboardingOptions } from '../deliveryOnboarding';
import type {
  MobilityHome,
  PricingConfig,
  RideEstimate,
  RideEstimateRequest,
  RideRequest,
  Trip,
  FareOffer,
  ShareLink,
  RateDraft,
  Rating,
  ServiceType,
  TrustedContact,
  SafetyIncident,
  DriverProfile,
  OnboardingSubmitDraft,
  DocumentDraft,
  VehicleDraft,
  DriverRideRequest,
  DriverEarnings,
  Kobo,
  LatLng,
  TripMessage,
  TripChatRole,
  RideSettings,
  UpdateRideSettingsInput,
} from '../types/mobility.types';
import {
  mockEstimate,
  mockPricingConfig,
  makeTrip,
  mockStore,
  MOCK_QUICK_TILES,
  MOCK_HISTORY,
  MOCK_DRIVER,
  MOCK_VEHICLE,
  MOCK_TRUSTED_CONTACTS,
  mockDriver,
  mockDriverRequests,
  mockEarnings,
  mockListTripMessages,
  mockSendTripMessage,
  mockGetRideSettings,
  mockUpdateRideSettings,
} from './mobility.mock';

const USE_MOCK =
  mockAllowed(process.env.EXPO_PUBLIC_MOBILITY_USE_MOCK, true);

// Go backend mounts the mobility + driver route groups directly under
// /api/finance (siblings of the legacy /transport group). The frontend-web Next
// proxies /api/v1/mobility/* → /api/finance/mobility/* and /api/v1/driver/* →
// /api/finance/driver/*, so BASE is /api/v1 and each call appends /mobility/...
// or /driver/... — e.g. /api/v1/mobility/home.
const BASE = '/api/v1';
const delay = (ms = 320) => new Promise((r) => setTimeout(r, ms));
const unwrap = <T>(res: { data: { data?: T } & T }): T => (res.data?.data ?? res.data) as T;
const idemHeader = (key: string) => ({ headers: { 'Idempotency-Key': key } });

// The backend returns trips as a nested envelope
//   { trip: {...}, driver: {...}, vehicle: {...}, fareOffer: {...} }
// (all camelCase). The screens expect a FLAT Trip with driver/vehicle/fareOffer
// attached, so collapse the envelope here. If a plain (already-flat) trip is
// returned we pass it through unchanged.
type TripEnvelope = {
  trip?: Partial<Trip>;
  driver?: Trip['driver'];
  vehicle?: Trip['vehicle'];
  fareOffer?: Trip['fareOffer'];
};
// Live trips carry flat pickupAddress/destAddress strings (no coordinates in
// from the flat address when the nested one is absent so Trip.pickup/dest are
// ALWAYS present — the type stays strict and no screen needs a guard.
function ensurePlaces(trip: Partial<Trip>): Trip {
  return {
    ...(trip as Trip),
    pickup: trip.pickup ?? { lat: 0, lng: 0, address: trip.pickupAddress ?? '' },
    dest: trip.dest ?? { lat: 0, lng: 0, address: trip.destAddress ?? '' },
  };
}

function flattenTrip(raw: TripEnvelope | Trip | null | undefined): Trip {
  const env = (raw ?? {}) as TripEnvelope & Partial<Trip>;
  // Flat shape already: no nested `trip` key → the object *is* the trip.
  if (!env.trip) return ensurePlaces(env as Partial<Trip>);
  return ensurePlaces({
    ...(env.trip as Trip),
    driver: env.driver ?? env.trip.driver ?? null,
    vehicle: env.vehicle ?? env.trip.vehicle ?? null,
    fareOffer: env.fareOffer ?? env.trip.fareOffer ?? null,
  });
}

export async function getHome(): Promise<MobilityHome> {
  if (USE_MOCK) {
    await delay();
    return {
      activeTrip: mockStore.activeTrip,
      profile: { name: 'Ada', photoUrl: null, rating: 4.9 },
      quickTiles: MOCK_QUICK_TILES.map((t) => t.id),
      safetyReminder: 'Always confirm the plate number and your trip PIN before getting in.',
    };
  }
  // Backend home is snake_case: { active_trip, profile, quick_tiles, safety_reminder }
  // (Go gin.H keys — see backend/internal/transport/customer_handler.go:Home).
  // active_trip is a trip envelope (or null); flatten it for the screens.
  const body = unwrap<{
    active_trip?: TripEnvelope | null;
    activeTrip?: TripEnvelope | null;
    profile?: MobilityHome['profile'];
    quick_tiles?: string[];
    quickTiles?: string[];
    safety_reminder?: string;
    safetyReminder?: string;
  }>(await api.get(`${BASE}/mobility/home`));
  const active = body?.active_trip ?? body?.activeTrip;
  return {
    activeTrip: active ? flattenTrip(active) : null,
    profile: body?.profile ?? null,
    quickTiles: body?.quick_tiles ?? body?.quickTiles ?? [],
    safetyReminder: body?.safety_reminder ?? body?.safetyReminder ?? '',
  };
}

export async function getPricingConfig(
  serviceType: ServiceType,
  zone?: string,
): Promise<PricingConfig> {
  if (USE_MOCK) {
    await delay(200);
    return mockPricingConfig(serviceType, zone);
  }
  return unwrap<PricingConfig>(
    await api.get(`${BASE}/mobility/config/pricing`, { params: { zone, service_type: serviceType } }),
  );
}

export async function estimateRide(req: RideEstimateRequest): Promise<RideEstimate> {
  if (USE_MOCK) {
    await delay(420);
    return mockEstimate(req);
  }
  return unwrap<RideEstimate>(
    await api.post(`${BASE}/mobility/rides/estimate`, {
      pickup: req.pickup,
      dest: req.dest,
      service_type: req.serviceType,
    }),
  );
}

export async function requestRide(req: RideRequest): Promise<Trip> {
  if (USE_MOCK) {
    await delay(900);
    const est = mockEstimate({ pickup: req.pickup, dest: req.dest, serviceType: req.serviceType });
    const isOffer = req.pricingMode === 'offer';
    const trip = makeTrip({
      serviceType: req.serviceType,
      pricingMode: req.pricingMode,
      pickup: req.pickup,
      dest: req.dest,
      distanceM: est.distanceM,
      durationS: est.durationS,
      systemFareKobo: est.systemFareKobo,
      fareKobo: isOffer ? (req.offerKobo ?? est.systemFareKobo) : est.systemFareKobo,
      surgeMultiplier: est.surgeMultiplier,
      paymentMethod: req.paymentMethod,
      polyline: est.polyline,
      phase: isOffer ? 'fare_negotiating' : 'requested',
      status: 'requested',
      fareOffer: isOffer
        ? {
            id: `offer_${Date.now()}`,
            tripId: 'pending',
            riderOfferKobo: req.offerKobo ?? est.systemFareKobo,
            driverCounterKobo: null,
            status: 'pending',
            createdAt: new Date().toISOString(),
          }
        : null,
    });
    mockStore.activeTrip = trip;
    return trip;
  }
  return flattenTrip(
    unwrap<TripEnvelope>(
      await api.post(
        `${BASE}/mobility/rides/request`,
        {
          pickup: req.pickup,
          dest: req.dest,
          service_type: req.serviceType,
          pricing_mode: req.pricingMode,
          offer_kobo: req.offerKobo,
          payment_method: req.paymentMethod,
        },
        idemHeader(req.idempotencyKey),
      ),
    ),
  );
}

// backend/internal/transport/paystackcheckout — a genuinely separate,
// server-initiated Paystack rail (same pattern as food/api.ts's
// initiateFoodOrderPaystack), NOT the wallet-top-up-then-spend trick
// usePurchasePayment's built-in card rail uses. Only instant pricing is
// supported — see RequestRidePaystackFunded's doc comment on the Go side.

export interface PaystackCheckoutIntent {
  reference: string;
  authorizationUrl: string;
  accessCode?: string;
  amountKobo: number;
}

export interface PaystackCheckoutStatus {
  reference: string;
  status: 'pending' | 'processing' | 'confirmed' | 'amount_mismatch' | 'order_failed' | 'refunded';
  tripId?: string;
  amountKobo?: number;
}

export async function initiateRidePaystack(
  req: Pick<RideRequest, 'pickup' | 'dest' | 'serviceType' | 'idempotencyKey'> & { email?: string; callbackUrl?: string },
): Promise<PaystackCheckoutIntent> {
  if (USE_MOCK) {
    await delay(600);
    return {
      reference: `rideorder-${req.idempotencyKey}`,
      authorizationUrl: `https://paystack.test/mock/${req.idempotencyKey}`,
      amountKobo: 0,
    };
  }
  return unwrap<PaystackCheckoutIntent>(
    await api.post(
      `${BASE}/mobility/rides/paystack/initiate`,
      {
        pickup: req.pickup,
        dest: req.dest,
        service_type: req.serviceType,
        pricing_mode: 'instant',
        email: req.email,
        callback_url: req.callbackUrl,
      },
      idemHeader(req.idempotencyKey),
    ),
  );
}

export async function getRidePaystackStatus(reference: string): Promise<PaystackCheckoutStatus> {
  if (USE_MOCK) {
    await delay(400);
    return { reference, status: 'confirmed', tripId: 'mock-trip-1', amountKobo: 0 };
  }
  return unwrap<PaystackCheckoutStatus>(
    await api.get(`${BASE}/mobility/rides/paystack/${encodeURIComponent(reference)}/status`),
  );
}

/** Rider makes (or updates) an offer. Server validates the range → 422 if out of bounds. */
export async function makeOffer(tripId: string, offerKobo: Kobo): Promise<FareOffer> {
  if (USE_MOCK) {
    await delay(500);
    const trip = mockStore.activeTrip;
    const offer: FareOffer = {
      id: `offer_${Date.now()}`,
      tripId,
      riderOfferKobo: offerKobo,
      driverCounterKobo: null,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    if (trip) {
      trip.phase = 'fare_negotiating';
      trip.fareOffer = offer;
    }
    return offer;
  }
  return unwrap<FareOffer>(await api.post(`${BASE}/mobility/rides/${tripId}/offer`, { offer_kobo: offerKobo }));
}

/** Rider accepts a driver's counter; server re-escrows the delta. Idempotent.
 *  The backend responds with the accepted FareOffer (NOT a trip), so we re-fetch
 *  the trip afterwards to hand the screens the full, flattened Trip they read
 *  (phase / driver / vehicle / fareOffer). */
export async function acceptCounter(tripId: string, idempotencyKey: string): Promise<Trip> {
  if (USE_MOCK) {
    await delay(700);
    const trip = mockStore.activeTrip;
    if (trip && trip.fareOffer?.driverCounterKobo != null) {
      trip.fareKobo = trip.fareOffer.driverCounterKobo;
      trip.fareOffer.status = 'accepted';
      trip.phase = 'driver_assigned';
      trip.status = 'accepted';
      trip.driver = MOCK_DRIVER;
      trip.vehicle = MOCK_VEHICLE;
      trip.driverEtaS = 240;
    }
    return trip!;
  }
  // get the updated Trip (phase advances to driver_assigned on the server).
  await api.post(`${BASE}/mobility/rides/${tripId}/accept-counter`, {}, idemHeader(idempotencyKey));
  return getTrip(tripId);
}

export async function getTrip(tripId: string): Promise<Trip> {
  if (USE_MOCK) {
    await delay(260);
    if (mockStore.activeTrip?.id === tripId) return advanceMockTrip(mockStore.activeTrip);
    const found = MOCK_HISTORY.find((t) => t.id === tripId);
    if (!found) throw new Error('Trip not found');
    return found;
  }
  return flattenTrip(unwrap<TripEnvelope>(await api.get(`${BASE}/mobility/rides/${tripId}`)));
}

export async function getActiveTrip(): Promise<Trip | null> {
  if (USE_MOCK) {
    await delay(220);
    return mockStore.activeTrip ? advanceMockTrip(mockStore.activeTrip) : null;
  }
  // Backend returns { activeTrip: null } (or the field absent) when the rider is
  // idle, and { activeTrip: {...envelope} } during a live trip.
  const body = unwrap<{ activeTrip?: TripEnvelope | null }>(await api.get(`${BASE}/mobility/rides/active`));
  return body?.activeTrip ? flattenTrip(body.activeTrip) : null;
}

export async function cancelRide(tripId: string, reason: string): Promise<Trip> {
  if (USE_MOCK) {
    await delay(500);
    const trip = mockStore.activeTrip;
    if (trip) {
      trip.phase = 'cancelled';
      trip.status = 'cancelled';
      trip.paymentStatus = 'refunded';
      mockStore.activeTrip = null;
    }
    return trip ?? makeTrip({ phase: 'cancelled', status: 'cancelled' });
  }
  return unwrap<Trip>(await api.post(`${BASE}/mobility/rides/${tripId}/cancel`, { reason }));
}

// ─── Safety ───────────────────────────────────────────────────────────────────
export async function shareTrip(tripId: string): Promise<ShareLink> {
  if (USE_MOCK) {
    await delay(400);
    const token = `shr_${Math.random().toString(36).slice(2, 10)}`;
    if (mockStore.activeTrip) mockStore.activeTrip.shareToken = token;
    return { token, url: `https://paymax.app/t/${token}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
  }
  // Backend returns { shareToken, url, expiresAt }; map shareToken → token.
  const body = unwrap<{ shareToken: string; url: string; expiresAt: string }>(
    await api.post(`${BASE}/mobility/rides/${tripId}/share`, {}),
  );
  return { token: body.shareToken, url: body.url, expiresAt: body.expiresAt };
}

export async function triggerSos(
  tripId: string,
  loc: LatLng,
  description?: string,
): Promise<SafetyIncident> {
  if (USE_MOCK) {
    await delay(450);
    if (mockStore.activeTrip) mockStore.activeTrip.safetyHold = true;
    return { id: `inc_${Date.now()}`, tripId, type: 'sos', status: 'open', createdAt: new Date().toISOString() };
  }
  return unwrap<SafetyIncident>(
    await api.post(`${BASE}/mobility/rides/${tripId}/sos`, { lat: loc.lat, lng: loc.lng, description }),
  );
}

export async function getTrustedContacts(): Promise<TrustedContact[]> {
  if (USE_MOCK) {
    await delay(220);
    return [...MOCK_TRUSTED_CONTACTS];
  }
  // Backend wraps the list: { contacts: [...] }.
  const body = unwrap<{ contacts?: TrustedContact[] }>(await api.get(`${BASE}/mobility/trusted-contacts`));
  return body?.contacts ?? [];
}

export async function addTrustedContact(name: string, phone: string): Promise<TrustedContact> {
  if (USE_MOCK) {
    await delay(350);
    const created = { id: `tc_${Date.now()}`, name, phone };
    MOCK_TRUSTED_CONTACTS.push(created);
    return created;
  }
  return unwrap<TrustedContact>(await api.post(`${BASE}/mobility/trusted-contacts`, { name, phone }));
}

export async function deleteTrustedContact(id: string): Promise<void> {
  if (USE_MOCK) {
    await delay(200);
    const i = MOCK_TRUSTED_CONTACTS.findIndex((c) => c.id === id);
    if (i >= 0) MOCK_TRUSTED_CONTACTS.splice(i, 1);
    return;
  }
  await api.delete(`${BASE}/mobility/trusted-contacts/${id}`);
}

export async function rateTrip(tripId: string, draft: RateDraft, idempotencyKey: string): Promise<Rating> {
  if (USE_MOCK) {
    await delay(600);
    if (mockStore.activeTrip?.id === tripId) mockStore.activeTrip.rated = true;
    const h = MOCK_HISTORY.find((t) => t.id === tripId);
    if (h) h.rated = true;
    return {
      id: `rate_${Date.now()}`,
      tripId,
      stars: draft.stars,
      comment: draft.comment ?? null,
      tipKobo: draft.tipKobo ?? 0,
      createdAt: new Date().toISOString(),
    };
  }
  return unwrap<Rating>(
    await api.post(
      `${BASE}/mobility/rides/${tripId}/rate`,
      { stars: draft.stars, comment: draft.comment, tip_kobo: draft.tipKobo },
      idemHeader(idempotencyKey),
    ),
  );
}

export async function getHistory(): Promise<Trip[]> {
  if (USE_MOCK) {
    await delay();
    return [...MOCK_HISTORY].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  }
  // Backend wraps the list: { trips: [...] }. History rows are flat trips —
  // run them through flattenTrip so pickup/dest Places are always present.
  const body = unwrap<{ trips?: Partial<Trip>[] }>(await api.get(`${BASE}/mobility/history`));
  return (body?.trips ?? []).map((t) => flattenTrip(t as Trip));
}

// DRIVER endpoints

export async function getDriverMe(): Promise<DriverProfile> {
  if (USE_MOCK) {
    await delay(280);
    return { ...mockDriver.profile };
  }
  try {
    return normalizeDriverProfile(unwrap<Partial<DriverProfile> & Record<string, any>>(await api.get(`${BASE}/driver/me`)));
  } catch (e) {
    // Backend answers 404 "driver not found" for a user who has never started
    // onboarding. That is the normal first-visit state, not a failure: show the
    // "Drive with Spotlight" onboarding gate instead of the generic error screen.
    if ((e as { response?: { status?: number } })?.response?.status === 404) {
      return normalizeDriverProfile({});
    }
    throw e;
  }
}

// The backend profile omits fields the screens read unconditionally
// payload cannot crash the driver home screen.
function normalizeDriverProfile(raw: Partial<DriverProfile> & Record<string, any>): DriverProfile {
  const vehicles = Array.isArray(raw.vehicles) ? raw.vehicles : [];
  return {
    id: raw.id ?? '',
    name: raw.name ?? '',
    phone: raw.phone ?? null,
    email: raw.email ?? null,
    photoUrl: raw.photoUrl ?? null,
    verificationStatus: raw.verificationStatus ?? 'not_started',
    rejectionReason: raw.rejectionReason ?? null,
    online: raw.online ?? raw.status === 'online',
    serviceCategories: raw.serviceCategories ?? [],
    commission: raw.commission ?? { tier: 'standard', platformPct: 20, driverPct: 80 },
    documents: raw.documents ?? [],
    vehicle: raw.vehicle ?? vehicles[0] ?? null,
    rating: raw.rating ?? 0,
    serviceInterests: pickStringArray(raw, 'serviceInterests', 'service_interests'),
    coverageAreas: pickStringArray(raw, 'coverageAreas', 'coverage_areas'),
  };
}

export async function submitDriverOnboarding(draft: OnboardingSubmitDraft): Promise<DriverProfile> {
  if (USE_MOCK) {
    await delay(700);
    mockDriver.profile = {
      ...mockDriver.profile,
      phone: draft.phone,
      email: draft.email,
      photoUrl: draft.photoUrl ?? null,
      serviceCategories: draft.serviceCategories,
      verificationStatus: 'submitted',
    };
    return { ...mockDriver.profile };
  }
  return unwrap<DriverProfile>(
    await api.post(`${BASE}/driver/onboarding/submit`, {
      phone: draft.phone,
      email: draft.email,
      photo_url: draft.photoUrl,
      service_categories: draft.serviceCategories,
    }),
  );
}

// Mirrors the health-intake attachment flow (features/health/api.ts): request a
// presigned R2 PUT URL from the backend, then the caller PUTs the file binary to
// it and submits the resulting object key via uploadDriverDocument(). No storage
// backend is invented here — this reuses the same R2 presign pattern (Cloudflare
// R2, whichever bucket R2_BUCKET names) the rest of the app uses. The bucket is
// deliberately not written down here: it is environment config, and the last
// name hardcoded in prose outlived the bucket itself.
// no-op and the flow still exercises end-to-end.
export interface DriverDocPresign {
  /** Presigned PUT URL the client uploads the raw bytes to. */
  uploadUrl: string;
  /** Object key/URL to persist against the document once the PUT succeeds. */
  fileUrl: string;
}

/** Parcel courier evidence the same presign accepts (never a driver_documents row). */
export type ParcelEvidenceType = 'parcel_pickup' | 'parcel_proof';

export async function presignDriverDocument(input: {
  docType: DocumentDraft['docType'] | ParcelEvidenceType;
  fileName: string;
  mimeType: string;
}): Promise<DriverDocPresign> {
  if (USE_MOCK) {
    await delay(260);
    const key = `driver/documents/${input.docType}-${Date.now()}-${input.fileName}`;
    return { uploadUrl: `mock://r2/${key}`, fileUrl: key };
  }
  return unwrap<DriverDocPresign>(
    await api.post(`${BASE}/driver/documents/presign`, {
      doc_type: input.docType,
      file_name: input.fileName,
      mime_type: input.mimeType,
    }),
  );
}

/**
 * The backend only presigns jpeg/png/webp/pdf, and binds the Content-Type into
 * the signature. The picker can hand back `image/jpg` or the generic
 * `application/octet-stream`, which the backend 400s — so map to the canonical
 * type (falling back to the file extension) before presigning and PUTting.
 */
export function normalizeDocMimeType(mimeType: string | undefined, fileName: string): string {
  const m = (mimeType ?? '').toLowerCase().trim();
  if (m === 'image/jpg' || m === 'image/pjpeg') return 'image/jpeg';
  if (m && m !== 'application/octet-stream') return m;
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  const byExt: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
  return byExt[ext] ?? m;
}

/**
 * Full driver-document upload: presign → PUT the picked file to R2 → submit the
 * resulting object key via uploadDriverDocument(). Returns the updated profile.
 * `file` is a PickedUpload from the shared registration filePicker (image or
 * document). Mock uploadUrls are no-ops so mock dev still round-trips.
 */
export async function uploadDriverDocumentFile(input: {
  docType: DocumentDraft['docType'];
  file: { uri: string; name: string; mimeType: string };
  expiryDate?: string;
}): Promise<DriverProfile> {
  const { docType, file, expiryDate } = input;
  const fileUrl = await uploadDriverFile(docType, file);
  return uploadDriverDocument({ docType, fileUrl, expiryDate });
}

/**
 * Presign → PUT the file to R2; returns the server-chosen object key. Shared by
 * driver documents and the parcel courier's pickup photo / proof of delivery.
 */
export async function uploadDriverFile(
  docType: DocumentDraft['docType'] | ParcelEvidenceType,
  file: { uri: string; name: string; mimeType: string },
): Promise<string> {
  const mimeType = normalizeDocMimeType(file.mimeType, file.name);
  const { uploadUrl, fileUrl } = await presignDriverDocument({
    docType,
    fileName: file.name,
    mimeType,
  });
  // Live: PUT the binary to the presigned R2 URL. Mock URLs are skipped.
  if (!uploadUrl.startsWith('mock://')) {
    const blob = await (await fetch(file.uri)).blob();
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      body: blob,
      headers: { 'Content-Type': mimeType },
    });
    if (!res.ok) throw new Error(`R2 upload failed (${res.status})`);
  }
  return fileUrl;
}

export async function uploadDriverDocument(draft: DocumentDraft): Promise<DriverProfile> {
  if (USE_MOCK) {
    await delay(500);
    const docs = mockDriver.profile.documents.filter((d) => d.docType !== draft.docType);
    docs.push({
      id: `doc_${Date.now()}`,
      docType: draft.docType,
      fileUrl: draft.fileUrl,
      status: 'uploaded',
      expiryDate: draft.expiryDate ?? null,
    });
    mockDriver.profile = { ...mockDriver.profile, documents: docs };
    return { ...mockDriver.profile };
  }
  await api.post(`${BASE}/driver/documents`, {
    doc_type: draft.docType,
    file_url: draft.fileUrl,
    expiry_date: draft.expiryDate,
  });
  return getDriverMe();
}

export async function addDriverVehicle(draft: VehicleDraft): Promise<DriverProfile> {
  if (USE_MOCK) {
    await delay(550);
    mockDriver.profile = {
      ...mockDriver.profile,
      vehicle: { id: `veh_${Date.now()}`, ...draft },
    };
    return { ...mockDriver.profile };
  }
  await api.post(`${BASE}/driver/vehicle`, {
    plate_number: draft.plateNumber,
    make: draft.make,
    model: draft.model,
    year: draft.year,
    color: draft.color,
    category: draft.category,
    capacity: draft.capacity,
    vehicle_type: draft.vehicleType,
  });
  return getDriverMe();
}

export async function setDriverStatus(
  status: 'online' | 'offline',
  loc?: LatLng,
): Promise<DriverProfile> {
  if (USE_MOCK) {
    await delay(300);
    if (mockDriver.profile.verificationStatus !== 'approved') {
      const err = new Error('Only approved drivers can go online.') as Error & { code?: string; status?: number };
      err.code = 'NOT_PERMITTED';
      err.status = 403;
      throw err;
    }
    mockDriver.profile = { ...mockDriver.profile, online: status === 'online' };
    return { ...mockDriver.profile };
  }
  await api.patch(`${BASE}/driver/status`, { status, lat: loc?.lat, lng: loc?.lng });
  return getDriverMe();
}

export async function getDriverRequests(): Promise<DriverRideRequest[]> {
  if (USE_MOCK) {
    await delay(360);
    return mockDriverRequests();
  }
  return unwrap<DriverRideRequest[]>(await api.get(`${BASE}/driver/requests`));
}

export async function acceptDriverRequest(tripId: string, idempotencyKey: string): Promise<Trip> {
  if (USE_MOCK) {
    await delay(600);
    return makeTrip({ id: tripId, phase: 'driver_assigned', status: 'accepted', driver: MOCK_DRIVER, vehicle: MOCK_VEHICLE });
  }
  return unwrap<Trip>(await api.post(`${BASE}/driver/requests/${tripId}/accept`, {}, idemHeader(idempotencyKey)));
}

export async function counterDriverRequest(tripId: string, counterKobo: Kobo): Promise<FareOffer> {
  if (USE_MOCK) {
    await delay(450);
    return {
      id: `offer_${Date.now()}`,
      tripId,
      riderOfferKobo: 0,
      driverCounterKobo: counterKobo,
      status: 'countered',
      createdAt: new Date().toISOString(),
    };
  }
  return unwrap<FareOffer>(await api.post(`${BASE}/driver/requests/${tripId}/counter`, { counter_kobo: counterKobo }));
}

export async function driverArrive(tripId: string): Promise<Trip> {
  if (USE_MOCK) { await delay(350); return makeTrip({ id: tripId, phase: 'driver_arriving', status: 'accepted', driver: MOCK_DRIVER, vehicle: MOCK_VEHICLE, driverEtaS: 60 }); }
  return unwrap<Trip>(await api.post(`${BASE}/driver/trips/${tripId}/arrive`, {}));
}

export async function driverVerifyPin(tripId: string, pin: string): Promise<Trip> {
  if (USE_MOCK) {
    await delay(400);
    if (!/^\d{4}$/.test(pin)) {
      const err = new Error('Incorrect PIN. Ask the rider for their 4-digit trip PIN.') as Error & { code?: string; status?: number };
      err.code = 'INVALID_PIN';
      err.status = 422;
      throw err;
    }
    return makeTrip({ id: tripId, phase: 'pin_verified', status: 'accepted', driver: MOCK_DRIVER, vehicle: MOCK_VEHICLE });
  }
  return unwrap<Trip>(await api.post(`${BASE}/driver/trips/${tripId}/verify-pin`, { pin }));
}

export async function driverStart(tripId: string): Promise<Trip> {
  if (USE_MOCK) { await delay(350); return makeTrip({ id: tripId, phase: 'in_progress', status: 'picked_up', driver: MOCK_DRIVER, vehicle: MOCK_VEHICLE, startedAt: new Date().toISOString() }); }
  return unwrap<Trip>(await api.post(`${BASE}/driver/trips/${tripId}/start`, {}));
}

/**
 * Completing a trip settles it — for wallet/card trips the escrowed fare
 * splits to the driver's wallet as usual; for a CASH trip there is no
 * escrow (the rider paid the driver directly), so the platform instead
 * debits the driver's own wallet for its commission. platformFeeKobo is
 * only present on that cash path — the driver screen uses it to show
 * "₦X was deducted as the platform fee" instead of the wallet-credit copy.
 */
export async function driverComplete(tripId: string): Promise<Trip & { platformFeeKobo?: number }> {
  if (USE_MOCK) { await delay(500); return makeTrip({ id: tripId, phase: 'completed', status: 'completed', paymentStatus: 'settled', driver: MOCK_DRIVER, vehicle: MOCK_VEHICLE, completedAt: new Date().toISOString(), tripPin: null }); }
  return unwrap<Trip & { platformFeeKobo?: number }>(await api.post(`${BASE}/driver/trips/${tripId}/complete`, {}));
}

export async function getDriverEarnings(): Promise<DriverEarnings> {
  if (USE_MOCK) { await delay(380); return mockEarnings(); }
  return unwrap<DriverEarnings>(await api.get(`${BASE}/driver/earnings`));
}

export async function driverSos(loc: LatLng, tripId?: string): Promise<SafetyIncident> {
  if (USE_MOCK) { await delay(400); return { id: `inc_${Date.now()}`, tripId: tripId ?? null, type: 'sos', status: 'open', createdAt: new Date().toISOString() }; }
  return unwrap<SafetyIncident>(await api.post(`${BASE}/driver/sos`, { trip_id: tripId, lat: loc.lat, lng: loc.lng }));
}

// Advances the singleton active trip through phases over time so the rider
// screens can demo searching → assigned → arriving → in-progress without a driver.
function advanceMockTrip(trip: Trip): Trip {
  if (['completed', 'cancelled', 'no_show'].includes(trip.phase)) return trip;
  const ageMs = Date.now() - new Date(trip.createdAt).getTime();

  // Negotiating: simulate a driver counter ~6s after a rider offer.
  if (trip.phase === 'fare_negotiating' && trip.fareOffer && trip.fareOffer.status === 'pending' && ageMs > 6_000) {
    const counter = Math.round(trip.fareOffer.riderOfferKobo * 1.08);
    trip.fareOffer = { ...trip.fareOffer, driverCounterKobo: counter, status: 'countered' };
    return trip;
  }
  if (trip.phase === 'fare_negotiating') return trip;

  // Instant flow: requested → assigned (8s) → arriving (16s) → (rider stays here
  // until driver verifies PIN; in-progress reached via verify in driver app).
  if (trip.phase === 'requested' && ageMs > 8_000) {
    trip.phase = 'driver_assigned';
    trip.status = 'accepted';
    trip.driver = MOCK_DRIVER;
    trip.vehicle = MOCK_VEHICLE;
    trip.driverEtaS = 300;
  }
  if (trip.phase === 'driver_assigned' && ageMs > 16_000) {
    trip.phase = 'driver_arriving';
    trip.driverEtaS = 90;
  }
  if (trip.phase === 'driver_arriving' && ageMs > 30_000) {
    trip.phase = 'in_progress';
    trip.status = 'picked_up';
    trip.startedAt = trip.startedAt ?? new Date().toISOString();
  }
  if (trip.phase === 'in_progress' && ageMs > 50_000) {
    trip.phase = 'completed';
    trip.status = 'completed';
    trip.paymentStatus = 'settled';
    trip.completedAt = new Date().toISOString();
    trip.tripPin = null;
  }
  return trip;
}

/** Clears the mock active trip (used after rider finishes the completed flow). */
export function clearMockActiveTrip(): void {
  if (USE_MOCK) mockStore.activeTrip = null;
}

// Registered under both /mobility (rider) and /driver (driver) on the backend,
// pointing at the same handler — object-level authz is the real gate, not the
// URL prefix. `role` here only selects which prefix this app's own client uses,
// matching every other rider/driver-split function in this file.
function chatBase(role: TripChatRole): string {
  return role === 'driver' ? `${BASE}/driver` : `${BASE}/mobility`;
}

/** Maps the raw (snake_case) wire shape to the camelCase TripMessage type. */
function mapTripMessage(raw: any): TripMessage {
  return {
    id: raw.id,
    tripId: raw.trip_id,
    senderId: raw.sender_id,
    senderRole: raw.sender_role,
    body: raw.body,
    attachmentUrl: raw.attachment_url ?? null,
    createdAt: raw.created_at,
  };
}

export async function listTripMessages(tripId: string, role: TripChatRole): Promise<TripMessage[]> {
  if (USE_MOCK) { await delay(200); return mockListTripMessages(tripId); }
  const res = await api.get(`${chatBase(role)}/trips/${encodeURIComponent(tripId)}/messages`);
  const raw = res.data?.messages;
  return Array.isArray(raw) ? raw.map(mapTripMessage) : [];
}

export async function sendTripMessage(tripId: string, role: TripChatRole, body: string): Promise<TripMessage> {
  if (USE_MOCK) { await delay(250); return mockSendTripMessage(tripId, role, body); }
  const res = await api.post(`${chatBase(role)}/trips/${encodeURIComponent(tripId)}/messages`, { body });
  return mapTripMessage(res.data?.message);
}

// GET/PUT /mobility/profile. The backend lazily creates a default row on first
// GET, so this is always safe to call. PUT is a partial update (COALESCE on the
// server): an omitted field keeps its current value.
export async function getRideSettings(): Promise<RideSettings> {
  if (USE_MOCK) { await delay(220); return mockGetRideSettings(); }
  return unwrap<RideSettings>(await api.get(`${BASE}/mobility/profile`));
}

export async function updateRideSettings(patch: UpdateRideSettingsInput): Promise<RideSettings> {
  if (USE_MOCK) { await delay(300); return mockUpdateRideSettings(patch); }
  return unwrap<RideSettings>(
    await api.put(`${BASE}/mobility/profile`, {
      default_payment: patch.defaultPayment ?? '',
      home_address: patch.homeAddress,
      work_address: patch.workAddress,
    }),
  );
}

export { USE_MOCK };

// --- Delivery provider onboarding (Slice A) ---

export async function setDriverServiceProfile(
  interests: string[],
  areas: string[],
): Promise<{ service_interests: string[]; coverage_areas: string[] }> {
  // Guarded like every other onboarding call: when the module is mocked,
  // submitDriverOnboarding never creates a driver row server-side, so letting
  // this one call through 403s with "not a registered driver" and the provider
  // cannot finish onboarding.
  if (USE_MOCK) {
    await delay(250);
    mockDriver.profile = { ...mockDriver.profile, serviceInterests: interests, coverageAreas: areas };
    return { service_interests: interests, coverage_areas: areas };
  }
  return unwrap<{ service_interests: string[]; coverage_areas: string[] }>(
    await api.put(`${BASE}/driver/service-profile`, { service_interests: interests, coverage_areas: areas }),
  );
}

async function fetchDriverOnboardingOptions(): Promise<OnboardingOptions> {
  if (USE_MOCK) {
    await delay(120);
    return { services: SERVICE_INTERESTS, states: STATE_OPTIONS, coverageAreas: COVERAGE_FALLBACK };
  }
  const data = unwrap<{
    services: { value: string; label: string }[];
    states: { value: string; label: string }[];
    coverage_areas: AreaOption[];
  }>(await api.get(`${BASE}/driver/onboarding-options`));
  const iconByValue: Record<string, string> = Object.fromEntries(SERVICE_INTERESTS.map((s) => [s.value, s.icon]));
  return {
    services: (data.services ?? []).map((s) => ({ value: s.value, label: s.label, icon: iconByValue[s.value] ?? 'Circle' })),
    states: data.states ?? [],
    coverageAreas: data.coverage_areas ?? [],
  };
}

export function getDriverOnboardingOptions(): Promise<OnboardingOptions> {
  return resolveOnboardingOptions(fetchDriverOnboardingOptions);
}

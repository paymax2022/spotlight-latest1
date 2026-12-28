package app

import (
	"context"
	"log"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/go-common/ginutil"

	"spotlight/backend/internal/config"
	"spotlight/backend/internal/escrow"
	"spotlight/backend/internal/finance/commission"
	"spotlight/backend/internal/finance/kyc"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/settlement"
	healthpharmacy "spotlight/backend/internal/health/pharmacy"
	healthproviders "spotlight/backend/internal/health/providers"
	healthrx "spotlight/backend/internal/health/rx"
	"spotlight/backend/internal/integrations"
	"spotlight/backend/internal/middleware"
	"spotlight/backend/internal/platform/r2"
	platformRedis "spotlight/backend/internal/platform/redis"
	"spotlight/backend/internal/services"
	"spotlight/backend/internal/transport"
)

// RegisterHealthPharmacy wires HEALTH-BUILD Phase-1 Pharmacy onto the finance
// member group + a health pharmacy admin group. It is the ONLY wiring point for
// the pharmacy vertical and edits no existing file. All reuse is by import:
//   - escrow.Service      — HL-9 payment HELD→RELEASE→REFUND (idempotent).
//   - healthrx.Service    — HL-3 pharmacist verify + dispense-once (server-side).
//   - transport.Service   — last-mile delivery dispatch (no routing rebuild).
//   - finance/kyc.Service — HL-10 payout KYC gating.
//   - member: /api/finance/health/pharmacy/*  (member-authenticated; user_id mirrored)
//   - admin : /api/health/pharmacy/admin/*    (per-route RBAC health.pharmacy.*)
//
// Gated by FeatureHealthPharmacyEnabled at the orchestrator. Every order FSM
// transition is written to the shared audit sink (nil-safe when absent).
// Returns the pharmacy service so the orchestrator can hand it optional
// collaborators (e.g. the symptom-search ReviewCaseOpener seam — PRD §10);
// nil when the pool is absent.
func RegisterHealthPharmacy(member *gin.RouterGroup, admin *gin.RouterGroup, pool *pgxpool.Pool, rbac services.RBACService, audit services.AuditService, cfg config.Config, supabase *integrations.SupabaseRestClient, redis *platformRedis.Client) *healthpharmacy.Service {
	if pool == nil {
		log.Println("[health.pharmacy] nil pool — skipping pharmacy routes")
		return nil
	}

	// Reuse rails (by import, never copy).
	ledgerSvc := ledger.NewService(ledger.NewRepository(pool), nil)
	escrowSvc := escrow.NewService(pool, ledgerSvc, nil)
	rxSvc := healthrx.NewService(pool, nil)
	// transport.Service needs a real settlement instance for its own escrow
	// (last-mile courier payout) — a nil settlement service isn't a no-op,
	// it's a nil pointer BookParcel dereferences unconditionally, so
	// dispatching a DELIVERY-fulfilment order would panic inside
	// settlement.Service.Escrow and never progress past DISPENSED.
	// Mirrors finance_routes.go's own transport.NewService wiring.
	transportSvc := transport.NewService(pool, settlement.NewService(pool, ledgerSvc))
	kycSvc := kyc.NewService(pool)

	svc := healthpharmacy.NewService(
		pool,
		&escrowAdapter{e: escrowSvc},
		&rxGateAdapter{rx: rxSvc, db: pool},
		&rxVerifierAdapter{rx: rxSvc},
		&dispatchAdapter{t: transportSvc, db: pool},
		&providerGateAdapter{db: pool},
		&payoutGateAdapter{kyc: kycSvc},
		audit, // shared immutable-audit sink from the orchestrator (HL-12) — nil-safe
	)
	svc.SetRxLister(&rxListerAdapter{rx: rxSvc})
	// Live call rail (patient ↔ pharmacist). The room is the ORDER's —
	// call-pharmacy-<order id> — because a consult thread has no counterparty row
	// to key off, while an order names both a patient and the pharmacy that owns
	// the dispensing provider. FEATURE_LIVEKIT_ENABLED off, or unusable creds,
	// leaves the rail nil ⇒ POST /orders/:id/call answers 503 (never a 404).
	svc.WithCalls(callRailFor(cfg))

	// DP-002 dispense-match: was left permanently nil (dead check) — the seam
	// existed but nothing ever called SetRxItems. See rxItemsAdapter above.
	svc.SetRxItems(&rxItemsAdapter{db: pool})
	// Patient Rx uploads reuse the shared R2 presigner — unconfigured ⇒ 503,
	// never a fabricated URL.
	svc.SetUploadPresigner(r2.New(r2.Config{
		AccountEndpoint: cfg.R2AccountEndpoint,
		Bucket:          cfg.R2Bucket,
		AccessKeyID:     cfg.R2AccessKeyID,
		SecretAccessKey: cfg.R2SecretAccessKey,
		Region:          cfg.R2Region,
	}))

	// Central Commission & Profit recording at the pharmacy order settlement point
	// (Complete → escrow release). Best-effort + idempotent + nil-safe: constructed
	// with a nil ledger so the earning row is appended WITHOUT re-posting to the
	// ledger (pharmacy's own escrow split already posts the platform cut). Reuses the
	// shared commissionRecorderAdapter (marketplace_routes.go). Gated on the flag ⇒
	// off leaves the recorder nil ⇒ silent no-op.
	if cfg.FeatureCommissionEnabled {
		svc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
	}

	isAdmin := func(c *gin.Context) bool { return isHealthPharmacyAdmin(c, rbac) }
	h := healthpharmacy.NewHandler(svc, isAdmin)
	// PCN decisions delegate to the shared provider-review service (same FSM and
	// capability grant as /api/health/admin/providers/applications/:id/decision);
	// the pharmacy service audits the decision itself.
	h.SetApplicationDecider(pcnDeciderAdapter{svc: healthproviders.NewService(pool, newCapabilityGranter(rbac), nil)})

	guard := func(permission string) gin.HandlerFunc {
		return middleware.RequirePermission(rbac, permission)
	}

	pg := member.Group("/health/pharmacy")
	registerPharmacyProviderMe(pg, pool)
	// Patient's own pharmacist-consult thread.
	pg.GET("/consult/messages", h.ConsultMessages)
	pg.POST("/consult/messages", h.SendConsultMessage)

	pg.GET("/products", h.ListProducts)                         // NAFDAC-gated, Rx flag (HL-5)
	pg.GET("/products/mine", h.MyProducts)                      // owner shelf incl. off-sale (before :id)
	pg.GET("/products/:id", h.GetProduct)                       // single product + owning pharmacy
	pg.POST("/products", h.UpsertProduct)                       // pharmacy owner, HL-5 write-gate
	pg.GET("/prescriptions", h.ListMyPrescriptions)             // patient's own list
	pg.POST("/prescriptions/:id/verify", h.VerifyPrescription)  // pharmacist, HL-3
	pg.POST("/prescriptions/upload/presign", h.PresignRxUpload) // patient, presigned R2 PUT
	pg.POST("/prescriptions/upload", h.RecordRxUpload)          // patient, records the uploaded object
	pg.GET("/pharmacies", h.DiscoverPharmacies)                 // browse ALL pharmacies — proximity/rating (HL-2)
	pg.GET("/pharmacies/:id", h.GetPharmacy)                    // pharmacy detail
	pg.GET("/pharmacies/:id/reviews", h.ListPharmacyReviews)    // public rating feed
	pg.POST("/pharmacies/:id/profile", h.UpsertPharmacyProfile) // verified owner storefront settings (HL-2)
	pg.POST("/orders", h.CreateOrder)                           // patient, payment HELD (HL-9)
	// The pharmacist's inbox — orders for the pharmacies the caller OWNS. Declared
	// BEFORE /orders/:id so Gin routes the literal path rather than binding "orders"
	// as an :id.
	pg.GET("/orders", h.ListMine) // owner-scoped fulfilment queue
	// The patient's own order history — a distinct path from /orders (the owner
	// inbox above) so the two never collide. Also declared before /orders/:id.
	pg.GET("/orders/mine", h.ListMyOrders) // patient-scoped order history
	pg.GET("/earnings", h.Earnings)        // owner-scoped money view
	// Pharmacist work surfaces — scope resolved from health_providers.owner_user_id.
	pg.GET("/provider/stock-alerts", h.StockAlerts)
	pg.GET("/provider/rx-queue", h.RxQueue)
	pg.GET("/provider/controlled-log", h.ControlledLog)
	pg.GET("/orders/:id", h.Get)              // object-level authZ
	pg.POST("/orders/:id/confirm", h.Confirm) // HL-3 verified e-Rx gate
	pg.POST("/orders/:id/dispense", h.Dispense)
	pg.POST("/orders/:id/dispatch", h.Dispatch) // transport last-mile rail
	// Per-user cap on the completion endpoint (security R3): the 6-digit
	// fulfilment code is additionally guarded server-side by the per-order
	// attempt counter + pickup_locked (service.go verifyFulfilmentCode) —
	// this limiter throttles the guess rate itself across order churn.
	pg.POST("/orders/:id/complete",
		middleware.PerUserRateLimit(redis, "health-pharmacy-complete", 30),
		h.Complete) // release payment (HL-9)
	pg.POST("/orders/:id/cancel", h.Cancel)        // pre-dispense → refund (HL-9)
	pg.POST("/orders/:id/reviews", h.SubmitReview) // patient, order must be completed
	pg.POST("/orders/:id/reorder", h.Reorder)      // patient, re-prices a past order (creates nothing)
	// Voice/video between the patient and the dispensing pharmacist. Mounted
	// unconditionally: the rail itself decides, so a LiveKit-less deployment
	// answers 503 rather than 404.
	pg.POST("/orders/:id/call", h.Call)
	pg.GET("/medications", h.Medications) // patient's verified/dispensed Rx items
	pg.GET("/refills", h.Refills)         // patient's dispensed items + schedule
	pg.POST("/refills/:id/schedule", h.ScheduleRefill)

	ag := admin.Group("")
	// PHARMACY-001: `admin` (adminGroupTop5, top5_admin_group.go) applies ONLY
	// requireUserID() — it checks ginutil.UserID(c), which nothing had
	// ever set on this group, so EVERY admin.* route here (including the
	// pre-existing AdminListOrders/AdminDispenseAudit/AdminRecallProduct, not
	// only the routes this pass adds) 401'd "authentication required" for
	// every caller regardless of token validity — RequirePermission's
	// GetAuthenticatedUser(c) read the same never-set context key one guard
	// later. This is the identical shape to the staysAdmin/staysExtranet bug
	// already fixed at 13c3e691 (see finance_routes.go's comment there) and to
	// the pattern several sibling admin groups avoid by calling
	// RequireAuthContext themselves (health_doctor_mdcn_routes.go,
	// learn_routes.go, spotlightwealth_routes.go, telemedicine's teleAdmin).
	// Without this, none of PHARMACY-001's new routes — or the ones that
	// already existed — were ever actually reachable with a real token.
	ag.Use(middleware.RequireAuthContext(supabase, rbac))
	// Admin console write actions (PCN decision, catalog governance, recalls).
	ag.POST("/pcn/applications/:id/decision", guard("health.admin.providers"), h.AdminDecidePcn)
	ag.POST("/catalog/:id/govern", guard("health.pharmacy.recall"), h.AdminGovernCatalog)
	ag.GET("/recalls", guard("health.pharmacy.recall"), h.AdminListRecalls)
	ag.POST("/recalls", guard("health.pharmacy.recall"), h.AdminCreateRecall)
	// PHARMACY-001: dashboard + order-detail are extensions of the SAME
	// admin-oversight surface /orders already sits behind — reusing
	// health.pharmacy.orders rather than minting a new permission slug (unlike
	// Telemedicine's TELEMEDICINE-004, which needed brand-new slugs because no
	// admin permission existed at all for that module).
	ag.GET("/dashboard", guard("health.pharmacy.orders"), h.AdminDashboard)
	ag.GET("/orders", guard("health.pharmacy.orders"), h.AdminListOrders)
	ag.GET("/orders/:id", guard("health.pharmacy.orders"), h.AdminGetOrder)
	ag.GET("/dispense-audit", guard("health.pharmacy.audit"), h.AdminDispenseAudit)
	ag.POST("/products/:id/recall", guard("health.pharmacy.recall"), h.AdminRecallProduct)
	// Admin console read surfaces (healthPharmacyAdminService.ts). PCN review
	// reuses the shared provider-review permission; the rest reuse the module's
	// existing slugs rather than minting new ones.
	ag.GET("/pcn/applications", guard("health.admin.providers"), h.AdminPcnApplications)
	ag.GET("/catalog", guard("health.pharmacy.audit"), h.AdminCatalog)
	ag.GET("/rx-audit", guard("health.pharmacy.audit"), h.AdminRxAudit)
	ag.GET("/controlled-log", guard("health.pharmacy.audit"), h.AdminControlledLog)
	ag.GET("/payouts", guard("health.pharmacy.orders"), h.AdminPayouts)
	ag.GET("/reporting", guard("health.pharmacy.orders"), h.AdminReporting)

	log.Println("[health.pharmacy] pharmacy routes registered — catalog/orders/rx-verify/dispense/dispatch/complete + admin")
	return svc
}

// isHealthPharmacyAdmin reports whether the caller holds the pharmacy admin audit
// permission (drives admin-basis order reads).
func isHealthPharmacyAdmin(c *gin.Context, rbac services.RBACService) bool {
	if rbac == nil {
		return false
	}
	uid := ginutil.UserID(c)
	if uid == "" {
		return false
	}
	ok, err := rbac.CheckPermission(uid, "health.pharmacy.audit", "global", "")
	return err == nil && ok
}

// pcnDeciderAdapter bridges pharmacy's ApplicationDecider seam onto the shared
// provider-review service (pharmacy never imports its types directly).
type pcnDeciderAdapter struct{ svc *healthproviders.Service }

func (a pcnDeciderAdapter) Decide(ctx context.Context, adminID, applicationID, action, note string) (string, error) {
	app, err := a.svc.Decision(ctx, adminID, applicationID, action, note)
	if err != nil {
		return "", err
	}
	return string(app.State), nil
}

type escrowAdapter struct{ e *escrow.Service }

type holdRef struct{ id string }

func (h holdRef) HoldID() string { return h.id }

func (a *escrowAdapter) Hold(ctx context.Context, payerID, reference, moduleType, idemKey string, amountKobo int64) (healthpharmacy.HoldRef, error) {
	hold, err := a.e.Hold(ctx, payerID, reference, moduleType, idemKey, amountKobo)
	if err != nil {
		return nil, err
	}
	return holdRef{id: hold.ID}, nil
}
func (a *escrowAdapter) Release(ctx context.Context, escrowID, payeeID string) error {
	return a.e.Release(ctx, escrowID, payeeID)
}
func (a *escrowAdapter) Refund(ctx context.Context, escrowID string) error {
	return a.e.Refund(ctx, escrowID)
}
func (a *escrowAdapter) RefundIf(ctx context.Context, escrowID string, guard func(context.Context, pgx.Tx) error) error {
	return a.e.RefundIf(ctx, escrowID, guard)
}

// rxGateAdapter bridges healthrx for the fulfilment path (HL-3 dispense-once).
type rxGateAdapter struct {
	rx *healthrx.Service
	db *pgxpool.Pool
}

func (a *rxGateAdapter) EnsureVerified(ctx context.Context, requesterID, rxID, patientID, pharmacyProviderID string) error {
	// HL-3: the e-Rx must be VERIFIED and bound to this patient + pharmacy. We read
	// state directly (parameterised) — the authoritative VERIFIED transition is
	// owned by healthrx; this is a fulfilment-time gate before CONFIRM.
	var state, rxPatient string
	var rxPharmacy *string
	const q = `SELECT state, patient_id, pharmacy_provider_id FROM health_prescriptions WHERE id=$1`
	if err := a.db.QueryRow(ctx, q, rxID).Scan(&state, &rxPatient, &rxPharmacy); err != nil {
		return err
	}
	if rxPatient != patientID {
		return errRxMismatch
	}
	if rxPharmacy != nil && *rxPharmacy != "" && *rxPharmacy != pharmacyProviderID {
		return errRxMismatch
	}
	if state != "VERIFIED" {
		return errRxNotVerified
	}
	return nil
}
func (a *rxGateAdapter) Dispense(ctx context.Context, pharmacistID, rxID string) error {
	_, err := a.rx.Dispense(ctx, pharmacistID, rxID)
	return err
}
func (a *rxGateAdapter) Fulfill(ctx context.Context, actorID, rxID string) error {
	_, err := a.rx.Fulfill(ctx, actorID, rxID)
	return err
}

// rxVerifierAdapter bridges the pharmacist verify decision to healthrx.
type rxVerifierAdapter struct{ rx *healthrx.Service }

func (a *rxVerifierAdapter) Verify(ctx context.Context, pharmacistID, rxID string, approve bool, reason string) error {
	_, err := a.rx.Verify(ctx, pharmacistID, rxID, approve, reason)
	return err
}
func (a *rxVerifierAdapter) BeginVerify(ctx context.Context, pharmacistID, rxID string) error {
	_, err := a.rx.BeginVerify(ctx, pharmacistID, rxID)
	return err
}

// rxListerAdapter bridges the pharmacy "My Prescriptions" read to healthrx,
// mapping its concrete Prescription rows onto pharmacy's own narrow
// PrescriptionSummary read model (pharmacy never imports healthrx's types
// directly — same seam discipline as rxGateAdapter/rxVerifierAdapter above).
type rxListerAdapter struct{ rx *healthrx.Service }

func (a *rxListerAdapter) ListForPatient(ctx context.Context, patientID string) ([]healthpharmacy.PrescriptionSummary, error) {
	rows, err := a.rx.ListForPatient(ctx, patientID)
	if err != nil {
		return nil, err
	}
	out := make([]healthpharmacy.PrescriptionSummary, len(rows))
	for i, r := range rows {
		out[i] = healthpharmacy.PrescriptionSummary{
			ID:                 r.ID,
			State:              string(r.State),
			PrescriberID:       r.PrescriberID,
			PharmacyProviderID: r.PharmacyProviderID,
			RejectReason:       r.RejectReason,
			ItemCount:          len(r.Items),
			CreatedAt:          r.CreatedAt,
		}
	}
	return out, nil
}

// rxItemsAdapter backs the DP-002 dispense-match safety gate (Service.SetRxItems)
// — direct parameterised SQL against health_prescription_items, same pattern as
// rxGateAdapter above, rather than going through healthrx.Service.Get (whose
// requester-authZ is shaped for a patient/prescriber/pharmacist READING their own
// Rx, not for this internal, already-authorized dispense-time check).
type rxItemsAdapter struct{ db *pgxpool.Pool }

func (a *rxItemsAdapter) PrescribedItems(ctx context.Context, rxID string) ([]healthpharmacy.PrescribedItem, error) {
	const q = `SELECT nafdac_ref, quantity, drug_name FROM health_prescription_items WHERE prescription_id=$1`
	rows, err := a.db.Query(ctx, q, rxID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []healthpharmacy.PrescribedItem
	for rows.Next() {
		var it healthpharmacy.PrescribedItem
		if err := rows.Scan(&it.NAFDACRef, &it.Quantity, &it.DrugName); err != nil {
			return nil, err
		}
		out = append(out, it)
	}
	return out, rows.Err()
}

// dispatchAdapter creates a medication delivery as a parcel job on the transport
// last-mile rail (REUSE — no routing rebuild). The pharmacy supplies the route;
// here the minimal job is booked under the patient as sender. The returned
// reference is the parcel id tracked by the transport module.
// Real coordinates + contact are sourced from the order/pharmacy/patient records
// (never the 0,0 placeholder): the pickup (pharmacy) geo comes from the provider's
// application, and the dropoff (patient) name/phone from the patient profile. If a
// required coordinate is genuinely unavailable, the dispatch FAILS with a clear
// error rather than booking a garbage 0,0 route.
type dispatchAdapter struct {
	t  *transport.Service
	db *pgxpool.Pool
}

func (a *dispatchAdapter) CreateDelivery(ctx context.Context, senderID, reference, idemKey string) (string, error) {
	// reference is "pharmacy:<orderID>" (set by the pharmacy service Dispatch flow).
	orderID := strings.TrimPrefix(reference, "pharmacy:")
	if orderID == reference || orderID == "" {
		return "", ginError("pharmacy: dispatch reference malformed — cannot resolve order")
	}

	// Pickup = the owning pharmacy's registered location. geo lives on the provider's
	// APPROVED application (health_provider_applications.geo_lat/geo_lng); the address
	// on the storefront profile. Join via the order → provider.
	var pickupLat, pickupLng *float64
	var pickupAddr string
	const qPickup = `
		SELECT app.geo_lat, app.geo_lng, COALESCE(prof.address, '')
		FROM pharmacy_orders o
		JOIN health_providers hp ON hp.id = o.pharmacy_provider_id
		LEFT JOIN health_provider_applications app
		       ON app.provider_id = hp.id AND app.state = 'APPROVED'
		LEFT JOIN pharmacy_provider_profiles prof ON prof.pharmacy_provider_id = hp.id
		WHERE o.id = $1`
	if err := a.db.QueryRow(ctx, qPickup, orderID).Scan(&pickupLat, &pickupLng, &pickupAddr); err != nil {
		return "", ginError("pharmacy: dispatch — cannot load pharmacy pickup location")
	}
	if pickupLat == nil || pickupLng == nil {
		return "", ginError("pharmacy: dispatch — pharmacy has no registered pickup coordinates")
	}
	if pickupAddr == "" {
		pickupAddr = "pharmacy"
	}

	// Dropoff = the patient. Name/phone come from the patient profile so the courier
	// can contact the recipient; the patient's delivery coordinates, however, are NOT
	// stored on the order in the current schema. Routing to 0,0 would misprice and
	// misroute the courier, so a delivery without resolvable dropoff coordinates MUST
	// fail-closed with a clear, actionable error (rather than send a placeholder).
	var receiverName, receiverPhone string
	const qPatient = `SELECT COALESCE(full_name, ''), COALESCE(phone, '') FROM user_profiles WHERE id = $1`
	if err := a.db.QueryRow(ctx, qPatient, senderID).Scan(&receiverName, &receiverPhone); err != nil {
		return "", ginError("pharmacy: dispatch — cannot load patient contact")
	}
	if receiverName == "" {
		receiverName = "Patient"
	}
	if receiverPhone == "" {
		return "", ginError("pharmacy: dispatch — patient has no contact phone on file")
	}

	// Dropoff coordinates for pharmacy orders are not captured yet. Fail-closed.
	dropLat, dropLng, dropAddr, ok := patientDropoff(ctx, a.db, orderID)
	if !ok {
		return "", ginError("pharmacy: dispatch — no patient delivery address/coordinates on file for this order")
	}

	req := transport.ParcelBookRequest{
		Pickup:         transport.Place{Lat: *pickupLat, Lng: *pickupLng, Address: pickupAddr},
		Dropoff:        transport.Place{Lat: dropLat, Lng: dropLng, Address: dropAddr},
		ReceiverName:   receiverName,
		ReceiverPhone:  receiverPhone,
		Category:       "small",
		Size:           "small",
		Speed:          "standard",
		ProhibitedAck:  true,
		IdempotencyKey: idemKey,
	}
	out, err := a.t.BookParcel(ctx, senderID, req, idemKey)
	if err != nil {
		return "", err
	}
	if id, ok := out["id"].(string); ok {
		return id, nil
	}
	return reference, nil
}

// patientDropoff resolves the patient's delivery coordinates + address for an
// order, captured at CreateOrder time (delivery_address/delivery_lat/delivery_lng
// on pharmacy_orders — CreateOrder requires all three for a DELIVERY order, so a
// missing coordinate here means the order predates that requirement). Returns
// ok=false rather than a 0,0 placeholder so the caller still fails the dispatch
// closed for any such stale row.
func patientDropoff(ctx context.Context, db *pgxpool.Pool, orderID string) (lat, lng float64, address string, ok bool) {
	var dLat, dLng *float64
	var dAddr *string
	const q = `SELECT delivery_lat, delivery_lng, delivery_address FROM pharmacy_orders WHERE id=$1`
	if err := db.QueryRow(ctx, q, orderID).Scan(&dLat, &dLng, &dAddr); err != nil {
		return 0, 0, "", false
	}
	if dLat == nil || dLng == nil {
		return 0, 0, "", false
	}
	addr := ""
	if dAddr != nil {
		addr = *dAddr
	}
	return *dLat, *dLng, addr, true
}

// providerGateAdapter enforces HL-2 against health_providers (parameterised).
type providerGateAdapter struct{ db *pgxpool.Pool }

func (a *providerGateAdapter) VerifiedPharmacyOwner(ctx context.Context, userID, providerID string) (bool, error) {
	var ok bool
	const q = `SELECT EXISTS (
		SELECT 1 FROM health_providers
		WHERE id=$1 AND owner_user_id=$2 AND domain='PHARMACY' AND status='APPROVED')`
	if err := a.db.QueryRow(ctx, q, providerID, userID).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}
func (a *providerGateAdapter) IsApprovedPharmacy(ctx context.Context, providerID string) (bool, error) {
	var ok bool
	const q = `SELECT EXISTS (
		SELECT 1 FROM health_providers
		WHERE id=$1 AND domain='PHARMACY' AND status='APPROVED')`
	if err := a.db.QueryRow(ctx, q, providerID).Scan(&ok); err != nil {
		return false, err
	}
	return ok, nil
}

// payoutGateAdapter enforces HL-10: the pharmacy owner must hold a KYC tier >= 1
// before a settlement is released.
type payoutGateAdapter struct{ kyc *kyc.Service }

func (a *payoutGateAdapter) PayoutEligible(ctx context.Context, ownerUserID string) (bool, error) {
	p, err := a.kyc.GetProfile(ctx, ownerUserID)
	if err != nil {
		return false, nil // fail-closed: no verifiable profile → not eligible
	}
	return int(p.Tier) >= 1, nil
}

var (
	errRxMismatch    = ginError("pharmacy: prescription does not match this patient/pharmacy")
	errRxNotVerified = ginError("pharmacy: prescription is not VERIFIED (HL-3)")
)

type ginError string

func (e ginError) Error() string { return string(e) }

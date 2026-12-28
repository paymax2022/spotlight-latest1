package transport

// The HTTP surface of ride pooling (WP-C2): the rider's mobility-pooling routes and the
// driver's pooling routes. This file owns nothing about HOW pooling works — every
// decision lives in the service (pooling_service.go, pool_eligibility.go,
// pool_commission_hold.go, pool_settlement.go, pool_driver_service.go). It owns three
// things and nothing else:
//
//  1. the WIRE SHAPE. Requests are snake_case (what the mobile client sends through the
//     /api/v1/mobility proxy), responses are camelCase through the service's own view
//     structs, and each response uses the envelope key contracts/transport.openapi.yaml
//     declares — `{pooling}`, `{pool, quote}`, `{pools}`, bare PoolQuote, `{invite}`,
//     `{requests}`, `{verified, participant}`. Where the contract says "bare", this file
//     does not wrap it. The two answers that hand a commuter their own handover code add
//     one sibling key beside the envelope, `handoverPin`, and mark the response
//     `Cache-Control: no-store`: a credential never travels inside an object that other
//     members are shown too.
//  2. the TRUST BOUNDARY. The caller identity comes from ginutil.UserID, which the
//     finance group's auth middleware set. Nothing here takes a rider id, a fare, a seat
//     count, a commission or an eligibility answer from a body: `seats_offered` is a
//     CEILING the driver may lower (D-17), never a price, and eligibility is whatever the
//     server computed. Idempotency keys come from the header, never the body.
//  3. the ERROR SHAPE. See respondPoolErr: the contract's PoolingError is
//     {error, code, currentVersion?} and the refusal's REASON string is what a driver or
//     an operator reads, so it must survive the trip from the service to the client.
//
// The feature flag is enforced by the service (poolFeatureEnabled) rather than by hiding
// the route, so a disabled feature answers 403 POOL_NOT_AUTHORIZED with a reason instead
// of a 404 that looks like a broken link. Registration is still flag-gated in
// internal/app/ride_pooling_routes.go, which is what the sibling feature rails do.

import (
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/transport/pooling"
)

// respondPoolErr is the single error exit for every pooling route.
//
// A *pooling.Error becomes the contract's own body: the declared POOL_* code, the status
// the contract pairs with it, the reason as `error`, and `currentVersion` when the service
// captured one (so a stale-version refusal tells the client what to refetch instead of
// inviting a blind retry of the same body). A *CodedError — the eligibility gate's 402,
// the tier gate's 403, the PIN rail's 422/423/429 — keeps its own status and code,
// because those rails already speak the transport-wide shape and rewriting them here
// would break the driver screens that read them today. Anything else is a 500 whose
// message is the generic httperr one, never the internal error text.
func respondPoolErr(c *gin.Context, err error) {
	if err == nil {
		return
	}
	var pe *pooling.Error
	if errors.As(err, &pe) {
		body := pe.Body()
		c.JSON(pe.Status, body)
		return
	}
	respondErr(c, err)
}

// poolBindingErr is the 400 for a body that does not parse. Same helper the sibling
// mobility handlers use, so a malformed request looks identical whatever feature it hit.
func poolBindingErr(c *gin.Context, err error) {
	c.JSON(http.StatusBadRequest, gin.H{keyError: httperr.Msg(c, http.StatusBadRequest, err)})
}

// keyHandoverPin is the only envelope key in this package that carries a live credential,
// and it is deliberately a SIBLING of the pool object rather than a field inside it. Every
// pooling read is projected by structs that expose no such field
// (TestPoolingReadViewsExposeNoHandoverCredential), so a handover code cannot reach a client
// except by name, here, to the one caller who owns the seat — and the two routes that write
// it answer `Cache-Control: no-store` so a shared proxy cannot keep it.
const keyHandoverPin = "handoverPin"

// ─── rider: the trip-scoped reads ────────────────────────────────────────────

// RidePooling is GET /mobility/rides/:id/pooling → { pooling: Pool | null, handoverPin? }.
//
// "null" is the honest answer for a ride that was never offered for sharing, and the
// mobile client branches on it, so this must not become an empty object or a 404.
//
// `handoverPin` is a sibling of `pooling`, never a field inside it, and it is present only
// when the caller holds an ACTIVE seat on this pool (see GetPoolingForTrip). It is what lets
// a joiner who left the join screen and came back still read the code they must tell the
// driver — the same courtesy solo grants its rider via includePin.
func (h *Handler) RidePooling(c *gin.Context) {
	pool, handover, err := h.svc.GetPoolingForTrip(c.Request.Context(), c.Param("id"), ginutil.UserID(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	body := gin.H{"pooling": pool}
	if handover != "" {
		body[keyHandoverPin] = handover
	}
	c.JSON(http.StatusOK, body)
}

// poolConsentBody is contracts' consent request. `consented:false` is a real answer the
// service acts on (it withdraws the offer), so it cannot be modelled as a missing field.
type poolConsentBody struct {
	Consented       bool   `json:"consented"`
	QuoteChecksum   string `json:"quote_checksum"`
	ExpectedVersion *int64 `json:"expected_version"`
}

// RidePoolingConsent is POST /mobility/rides/:id/pooling/consent → { pool, quote }.
func (h *Handler) RidePoolingConsent(c *gin.Context) {
	var body poolConsentBody
	if err := c.ShouldBindJSON(&body); err != nil {
		poolBindingErr(c, err)
		return
	}
	pool, quote, err := h.svc.PoolConsent(c.Request.Context(), c.Param("id"), ginutil.UserID(c), PoolConsentRequest{
		Consented:       body.Consented,
		QuoteChecksum:   strings.TrimSpace(body.QuoteChecksum),
		ExpectedVersion: body.ExpectedVersion,
		IdempotencyKey:  ginutil.IdempotencyKey(c),
	})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "quote": quote})
}

// RidePoolingShare is POST /mobility/rides/:id/pooling/share → { text, areas, headcount,
// etaDeltaS }. The service builds the whole privacy-safe projection (brief §79: areas are
// approximate, no identity, no PIN), so this handler forwards the map verbatim rather than
// re-listing its keys and silently dropping a field the service adds later.
func (h *Handler) RidePoolingShare(c *gin.Context) {
	out, err := h.svc.PoolShareText(c.Request.Context(), c.Param("id"), ginutil.UserID(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, out)
}

// ─── rider: discovery and joining ────────────────────────────────────────────

// NearbyPools is GET /mobility/pools/nearby → { pools: [...] }.
//
// lat/lng are required by the contract; radiusM (default 5000) and limit (default 20,
// max 50) are clamped by the service. A non-numeric coordinate is a client bug, answered
// 400 rather than silently read as 0,0 — which in the Gulf of Guinea would happily return
// whatever is nearest the empty ocean.
func (h *Handler) NearbyPools(c *gin.Context) {
	lat, okLat := poolFloat(c.Query("lat"))
	lng, okLng := poolFloat(c.Query("lng"))
	if !okLat || !okLng {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "lat and lng are required numbers"})
		return
	}
	radiusM, _ := poolIntParam(c.Query("radiusM"))
	limit, _ := poolIntParam(c.Query("limit"))
	pools, err := h.svc.ListNearbyPools(c.Request.Context(), ginutil.UserID(c), lat, lng, radiusM, limit)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pools": pools})
}

// MyPoolSeats is GET /mobility/pools/mine → { seats: [{ pool, seat }] }.
//
// The rider's own seat list, and the only pooling read that answers before the caller knows
// a pool id — which is why the commuter app can offer "Your seat" after a restart or on a
// second device. It carries no quote, no roster and therefore no handover code: the code is
// read per ride from RidePooling, which scopes it to the seat's owner.
func (h *Handler) MyPoolSeats(c *gin.Context) {
	limit, _ := poolIntParam(c.Query("limit"))
	seats, err := h.svc.MyPoolSeats(c.Request.Context(), ginutil.UserID(c), limit)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"seats": seats})
}

// PoolPreviewHandler is GET /mobility/pools/:id/preview → a bare PoolQuote.
//
// Four coordinates, all required: the projection needs the caller's own pair of stops,
// and a quote computed from anything else would be a number the rider never asked for.
func (h *Handler) PoolPreviewHandler(c *gin.Context) {
	pu, pd, ok := poolStops(c, "pickup", "dropoff")
	if !ok {
		return
	}
	quote, err := h.svc.PoolPreview(c.Request.Context(), c.Param("id"), ginutil.UserID(c), pu, pd)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, quote)
}

type poolJoinBody struct {
	Pickup          LatLng `json:"pickup"`
	Dest            LatLng `json:"dest"`
	ExpectedVersion *int64 `json:"expected_version"`
	InviteToken     string `json:"invite_token"`
}

// PoolJoin is POST /mobility/pools/:id/join → { participant, pool, quote, handoverPin? }.
//
// 402 (the commission cannot be funded), 409 (full / stale / expired), 410 (the invite is
// gone) and 422 (route infeasible, unsupported payment method) all come from the service
// and are preserved by respondPoolErr — the money rail itself runs inside the same
// transaction WP-B built, so a refusal here never leaves a hold behind.
//
// `handoverPin` is the new seat's own code, minted by the INSERT and read back off the
// committed row. It sits beside `participant` rather than inside it so the roster the driver
// and the other commuters read stays PIN-free, and it rides on a replay too, so a client
// that lost the first answer can send the same idempotency key again and get the same code
// rather than a second credential.
func (h *Handler) PoolJoin(c *gin.Context) {
	var body poolJoinBody
	if err := c.ShouldBindJSON(&body); err != nil {
		poolBindingErr(c, err)
		return
	}
	if body.Pickup.Lat == 0 && body.Pickup.Lng == 0 {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "pickup is required"})
		return
	}
	if body.Dest.Lat == 0 && body.Dest.Lng == 0 {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "dest is required"})
		return
	}
	participant, pool, quote, handover, err := h.svc.JoinPool(c.Request.Context(), c.Param("id"), ginutil.UserID(c), PoolJoinRequest{
		Pickup:          body.Pickup,
		Dest:            body.Dest,
		ExpectedVersion: body.ExpectedVersion,
		InviteToken:     strings.TrimSpace(body.InviteToken),
		IdempotencyKey:  ginutil.IdempotencyKey(c),
	})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	out := gin.H{"participant": participant, "pool": pool, "quote": quote}
	if handover != "" {
		out[keyHandoverPin] = handover
	}
	c.JSON(http.StatusOK, out)
}

// ─── rider: invites ──────────────────────────────────────────────────────────

type poolInviteBody struct {
	Note       string `json:"note"`
	TTLSeconds int    `json:"ttl_seconds"`
}

// PoolCreateInvite is POST /mobility/pools/:id/invites → a bare PoolInvite.
//
// 201, because the row did not exist before this call, and because the cleartext link in
// the body is the only time it will ever be readable — a 200 alongside the pool's other
// reads would make it look re-fetchable. It is not: only the SHA-256 is stored.
func (h *Handler) PoolCreateInvite(c *gin.Context) {
	var body poolInviteBody
	// An empty body is allowed (the contract's properties are all optional), a malformed
	// one is not — so a parse failure is ignored here, exactly as CancelRide does.
	_ = c.ShouldBindJSON(&body)
	inv, err := h.svc.CreatePoolInvite(c.Request.Context(), c.Param("id"), ginutil.UserID(c),
		strings.TrimSpace(body.Note), body.TTLSeconds)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusCreated, inv)
}

// PoolRevokeInvite is DELETE /mobility/pools/:id/invites/:inviteId → { invite }.
func (h *Handler) PoolRevokeInvite(c *gin.Context) {
	inv, err := h.svc.RevokePoolInvite(c.Request.Context(), c.Param("id"), c.Param("inviteId"), ginutil.UserID(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"invite": inv})
}

// PoolResolveInvite is GET /mobility/pool-invites/:token → { pool, invite }.
//
// The token is a bearer secret in a path segment: it is never logged here, and a
// consumed/expired/revoked token answers 410 POOL_INVITE_INVALID rather than 404, so a
// rider who taps an old link learns "this invitation is gone" instead of "wrong URL".
func (h *Handler) PoolResolveInvite(c *gin.Context) {
	// The token travels in a URL a rider pastes into WhatsApp, so the response must never be
	// kept by an intermediary: it names a real trip's coarse route, its seats and its price.
	// Set before any write so it covers the 410/409 answers too, which are the ones a shared
	// link is most likely to be cached against.
	c.Header("Cache-Control", "no-store")
	pool, inv, err := h.svc.ResolvePoolInvite(c.Request.Context(), strings.TrimSpace(c.Param("token")), ginutil.UserID(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "invite": inv})
}

// ─── rider: the organiser's decisions ────────────────────────────────────────

// PoolRequests is GET /mobility/pools/:id/requests → { requests: [...] }.
//
// isAdmin=false: this is the organiser's own screen, so another commuter's account id is
// stripped by the view layer (brief §79). The admin plane's reads go through
// AdminService, which is the one place identified=true is honest.
func (h *Handler) PoolRequests(c *gin.Context) {
	reqs, err := h.svc.ListPoolRequests(c.Request.Context(), c.Param("id"), ginutil.UserID(c), false)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"requests": reqs})
}

type poolDecideBody struct {
	Decision        string `json:"decision"`
	ExpectedVersion *int64 `json:"expected_version"`
	Reason          string `json:"reason"`
}

// PoolDecide is POST /mobility/pools/:id/requests/:participantId/decide →
// { participant, pool, quote, eligibility }.
//
// The eligibility object is part of the answer, not decoration: approving a seat can grow
// the commission the driver has to fund, and the rider must see the consequence of the
// approval she just made (and whether it was refused with 402 for exactly that reason).
func (h *Handler) PoolDecide(c *gin.Context) {
	var body poolDecideBody
	if err := c.ShouldBindJSON(&body); err != nil {
		poolBindingErr(c, err)
		return
	}
	decision := strings.ToLower(strings.TrimSpace(body.Decision))
	if decision != "approved" && decision != "declined" {
		c.JSON(http.StatusBadRequest, gin.H{keyError: `decision must be "approved" or "declined"`})
		return
	}
	participant, pool, quote, el, err := h.svc.DecidePoolRequest(c.Request.Context(),
		c.Param("id"), c.Param("participantId"), ginutil.UserID(c), PoolDecideRequest{
			Decision:        decision,
			ExpectedVersion: body.ExpectedVersion,
			Reason:          strings.TrimSpace(body.Reason),
			IdempotencyKey:  ginutil.IdempotencyKey(c),
		})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"participant": participant, "pool": pool, "quote": quote, "eligibility": el})
}

// poolWithdrawBody carries the two fields the contract declares. expected_version is bound
// for the client's benefit; the service's signature takes no version because its own CAS
// inside the pool's advisory lock is the guard, so a stale caller is still refused with
// POOL_STALE_VERSION — just by the row comparison rather than by a number in the body.
type poolWithdrawBody struct {
	ExpectedVersion *int64 `json:"expected_version"`
	Reason          string `json:"reason"`
}

// PoolWithdraw is POST /mobility/pools/:id/withdraw → { pool, quote, releasedKobo }.
func (h *Handler) PoolWithdraw(c *gin.Context) {
	userID := ginutil.UserID(c)
	var body poolWithdrawBody
	_ = c.ShouldBindJSON(&body)
	pool, quote, released, err := h.svc.WithdrawFromPool(c.Request.Context(), c.Param("id"), userID, ginutil.IdempotencyKey(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	// The withdraw reason is a support field the service does not persist; logging it
	// against the pool keeps the operator's question ("why did she leave?") answerable
	// without inventing a column WP-C's file set does not own.
	if r := strings.TrimSpace(body.Reason); r != "" {
		log.Printf("[transport] pooling: pool=%s rider=%s withdrew reason=%q released_kobo=%d", c.Param("id"), userID, r, released)
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "quote": quote, "releasedKobo": released})
}

type poolCloseBody struct {
	ExpectedVersion *int64 `json:"expected_version"`
	CloseReason     string `json:"close_reason"`
}

// PoolClose is POST /mobility/pools/:id/close → { pool, quote }.
//
// The service validates close_reason against the contract's enum (OWNER_CLOSED /
// LAST_SEAT); EXPIRED and ALL_DECLINED are the worker's and the driver's, never a
// caller's, so an empty value is left empty rather than defaulted here.
func (h *Handler) PoolClose(c *gin.Context) {
	var body poolCloseBody
	_ = c.ShouldBindJSON(&body)
	pool, quote, err := h.svc.ClosePool(c.Request.Context(), c.Param("id"), ginutil.UserID(c), PoolCloseRequest{
		ExpectedVersion: body.ExpectedVersion,
		CloseReason:     strings.ToUpper(strings.TrimSpace(body.CloseReason)),
	})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "quote": quote})
}

// ─── driver: the pooling rail ────────────────────────────────────────────────

// DriverVerifyParticipantPin is POST /driver/trips/:id/pooling/participants/:participantId/verify-pin
// → { verified: true, participant }.
//
// It exists because a pooled ride has ONE driver and N handovers (D-8): the trip-level
// PIN verifies a solo ride's single rider and cannot say which commuter got in. The
// throttling is the same checkPin state machine, so 422 attempts_before_cooldown, 429
// retry_after_s and 423 PIN_LOCKED behave exactly as the solo screen already does.
func (h *Handler) DriverVerifyParticipantPin(c *gin.Context) {
	var req VerifyPinRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		poolBindingErr(c, err)
		return
	}
	m, err := h.svc.VerifyParticipantPin(c.Request.Context(), c.Param("id"), c.Param("participantId"), ginutil.UserID(c), req.Pin)
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"verified": true, "participant": m})
}

type poolAcceptSharingBody struct {
	ExpectedVersion *int64 `json:"expected_version"`
	SeatsOffered    int    `json:"seats_offered"`
	MaxDetourM      *int64 `json:"max_detour_m"`
	MaxDetourS      *int64 `json:"max_detour_s"`
}

// DriverAcceptSharing is POST /driver/trips/:id/accept-sharing →
// { pool, eligibility, driverVisible: true }.
//
// seats_offered is bounded 1..60 by the contract and the service clamps it to the
// vehicle's snapshotted capacity (D-17) — the driver may offer FEWER seats than the car
// holds, never more, and never fewer than riders already approved. The response carries
// the eligibility the reservation was actually made against, so the driver's screen shows
// the number that moved rather than a number it recomputed.
func (h *Handler) DriverAcceptSharing(c *gin.Context) {
	var body poolAcceptSharingBody
	_ = c.ShouldBindJSON(&body)
	if body.SeatsOffered < 0 || body.SeatsOffered > 60 {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "seats_offered must be between 1 and 60"})
		return
	}
	pool, el, err := h.svc.DriverAcceptSharing(c.Request.Context(), c.Param("id"), ginutil.UserID(c), DriverAcceptSharingRequest{
		ExpectedVersion: body.ExpectedVersion,
		SeatsOffered:    body.SeatsOffered,
		MaxDetourM:      body.MaxDetourM,
		MaxDetourS:      body.MaxDetourS,
		IdempotencyKey:  ginutil.IdempotencyKey(c),
	})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "eligibility": el, "driverVisible": true})
}

type poolDeclineSharingBody struct {
	Reason string `json:"reason"`
}

// DriverDeclineSharing is POST /driver/trips/:id/decline-sharing → { pool }.
//
// The reason goes on the pool row and to the admin Needs-attention queue; it is not shown
// to riders verbatim, which is why an absent reason is allowed and a long one is truncated
// by the service rather than rejected at the door.
func (h *Handler) DriverDeclineSharing(c *gin.Context) {
	var body poolDeclineSharingBody
	_ = c.ShouldBindJSON(&body)
	pool, err := h.svc.DriverDeclineSharing(c.Request.Context(), c.Param("id"), ginutil.UserID(c), strings.TrimSpace(body.Reason))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool})
}

// DriverPoolDetail is GET /driver/pools/:id → { pool, quote, participants, eligibility }.
//
// The driver's own view of a pool she has been offered: the manifest, the membership the
// price is derived from, and whether she can fund it. Ownership is answered by the
// service (trips.driver_id, not a route prefix), so a driver who is not the assigned one
// gets 403 POOL_NOT_AUTHORIZED rather than another pool's riders.
func (h *Handler) DriverPoolDetail(c *gin.Context) {
	pool, quote, parts, el, err := h.svc.DriverPoolDetail(c.Request.Context(), c.Param("id"), ginutil.UserID(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "quote": quote, "participants": parts, "eligibility": el})
}

// ─── query-string helpers ────────────────────────────────────────────────────

func poolFloat(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || strings.EqualFold(s, "nan") || strings.EqualFold(s, "inf") {
		return 0, false
	}
	return v, true
}

// poolIntParam answers (0, false) for "absent or junk" so the caller falls through to the
// service's own default instead of a zero that means "radius 0 metres" or "limit 0".
func poolIntParam(s string) (int, bool) {
	v, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil || v < 0 {
		return 0, false
	}
	return v, true
}

// poolStops reads `<a>Lat`/`<a>Lng` and `<b>Lat`/`<b>Lng`, which is how the contract spells
// the preview's four query parameters. It writes the 400 itself and answers ok=false, so
// the handler returns immediately. A missing coordinate is refused rather than read as 0:
// lat 0 is in the ocean, and a quote priced from a stop nobody sent is worse than no quote.
func poolStops(c *gin.Context, a, b string) (LatLng, LatLng, bool) {
	var out [2]LatLng
	for i, prefix := range [2]string{a, b} {
		var ok bool
		if out[i].Lat, ok = poolFloat(c.Query(prefix + "Lat")); !ok {
			c.JSON(http.StatusBadRequest, gin.H{keyError: prefix + "Lat is required"})
			return out[0], out[1], false
		}
		if out[i].Lng, ok = poolFloat(c.Query(prefix + "Lng")); !ok {
			c.JSON(http.StatusBadRequest, gin.H{keyError: prefix + "Lng is required"})
			return out[0], out[1], false
		}
	}
	return out[0], out[1], true
}

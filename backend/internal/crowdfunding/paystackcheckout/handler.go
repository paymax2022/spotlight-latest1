package paystackcheckout

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/crowdfunding"
	"spotlight/backend/internal/platform/billingemail"
)

const (
	keyError   = "error"
	keyMessage = "message"
	keyData    = "data"
)

// Handler exposes the contribution checkout-initiate + status-poll routes.
//
// Confirmation (Service.OnChargeSuccess) is NOT routed here: it is driven by the
// shared Paystack webhook pipeline in production, and by this package's Status
// route as a self-heal for environments Paystack cannot webhook (localhost, and
// the payer who closes the tab mid-charge).
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler { return &Handler{svc: svc} }

func (h *Handler) requireUser(c *gin.Context) (string, bool) {
	u := ginutil.UserID(c)
	if u == "" {
		c.JSON(http.StatusUnauthorized, gin.H{keyError: "unauthenticated"})
		return "", false
	}
	return u, true
}

// fail maps this rail's sentinels onto HTTP. Two rules govern it:
//
//  1. Codes match the sibling card rails (estate/restaurant/transport):
//     {"error": <stable_code>, "message": <human text>}, so one client error
//     renderer covers every paystackcheckout rail.
//  2. Where a refusal came from the SHARED crowdfunding domain (campaign gates,
//     idempotency clash), the status must match what the wallet rail's
//     writeContributeErr returns for the same sentinel — 409 for
//     paused/not-accepting/not-reviewed/deadline, 409 + "code" for the key clash,
//     404 for a missing campaign. The rails differ in how the kobo arrives, never
//     in what a refusal costs the caller, and TestFail_MapsSentinelsOntoTheContractedStatuses
//     is what keeps that true after someone edits either side.
//
// The default is a 500 (fail closed): an unrecognised error must never be
// reported as a completed donation. httperr.Msg strips internal text from the
// body, so a ledger or gateway failure cannot leak its cause to the payer.
func (h *Handler) fail(c *gin.Context, err error) {
	// Adapter sentinels first (this package's own vocabulary).
	switch {
	case errors.Is(err, ErrCheckoutDisabled):
		// The rail flag is off. 404, matching the two live card rails for the same
		// event (transport/paystackcheckout/engine.go:887 "service_disabled" and
		// top5events/card_handler.go:97 "card_checkout_unavailable") rather than a
		// 503: an operator's deliberate switch-off must not look like a money-path
		// outage to anything alerting on 5xx. The frontend-web proxy already answers
		// 503 for this flag before proxying, so the payer-facing copy is unchanged.
		c.JSON(http.StatusNotFound, gin.H{keyError: "checkout_disabled", keyMessage: httperr.Msg(c, http.StatusNotFound, err)})
	case errors.Is(err, ErrUnauthenticated):
		c.JSON(http.StatusUnauthorized, gin.H{keyError: "unauthenticated", keyMessage: httperr.Msg(c, http.StatusUnauthorized, err)})
	case errors.Is(err, ErrMissingCampaign):
		c.JSON(http.StatusBadRequest, gin.H{keyError: "missing_campaign", keyMessage: httperr.Msg(c, http.StatusBadRequest, err)})
	case errors.Is(err, ErrIdempotencyRequired):
		c.JSON(http.StatusBadRequest, gin.H{keyError: "idempotency_key_required", keyMessage: httperr.Msg(c, http.StatusBadRequest, err)})
	case errors.Is(err, ErrInvalidIdempotencyKey):
		c.JSON(http.StatusBadRequest, gin.H{keyError: "invalid_idempotency_key", keyMessage: httperr.Msg(c, http.StatusBadRequest, err)})
	case errors.Is(err, ErrInvalidAmount), errors.Is(err, crowdfunding.ErrContributionBelowMinimum):
		c.JSON(http.StatusBadRequest, gin.H{keyError: "invalid_amount", keyMessage: httperr.Msg(c, http.StatusBadRequest, err)})
	case errors.Is(err, ErrUnknownReference):
		c.JSON(http.StatusNotFound, gin.H{keyError: "unknown_reference", keyMessage: httperr.Msg(c, http.StatusNotFound, err)})
	case errors.Is(err, ErrChargeNotSuccessful):
		c.JSON(http.StatusConflict, gin.H{keyError: "charge_not_successful", keyMessage: httperr.Msg(c, http.StatusConflict, err)})
	case errors.Is(err, ErrAmountMismatch), errors.Is(err, crowdfunding.ErrVerifiedAmountMismatch):
		// Verified amount ≠ frozen intent. The charge is already refunded by
		// refundAndMark before this is returned, so it is a conflict to report,
		// not a server fault to page on.
		c.JSON(http.StatusConflict, gin.H{keyError: "amount_mismatch", keyMessage: httperr.Msg(c, http.StatusConflict, err)})
	case errors.Is(err, ErrVerifyUnavailable):
		// Paystack could not be reached. Transient: the intent stays where it is
		// and the next poll (or webhook redelivery) retries — 503, never 500, so
		// the client shows "try again" rather than "payment broken".
		c.JSON(http.StatusServiceUnavailable, gin.H{keyError: "verify_unavailable", keyMessage: httperr.Msg(c, http.StatusServiceUnavailable, err)})
	// Shared-domain sentinels: same status as the wallet rail's writeContributeErr.
	// Both the store's own clash sentinel (a foreign contributor already holds this
	// UNIQUE idempotency_key) and the domain's (the replay lookup found someone
	// else's row) are the same caller-visible event, so they get the same 409 +
	// stable code.
	case errors.Is(err, ErrIdempotencyKeyConflict), errors.Is(err, crowdfunding.ErrIdempotencyKeyConflict):
		c.JSON(http.StatusConflict, gin.H{keyError: "idempotency_key_conflict", keyMessage: httperr.Msg(c, http.StatusConflict, err), "code": "idempotency_key_conflict"})
	case errors.Is(err, crowdfunding.ErrCampaignNotFound):
		c.JSON(http.StatusNotFound, gin.H{keyError: "campaign_not_found", keyMessage: httperr.Msg(c, http.StatusNotFound, err)})
	case errors.Is(err, crowdfunding.ErrCampaignPaused),
		errors.Is(err, crowdfunding.ErrCampaignNotAccepting),
		errors.Is(err, crowdfunding.ErrCampaignNotReviewed),
		errors.Is(err, crowdfunding.ErrCampaignDeadline):
		c.JSON(http.StatusConflict, gin.H{keyError: "campaign_rejected", keyMessage: httperr.Msg(c, http.StatusConflict, err)})
	// Upstream Paystack could not be reached at all (initialize failed). The
	// contracted 502: retryable, nothing was charged, and the payer's own retry with
	// the same Idempotency-Key re-serves the frozen intent.
	case errors.Is(err, ErrGatewayUnavailable):
		c.JSON(http.StatusBadGateway, gin.H{keyError: "gateway_unavailable", keyMessage: httperr.Msg(c, http.StatusBadGateway, err)})
	default:
		c.JSON(http.StatusInternalServerError, gin.H{keyError: "internal", keyMessage: httperr.Msg(c, http.StatusInternalServerError, err)})
	}
}

// RegisterCrowdfundingContributionPaystackCheckout wires the two customer-facing
// routes onto the crowdfunding group (the one finance_routes.go already builds
// for the wallet rail at /api/finance/crowdfunding).
//
//	group: POST /campaigns/:id/contribute/paystack/initiate      start a checkout session (Idempotency-Key required)
//	       GET  /contributions/paystack/:reference/status        poll + self-heal (see Service.CheckStatus)
//
// Both paths sit inside the existing /campaigns/:id subtree; the fixture in
// handler_test.go registers the wallet rail's siblings first, so a gin
// routing-tree clash fails here instead of panicking the router at boot.
//
// >>> INTEGRATION NOTE (confirmation) <<<
// There is no POST …/paystack/webhook route here. Service.OnChargeSuccess MUST be
// invoked from the EXISTING shared Paystack webhook pipeline
// (webhooks.PaystackHandler), registered through the generic seam
// h.RegisterPrefixConfirmer(ReferencePrefix, …) — the same route Mobility
// card-direct uses, so adding this prefix needed no new code in webhooks.go.
// Signature verification, the always-200 answer, and the ordering that puts
// prefix-routed confirmers BEFORE the wallet-topup metadata fallback all come
// from that pipeline. The last point is the money-safe one: a cfcontrib- charge
// that fell through to handleWalletTopup would credit a wallet with card money,
// which every audit of this product has rejected.
func RegisterCrowdfundingContributionPaystackCheckout(group *gin.RouterGroup, svc *Service) *Handler {
	h := NewHandler(svc)
	if group != nil {
		group.POST("/campaigns/:id/contribute/paystack/initiate", h.Initiate)
		group.GET("/contributions/paystack/:reference/status", h.Status)
	}
	return h
}

// initiateRequest is the card rail's own body shape: amount + optional payer
// email + optional resume URL.
//
// It deliberately does NOT embed crowdfunding.ContributeRequest. That struct's
// `binding:"required"` on idempotency_key is the WALLET rail's body contract;
// here the key is the contracted Idempotency-Key header (with the body field
// still accepted, same precedence as restaurant's Initiate). Embedding would
// answer 400 invalid_input to a header-only request — a different failure for the
// same intent, and the one thing a client cannot discover until a payment breaks.
// The two fields are re-assembled into a real ContributeRequest below, so every
// downstream check still runs on the domain's own type.
type initiateRequest struct {
	AmountKobo     int64  `json:"amount_kobo" binding:"required,min=100"`
	Email          string `json:"email"`
	IdempotencyKey string `json:"idempotency_key"`
	CallbackURL    string `json:"callback_url"`
}

func (h *Handler) Initiate(c *gin.Context) {
	u, ok := h.requireUser(c)
	if !ok {
		return
	}
	var req initiateRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "invalid_input", keyMessage: httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	idem := ginutil.IdempotencyKey(c)
	if idem == "" {
		idem = req.IdempotencyKey
	}
	if idem == "" {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "idempotency_key_required", keyMessage: "Idempotency-Key is required"})
		return
	}

	// Resolved BEFORE any quote or intent row: billingemail.Require answers 422
	// itself, and a half-started payment with no billable payer is exactly what
	// this seam exists to prevent.
	email, ok := billingemail.Require(c, req.Email)
	if !ok {
		return
	}

	out, err := h.svc.InitiateCheckout(c.Request.Context(), c.Param("id"), u,
		crowdfunding.ContributeRequest{AmountKobo: req.AmountKobo, IdempotencyKey: idem}, email, req.CallbackURL)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusCreated, gin.H{keyData: out})
}

func (h *Handler) Status(c *gin.Context) {
	u, ok := h.requireUser(c)
	if !ok {
		return
	}
	reference := c.Param("reference")
	// A reference is a bare Paystack transaction id, not a per-caller secret, so
	// this ownership gate is load-bearing twice over: without it any signed-in
	// user could read another member's donation amount, and — because Status
	// self-heals — could DRIVE the verify/claim/refund path for a stranger's
	// charge. Foreign references answer 404, identical to a nonexistent one, so
	// the route cannot be used to enumerate references.
	owner, err := h.svc.OwnerContributorID(c.Request.Context(), reference)
	if err != nil {
		h.fail(c, err)
		return
	}
	if owner != u {
		c.JSON(http.StatusNotFound, gin.H{keyError: "unknown_reference", keyMessage: httperr.Msg(c, http.StatusNotFound, ErrUnknownReference)})
		return
	}
	out, err := h.svc.CheckStatus(c.Request.Context(), reference)
	if err != nil {
		h.fail(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{keyData: out})
}

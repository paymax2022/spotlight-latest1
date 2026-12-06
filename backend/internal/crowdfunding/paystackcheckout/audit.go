package paystackcheckout

// Audit trail for the card rail. Issue #5 lists an audit event among the money
// iron rules, and until this file existed internal/crowdfunding wrote no audit
// rows at all — for a rail that captures a card and then decides what to do with
// the money, "the ledger says X and the gateway says Y" had to be reconstructable
// without reading process logs.
//
// The shape follows internal/finance/transfers (service.go:56-42): a narrow
// one-method interface declared HERE rather than importing internal/services, so
// this package keeps its dependency direction, plus a SetAuditor injection point
// because the sink only exists once the composition root has Supabase.
// services.auditService (module_services.go:60) satisfies it as-is.
//
// Two rules the tests enforce:
//   - best-effort, never fatal. The shared sink already swallows repo errors
//     (`_ = s.repo.LogAction(…)`), and the recover below covers the rest: an audit
//     outage must not strand an intent mid-confirmation, i.e. after the money is
//     captured and the contribution booked;
//   - no payer PII in metadata. The intent row already holds what is needed;
//     audit_logs is readable by admin tooling and gets the ids and amounts.

import (
	"log"
)

// Auditor is the durable audit sink, in the platform's shared signature.
type Auditor interface {
	LogAction(actorUserID, targetUserID, action, module, resourceType, resourceID string, oldValues, newValues map[string]any, ipAddress, userAgent, severity string)
}

// Event names. `<resource>.<lifecycle-event>` like session.revoke /
// transfer.sent, prefixed so the row is obvious in the admin audit browser, and
// the module/resourceType pair is what a reconciliation query filters on.
const (
	auditModule       = "crowdfunding"
	auditResourceType = "crowdfunding_contribution_paystack_intent"

	auditActionInitiated    = "contribution.checkout.initiated"
	auditActionConfirmed    = "contribution.checkout.confirmed"
	auditActionRefunded     = "contribution.checkout.refunded"
	auditActionRefundFailed = "contribution.checkout.refund_failed"
	// auditActionConfirmUnrecorded is the money-accuracy incident row: the card was
	// captured and the contribution booked, but the intent could not be marked
	// 'confirmed', so our own record disagrees with what the gateway has.
	auditActionConfirmUnrecorded = "contribution.checkout.confirm_unrecorded"
)

// SetAuditor injects the durable audit sink (app-wiring, post-construction).
// Nil — or never called — leaves the rail stdout-only, which is the local-dev and
// test posture.
func (s *Service) SetAuditor(a Auditor) { s.audit = a }

// recordAudit is the single funnel onto the sink: a breadcrumb line first (so the
// event exists in the log even with no sink wired), then the row.
//
// The metadata every event carries is the money story in four numbers — the
// reference, the campaign, the amount, and which status transition happened — and
// nothing else. NEVER put the payer's email, phone, or name in newValues:
// audit_logs rows are readable by admin tooling and exported to support, while
// platform_users already holds the identity behind contributorID.
//
// The recover is deliberate and load-bearing on one path: OnChargeSuccess emits
// 'confirmed' between "the contribution is booked" and "the intent row says
// confirmed". A panic escaping here would leave a paid-for, booked donation stuck
// in 'processing', which is exactly the state the claim/replay guards exist to
// avoid. Recording the event is never worth that.
func (s *Service) recordAudit(actor, action, reference string, newValues map[string]any, severity string) {
	log.Printf("[audit][crowdfunding/paystackcheckout] action=%s actor=%s ref=%s detail=%v", action, actor, reference, newValues)
	if s.audit == nil {
		return
	}
	defer func() {
		if r := recover(); r != nil {
			log.Printf("[crowdfunding/paystackcheckout] CRITICAL: audit sink panicked for %s (%s): %v", action, reference, r)
		}
	}()
	s.audit.LogAction(actor, "", action, auditModule, auditResourceType, reference, nil, newValues, "", "", severity)
}

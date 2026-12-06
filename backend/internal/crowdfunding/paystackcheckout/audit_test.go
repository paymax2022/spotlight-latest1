package paystackcheckout

// Audit-event seam tests (issue #5 money iron rule: "audit event"). The platform
// convention is the shared auditService.LogAction (same shape
// internal/finance/transfers.Auditor uses): best-effort, never able to fail or
// reverse the money path, and stdout-only when no sink is wired.
//
// What earns a row is a state change in the money story, so the events are:
// initiated (including a replay, flagged), confirmed, refunded, and the loud
// refund_failed. Refusals that never touched the gateway emit NOTHING — a 400 for
// a missing Idempotency-Key is not an event worth searching for later.

import (
	"bytes"
	"context"
	"errors"
	"log"
	"os"
	"strings"
	"sync"
	"testing"

	"spotlight/backend/internal/crowdfunding"
	"spotlight/backend/internal/provider"
)

type auditCall struct {
	actor, target, action, module, resourceType, resourceID, severity string
	newValues                                                         map[string]any
}

type fakeAuditor struct {
	mu    sync.Mutex
	calls []auditCall
}

func (f *fakeAuditor) LogAction(actorUserID, targetUserID, action, module, resourceType, resourceID string, _, newValues map[string]any, _, _, severity string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, auditCall{actor: actorUserID, target: targetUserID, action: action, module: module,
		resourceType: resourceType, resourceID: resourceID, severity: severity, newValues: newValues})
}

func (f *fakeAuditor) snapshot() []auditCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]auditCall(nil), f.calls...)
}

func (f *fakeAuditor) actions() []string {
	out := []string{}
	for _, c := range f.snapshot() {
		out = append(out, c.action)
	}
	return out
}

// svcWithAuditor builds the rail with a live fake sink and returns all three
// collaborators so tests can drive the full charge lifecycle.
func svcWithAuditor(gw *fakeGateway, ctr *fakeContributor) (*Service, *fakeIntents, *fakeAuditor) {
	intents := newFakeIntents()
	svc := NewService(gw, ctr, intents)
	aud := &fakeAuditor{}
	svc.SetAuditor(aud)
	return svc, intents, aud
}

// No sink wired (the default until the composition root opts in) must not panic
// anywhere on the money path — and must stay QUIET. Deleting the nil guard inside
// recordAudit keeps the rail running only because the recover catches the nil
// interface call; every event then logs a fake "audit sink panicked" CRITICAL,
// which is precisely the line an operator has to be able to trust.
func TestAudit_NoSinkWiredIsQuietButStillVisible(t *testing.T) {
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)

	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-nosink"}}
	svc, intents := newSvc(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-nosink"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate without an audit sink: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err != nil {
		t.Fatalf("confirm without an audit sink: %v", err)
	}
	if s := intents.status(t, intent.Reference); s != statusConfirmed {
		t.Fatalf("intent status = %s, want confirmed", s)
	}
	out := buf.String()
	if !strings.Contains(out, auditActionConfirmed) {
		t.Errorf("the stdout breadcrumb is the only trace a sink-less run has, and it is missing:\n%s", out)
	}
	if strings.Contains(out, "audit sink panicked") {
		t.Errorf("a nil sink is the normal local posture, not an incident:\n%s", out)
	}
}

func TestAudit_InitiateEmitsOnceAndReplayIsFlagged(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 25_000}
	svc, _, aud := svcWithAuditor(gw, ctr)

	for i := range 2 {
		if _, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-init"), "a@b.com", ""); err != nil {
			t.Fatalf("attempt %d: %v", i, err)
		}
	}
	calls := aud.snapshot()
	if len(calls) != 2 {
		t.Fatalf("audit calls = %d (%v), want one per initiate", len(calls), aud.actions())
	}
	for _, c := range calls {
		if c.action != auditActionInitiated {
			t.Errorf("action = %q, want %q", c.action, auditActionInitiated)
		}
		if c.actor != "user-1" || c.module != auditModule || c.resourceType != auditResourceType {
			t.Errorf("routing fields wrong: %+v", c)
		}
		if c.resourceID != referenceFor("idem-audit-init") {
			t.Errorf("resourceID = %q, want the intent reference (the audit row must join to the intent)", c.resourceID)
		}
		if c.newValues["amountKobo"] != int64(25_000) {
			t.Errorf("amountKobo = %v, want the validated 25000", c.newValues["amountKobo"])
		}
		if _, hasEmail := c.newValues["email"]; hasEmail {
			t.Error("audit metadata must not carry the payer's email address")
		}
	}
	if first, ok := calls[0].newValues["replayed"].(bool); !ok || first {
		t.Errorf("first attempt replayed = %v, want false", calls[0].newValues["replayed"])
	}
	if second, ok := calls[1].newValues["replayed"].(bool); !ok || !second {
		t.Errorf("replay replayed = %v, want true — a re-served checkout is worth finding in the audit trail", calls[1].newValues["replayed"])
	}
}

// A request refused before the gateway is not an event: nothing happened.
func TestAudit_RefusedInitiateEmitsNothing(t *testing.T) {
	gw := &fakeGateway{}
	ctr := &fakeContributor{quoteAmount: 25_000}
	svc, _, aud := svcWithAuditor(gw, ctr)

	if _, err := svc.InitiateCheckout(context.Background(), "camp-1", "", sampleReq("idem-audit-noauth"), "a@b.com", ""); !errors.Is(err, ErrUnauthenticated) {
		t.Fatalf("err = %v, want ErrUnauthenticated", err)
	}
	ctr.quoteErr = crowdfunding.ErrCampaignPaused
	if _, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-paused"), "a@b.com", ""); !errors.Is(err, crowdfunding.ErrCampaignPaused) {
		t.Fatalf("err = %v, want the paused-campaign sentinel", err)
	}
	if got := aud.snapshot(); len(got) != 0 {
		t.Fatalf("audit calls = %d (%v), want 0 for requests that never reached Paystack", len(got), aud.actions())
	}
}

func TestAudit_ConfirmedCarriesTheContributionAndGatewayReference(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-a1", AmountKobo: 50_000, Status: "escrowed"}}
	svc, _, aud := svcWithAuditor(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-ok"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw-pm-123"); err != nil {
		t.Fatalf("confirm: %v", err)
	}
	var found *auditCall
	calls := aud.snapshot()
	for i := range calls {
		if calls[i].action == auditActionConfirmed {
			found = &calls[i]
		}
	}
	if found == nil {
		t.Fatalf("actions = %v, want a %q event", aud.actions(), auditActionConfirmed)
	}
	if found.newValues["contributionId"] != "contrib-a1" {
		t.Errorf("contributionId = %v, want contrib-a1 — the audit row is how ops ties a card charge to a donation", found.newValues["contributionId"])
	}
	if found.newValues["gatewayReference"] != "gw-pm-123" {
		t.Errorf("gatewayReference = %v, want the Paystack id", found.newValues["gatewayReference"])
	}
	if found.newValues["amountKobo"] != int64(50_000) {
		t.Errorf("amountKobo = %v, want the VERIFIED 50000", found.newValues["amountKobo"])
	}
	if found.severity != "info" {
		t.Errorf("severity = %q, want info", found.severity)
	}
}

// The refund paths are the ones an auditor actually reads: the payer's card was
// charged and the platform is sending it back. Both the reason (which gate
// refused) and the truth of the refund must be in the row.
func TestAudit_RefundOutcomesAreAuditedSeparately(t *testing.T) {
	t.Run("refund succeeded", func(t *testing.T) {
		gw := &fakeGateway{verifyStatus: successStatus(200_000)}
		ctr := &fakeContributor{quoteAmount: 50_000}
		svc, _, aud := svcWithAuditor(gw, ctr)
		intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-rf"), "a@b.com", "")
		if err != nil {
			t.Fatalf("initiate: %v", err)
		}
		if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrAmountMismatch) {
			t.Fatalf("err = %v, want ErrAmountMismatch", err)
		}
		calls := aud.snapshot()
		last := calls[len(calls)-1]
		if last.action != auditActionRefunded {
			t.Fatalf("action = %q, want %q (%v)", last.action, auditActionRefunded, aud.actions())
		}
		if last.newValues["reason"] != statusAmountMismatch {
			t.Errorf("reason = %v, want %s — why the money is going back", last.newValues["reason"], statusAmountMismatch)
		}
		if last.newValues["amountKobo"] != int64(200_000) {
			t.Errorf("amountKobo = %v, want the FULL verified capture, not the frozen quote", last.newValues["amountKobo"])
		}
	})

	t.Run("refund failed", func(t *testing.T) {
		gw := &fakeGateway{verifyStatus: successStatus(200_000), refundErr: errors.New("paystack: refund unavailable")}
		ctr := &fakeContributor{quoteAmount: 50_000}
		svc, intents, aud := svcWithAuditor(gw, ctr)
		intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-rffail"), "a@b.com", "")
		if err != nil {
			t.Fatalf("initiate: %v", err)
		}
		if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); !errors.Is(err, ErrAmountMismatch) {
			t.Fatalf("err = %v, want ErrAmountMismatch", err)
		}
		if s := intents.status(t, intent.Reference); s == statusRefunded {
			t.Fatal("a failed refund must never be audited as refunded")
		}
		calls := aud.snapshot()
		last := calls[len(calls)-1]
		if last.action != auditActionRefundFailed {
			t.Fatalf("action = %q, want %q", last.action, auditActionRefundFailed)
		}
		if last.severity != "warning" {
			t.Errorf("severity = %q, want warning — this row is a manual-reconciliation queue entry", last.severity)
		}
		if last.newValues["gatewayError"] == nil || last.newValues["gatewayError"] == "" {
			t.Error("the refund failure must record why the gateway refused, for the ops reader")
		}
	})
}

// A gateway that refused to open a session charged nobody: the row is 'pending'
// and there is no event worth searching for.
func TestAudit_FailedSessionOpensEmitsNothing(t *testing.T) {
	gw := &fakeGateway{initErr: errors.New("paystack: connection refused")}
	ctr := &fakeContributor{quoteAmount: 25_000}
	svc, intents, aud := svcWithAuditor(gw, ctr)

	if _, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-502"), "a@b.com", ""); !errors.Is(err, ErrGatewayUnavailable) {
		t.Fatalf("err = %v, want ErrGatewayUnavailable", err)
	}
	if got := aud.snapshot(); len(got) != 0 {
		t.Fatalf("audit calls = %d (%v), want 0 when no session opened", len(got), aud.actions())
	}
	if s := intents.status(t, referenceFor("idem-audit-502")); s != statusPending {
		t.Errorf("intent status = %s, want pending for the retry", s)
	}
}

// The audit write is the least important thing happening in OnChargeSuccess, and
// it happens while the money is already captured. A sink that panics must not
// strand the intent in 'processing' with a booked contribution and no confirmed
// row (that is the state a retry double-books from).
type panickingAuditor struct{ panics int }

func (p *panickingAuditor) LogAction(_, _, _, _, _, _ string, _, _ map[string]any, _, _, _ string) {
	p.panics++
	panic("audit repo unreachable")
}

func TestAudit_PanickingSinkCannotStrandTheMoneyPath(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-panic"}}
	intents := newFakeIntents()
	svc := NewService(gw, ctr, intents)
	sink := &panickingAuditor{}
	svc.SetAuditor(sink)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-panic"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err != nil {
		t.Fatalf("confirm: %v", err)
	}
	if s := intents.status(t, intent.Reference); s != statusConfirmed {
		t.Fatalf("intent status = %s, want confirmed — an audit failure must not roll back a paid donation", s)
	}
	if sink.panics == 0 {
		t.Fatal("the sink never ran, so this proves nothing")
	}
}

// Paystack redelivers a webhook until it gets a 200, and the payer's poll runs the
// same confirmation path. A terminal intent must not re-emit: four 'confirmed'
// rows for one donation is noise that buries the row an auditor is looking for.
func TestAudit_RedeliveredConfirmationEmitsNothingNew(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-dup"}}
	svc, _, aud := svcWithAuditor(gw, ctr)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-dup"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	for i := range 3 {
		if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err != nil {
			t.Fatalf("delivery %d: %v", i, err)
		}
	}
	want := []string{auditActionInitiated, auditActionConfirmed}
	if got := aud.actions(); len(got) != len(want) || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("actions = %v, want %v — one event per state change, not per delivery", got, want)
	}
}

// The one reachable state where the money is committed and our own record
// disagrees with it: the contribution exists, the intent row is still
// 'processing'. Process logs evaporate; the audit row is what a reconciliation
// weeks later is built on, so this branch has to be durable rather than a printf.
func TestAudit_ContributionBookedButUnrecordedIsCritical(t *testing.T) {
	gw := &fakeGateway{verifyStatus: successStatus(50_000)}
	ctr := &fakeContributor{quoteAmount: 50_000, booked: &crowdfunding.Contribution{ID: "contrib-orphan"}}
	intents := newFakeIntents()
	intents.markErr = errors.New("db: connection reset")
	svc := NewService(gw, ctr, intents)
	aud := &fakeAuditor{}
	svc.SetAuditor(aud)

	intent, err := svc.InitiateCheckout(context.Background(), "camp-1", "user-1", sampleReq("idem-audit-orphan"), "a@b.com", "")
	if err != nil {
		t.Fatalf("initiate: %v", err)
	}
	if _, err := svc.OnChargeSuccess(context.Background(), intent.Reference, "gw"); err == nil {
		t.Fatal("a confirmation write that failed must surface as an error, not a silent success")
	}
	if s := intents.status(t, intent.Reference); s != statusProcessing {
		t.Fatalf("intent status = %s, want processing (the row the refusal left behind)", s)
	}
	calls := aud.snapshot()
	last := calls[len(calls)-1]
	if last.action != auditActionConfirmUnrecorded {
		t.Fatalf("last action = %q, want %q (%v)", last.action, auditActionConfirmUnrecorded, aud.actions())
	}
	if last.severity != "critical" {
		t.Errorf("severity = %q, want critical — this row is a money-accuracy incident, not a breadcrumb", last.severity)
	}
	if last.newValues["contributionId"] != "contrib-orphan" {
		t.Errorf("contributionId = %v, want the booked id: the contribution exists even though the intent row says otherwise", last.newValues["contributionId"])
	}
	if last.newValues["storeError"] == nil || last.newValues["storeError"] == "" {
		t.Error("the refusal reason must be recorded for whoever closes the row")
	}
}

// A webhook for a reference this rail does not know must not fabricate history.
func TestAudit_UnknownReferenceEmitsNothing(t *testing.T) {
	gw := &fakeGateway{verifyStatus: &provider.PaymentStatus{Status: "success", AmountKobo: 10_000}}
	ctr := &fakeContributor{quoteAmount: 10_000}
	svc, _, aud := svcWithAuditor(gw, ctr)

	if _, err := svc.OnChargeSuccess(context.Background(), ReferencePrefix+"never-created", "gw"); !errors.Is(err, ErrUnknownReference) {
		t.Fatalf("err = %v, want ErrUnknownReference", err)
	}
	if got := aud.snapshot(); len(got) != 0 {
		t.Fatalf("audit calls = %d (%v), want 0 for an unknown reference", len(got), aud.actions())
	}
}

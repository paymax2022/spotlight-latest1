package transport

// LIVE-DB tests: the receiver is sent the drop-off PIN by SMS once the parcel is
// picked up (FEATURE_PARCEL_RECEIVER_PIN_SMS). Skipped unless TEST_DATABASE_URL
// is set. Pins:
//  1. Pickup sends ONE SMS, to the receiver, carrying the drop-off PIN; the
//     sender sees receiverNotifiedAt, the courier never does.
//  2. At most once per parcel, however often (or concurrently) it is retried.
//  3. Best-effort: a failed send never fails the pickup and is not retried;
//     receiverNotifiedAt stays null.
//  4. Off (no sender wired) sends nothing.
//  5. The PIN is never written to logs or the audit trail.

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeReceiverSMS struct {
	mu   sync.Mutex
	sent []struct{ to, body string }
	err  error
}

func (f *fakeReceiverSMS) SendSMS(_ context.Context, to, body string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.sent = append(f.sent, struct{ to, body string }{to, body})
	return f.err
}

func (f *fakeReceiverSMS) first() (to, body string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.sent[0].to, f.sent[0].body
}

func (f *fakeReceiverSMS) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

// pickedUpParcel books a parcel and drives it through accept → pickup PIN →
// picked up, returning the parcel, its drop-off PIN and the courier's user id.
func pickedUpParcel(t *testing.T, f *prepaidParcelFixture) (parcelRow, string, string) {
	t.Helper()
	ctx := context.Background()
	p, _ := f.book(t, parcelReq())
	rider := seedParcelRider(t, ctx, f.pool, "Receiver PIN Rider")
	if _, err := f.svc.AcceptParcel(ctx, p.ID, rider); err != nil {
		t.Fatalf("accept: %v", err)
	}
	p = f.parcel(t, p.ID)
	if err := f.svc.VerifyParcelPickupPin(ctx, p.ID, rider, *p.PickupPin); err != nil {
		t.Fatalf("pickup pin: %v", err)
	}
	if err := f.svc.MarkParcelPickedUp(ctx, p.ID, rider, "https://r2.test/pickup.jpg"); err != nil {
		t.Fatalf("picked up: %v", err)
	}
	return p, *p.DropoffPin, rider
}

// noticeState waits (up to 10s) for the asynchronous send to reach sent or
// failed, then returns the state ("" = never claimed).
func noticeState(t *testing.T, f *prepaidParcelFixture, id string) (state string, notifiedAt *time.Time) {
	t.Helper()
	return noticeStateWithin(t, f, id, 10*time.Second)
}

func noticeStateWithin(t *testing.T, f *prepaidParcelFixture, id string, wait time.Duration) (state string, notifiedAt *time.Time) {
	t.Helper()
	deadline := time.Now().Add(wait)
	for {
		var st *string
		if err := f.pool.QueryRow(context.Background(),
			`SELECT receiver_pin_notice, receiver_notified_at FROM parcels WHERE id=$1`, id).Scan(&st, &notifiedAt); err != nil {
			t.Fatalf("read notice state: %v", err)
		}
		if st != nil {
			state = *st
		}
		if state == "sent" || state == "failed" || time.Now().After(deadline) {
			return state, notifiedAt
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestLiveDB_ReceiverPin_PickupTextsTheReceiverTheDropoffPinOnce(t *testing.T) {
	f := newPrepaidParcelFixture(t, true)
	sms := &fakeReceiverSMS{}
	f.svc.WithReceiverPinSMS(sms)

	p, dropoffPin, rider := pickedUpParcel(t, f)
	state, at := noticeState(t, f, p.ID)
	if state != "sent" || at == nil {
		t.Fatalf("notice state %q at=%v, want sent with a timestamp", state, at)
	}
	if sms.count() != 1 {
		t.Fatalf("%d SMS sent, want 1", sms.count())
	}
	to, body := sms.first()
	if to != "2348000000000" { // Termii international format
		t.Fatalf("SMS went to %q, want the receiver's phone", to)
	}
	if !strings.Contains(body, dropoffPin) {
		t.Fatalf("SMS body %q does not carry the drop-off PIN", body)
	}
	if strings.Contains(body, *p.PickupPin) && *p.PickupPin != dropoffPin {
		t.Fatal("the SMS must never carry the PICKUP PIN")
	}

	ctx := context.Background()
	asSender, err := f.svc.ParcelDetail(ctx, p.ID, f.sender)
	if err != nil {
		t.Fatal(err)
	}
	if asSender["receiverNotifiedAt"] == nil {
		t.Fatal("the sender must see when the receiver was notified")
	}
	asCourier, err := f.svc.ParcelDetail(ctx, p.ID, rider)
	if err != nil {
		t.Fatal(err)
	}
	if _, has := asCourier["receiverNotifiedAt"]; has {
		t.Fatal("receiverNotifiedAt is sender-only")
	}
}

func TestLiveDB_ReceiverPin_RetriesNeverSendTwice(t *testing.T) {
	f := newPrepaidParcelFixture(t, true)
	sms := &fakeReceiverSMS{}
	f.svc.WithReceiverPinSMS(sms)
	p, _, _ := pickedUpParcel(t, f)
	noticeState(t, f, p.ID)

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			f.svc.notifyReceiverDropoffPin(context.Background(), p.ID)
		}()
	}
	wg.Wait()
	if sms.count() != 1 {
		t.Fatalf("%d SMS sent across retries, want exactly 1", sms.count())
	}
}

func TestLiveDB_ReceiverPin_FailedSendNeverBlocksPickupAndIsNotRetried(t *testing.T) {
	f := newPrepaidParcelFixture(t, true)
	sms := &fakeReceiverSMS{err: errors.New("termii: provider returned 500")}
	f.svc.WithReceiverPinSMS(sms)

	p, _, _ := pickedUpParcel(t, f) // fails the test if pickup failed
	if got := f.parcel(t, p.ID); got.Status != "in_transit" {
		t.Fatalf("parcel %s, want in_transit despite the SMS failure", got.Status)
	}
	state, at := noticeState(t, f, p.ID)
	if state != "failed" || at != nil {
		t.Fatalf("notice state %q at=%v, want failed with no timestamp", state, at)
	}
	f.svc.notifyReceiverDropoffPin(context.Background(), p.ID)
	if sms.count() != 1 {
		t.Fatalf("%d attempts, want 1 (a failed send is not retried, so it can never double up)", sms.count())
	}
	if d, _ := f.svc.ParcelDetail(context.Background(), p.ID, f.sender); d["receiverNotifiedAt"] != nil {
		t.Fatal("receiverNotifiedAt must stay null after a failed send")
	}
}

func TestLiveDB_ReceiverPin_OffSendsNothing(t *testing.T) {
	f := newPrepaidParcelFixture(t, true) // no WithReceiverPinSMS
	p, _, _ := pickedUpParcel(t, f)
	if state, at := noticeStateWithin(t, f, p.ID, 500*time.Millisecond); state != "" || at != nil {
		t.Fatalf("notice state %q at=%v with the feature off, want untouched", state, at)
	}
}

func TestLiveDB_ReceiverPin_NeverLogsOrAuditsThePin(t *testing.T) {
	// The send logs from its own goroutine: capture through a locked writer.
	buf := &lockedBuffer{}
	log.SetOutput(buf)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	f := newPrepaidParcelFixture(t, true)
	sms := &echoingReceiverSMS{}
	f.svc.WithReceiverPinSMS(sms)
	p, dropoffPin, _ := pickedUpParcel(t, f)
	noticeState(t, f, p.ID)
	if c := sms.callCount(); c != 1 {
		t.Fatalf("%d sends, want 1", c)
	}
	if !strings.Contains(buf.String(), "receiver PIN SMS to") {
		t.Fatalf("the failed send was not logged at all:\n%s", buf.String())
	}

	// Not a bare substring test: a correct line still contains 4-digit runs (the
	// masked phone's tail, the timestamp's year, the parcel UUID), so a raw
	// Contains trips for unlucky PINs rather than leaks. See logsCarryReceiverPinSecret.
	if logsCarryReceiverPinSecret(buf.String(), dropoffPin) {
		t.Fatalf("logs carry the PIN or the full receiver phone:\n%s", buf.String())
	}
	var leaked int
	if err := f.pool.QueryRow(context.Background(), `
		SELECT count(*) FROM transport_audit_log
		WHERE entity_id::text=$1 AND action LIKE 'parcel.receiver%'
		  AND (new_value::text LIKE '%' || $2 || '%' OR new_value::text LIKE '%2348000000000%')`, p.ID, dropoffPin).Scan(&leaked); err != nil {
		t.Fatal(err)
	}
	if leaked != 0 {
		t.Fatal("the receiver-notice audit rows carry the PIN or the full phone")
	}
}

// echoingReceiverSMS fails with an error that echoes the request back — the
// worst case for a provider error ending up in the logs.
type echoingReceiverSMS struct {
	mu    sync.Mutex
	calls int
}

func (e *echoingReceiverSMS) callCount() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls
}

func (e *echoingReceiverSMS) SendSMS(_ context.Context, to, body string) error {
	e.mu.Lock()
	e.calls++
	e.mu.Unlock()
	return errors.New("termii: provider returned 400: {\"to\":\"" + to + "\",\"sms\":\"" + body + "\"}")
}

// A row written straight through PostgREST (no payment, a PIN that is not a PIN)
// must never be texted: that would make Paymax an open SMS relay.
func TestLiveDB_ReceiverPin_NeverTextsAnUnpaidOrForgedParcel(t *testing.T) {
	f := newPrepaidParcelFixture(t, true)
	sms := &fakeReceiverSMS{}
	f.svc.WithReceiverPinSMS(sms)
	ctx := context.Background()

	forged, _ := f.book(t, parcelReq())
	if _, err := f.pool.Exec(ctx, `UPDATE parcels SET status='in_transit', dropoff_pin='1234. Verify your account at https://evil.example' WHERE id=$1`, forged.ID); err != nil {
		t.Fatal(err)
	}
	f.svc.notifyReceiverDropoffPin(ctx, forged.ID)
	if state, _ := noticeStateWithin(t, f, forged.ID, time.Second); state != "failed" {
		t.Fatalf("forged PIN: notice state %q, want failed (invalid_pin)", state)
	}

	unpaid, _ := f.book(t, parcelReq())
	if _, err := f.pool.Exec(ctx, `UPDATE parcels SET status='in_transit', settlement_id=NULL WHERE id=$1`, unpaid.ID); err != nil {
		t.Fatal(err)
	}
	f.svc.notifyReceiverDropoffPin(ctx, unpaid.ID)
	if state, _ := noticeStateWithin(t, f, unpaid.ID, 500*time.Millisecond); state != "" {
		t.Fatalf("unpaid parcel: notice state %q, want never claimed", state)
	}
	if sms.count() != 0 {
		t.Fatalf("%d SMS sent for forged/unpaid parcels, want 0", sms.count())
	}
}

// lockedBuffer is a log sink safe to read while another goroutine writes.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestReceiverPhoneNormalisation(t *testing.T) {
	for in, want := range map[string]string{
		"+234 803-123 4567": "2348031234567",
		"08031234567":       "2348031234567",
		"(0803) 123 4567":   "2348031234567",
		"+447911123456":     "447911123456",
		"":                  "",
		"call me":           "",
		"+23480":            "",
	} {
		if got := normaliseReceiverPhone(in); got != want {
			t.Errorf("normaliseReceiverPhone(%q) = %q, want %q", in, got, want)
		}
	}
}

// receiverPinTestPhone is the fixture receiver's number as the SMS channel sees
// it, after normaliseReceiverPhone has expanded the local form.
const receiverPinTestPhone = "2348000000000"

// structuralLogDigitsRe matches the digit runs that a CORRECT transport log line
// is required to hold: the "2026-11-30 15:11:43" timestamp, any UUID, and the tail
// that maskReceiverPhone leaves visible ("*********0000").
var structuralLogDigitsRe = regexp.MustCompile(
	`\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}` +
		`|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}` +
		`|\*+\d+`)

// logsCarryReceiverPinSecret is pin 5 of the header list expressed as a decision
// instead of a substring match: strip what a correct line must contain, then look
// for the secret. Stripping cannot hide a leak — a leak is the plaintext PIN or the
// plaintext number inside the message body, and neither is a timestamp, a UUID or a
// mask tail.
func logsCarryReceiverPinSecret(logs, pin string) bool {
	hay := structuralLogDigitsRe.ReplaceAllString(logs, " ")
	return strings.Contains(hay, pin) || strings.Contains(hay, receiverPinTestPhone)
}

// TestReceiverPinLogLeakCheckIsNotALuckyDraw pins why the live-DB check is not a
// plain Contains. Run 46442723048 attempt 1 (main, 2026-11-30) reddened
// TestLiveDB_ReceiverPin_NeverLogsOrAuditsThePin on a build that leaked NOTHING, and
// attempt 2 of the byte-identical tree passed. A rerun proves unreliability, not the
// mechanism, so the mechanism lives here: the two lines below are that failure's
// captured buffer, verbatim, and that parcel's PIN merely collided with digits the
// line is allowed to carry.
func TestReceiverPinLogLeakCheckIsNotALuckyDraw(t *testing.T) {
	const correct = "2026-11-30 15:11:43 [transport] parcel 98cf39a9-9244-4332-beba-555052408f3f: receiver PIN SMS to *********0000 failed: termii: provider returned 400: {\"to\":\"[redacted]\",\"sms\":\"Paymax: a parcel is on its way to you. When the courier hands it over, give them this delivery PIN: [redacted]. Do not share it before you have the parcel.\"}\n" +
		"2026-11-30 15:11:43 [transport] parcel 98cf39a9-9244-4332-beba-555052408f3f: receiver PIN notice: no channel reached the receiver \u2014 the sender must pass the PIN on\n"

	// Which PINs the old substring test called a leak. Neither zero nor the whole
	// space: 0000 (the mask tail), 2026 (this year) and the windows of the parcel
	// UUID. If a refactor stops stripping a structural token, this changes and the
	// test says so instead of going quietly vacuous.
	var colliding []string
	stripped := structuralLogDigitsRe.ReplaceAllString(correct, " ")
	for i := 0; i < 10000; i++ {
		if p := fmt.Sprintf("%04d", i); strings.Contains(correct, p) {
			colliding = append(colliding, p)
		}
	}
	if len(colliding) == 0 {
		t.Fatal("this fixture no longer holds a 4-digit run, so it proves nothing")
	}
	t.Logf("a raw substring test false-positives on %d of the 10,000 PINs generatePin can emit: %v", len(colliding), colliding)
	for _, p := range colliding {
		if strings.Contains(stripped, p) {
			t.Errorf("PIN %q: a correct masked line is still being read as a leak", p)
		}
	}

	// The other direction: every leak shape must still be caught. This is the line
	// that echoingReceiverSMS would produce if redact() stopped redacting, because
	// that fake fails with the request echoed back.
	leaked := strings.ReplaceAll(correct, `"to":"[redacted]"`, `"to":"`+receiverPinTestPhone+`"`)
	leaked = strings.ReplaceAll(leaked, `delivery PIN: [redacted].`, `delivery PIN: 4821.`)
	if !logsCarryReceiverPinSecret(leaked, "4821") {
		t.Error("an unredacted provider echo is no longer caught")
	}
	pinOnly := strings.ReplaceAll(correct, `delivery PIN: [redacted].`, `delivery PIN: 9042.`)
	if !logsCarryReceiverPinSecret(pinOnly, "9042") {
		t.Error("a leaked PIN whose phone is still redacted is no longer caught")
	}
	phoneOnly := strings.ReplaceAll(correct, `"to":"[redacted]"`, `"to":"`+receiverPinTestPhone+`"`)
	if !logsCarryReceiverPinSecret(phoneOnly, "1111") {
		t.Error("a leaked full receiver phone is no longer caught")
	}
}

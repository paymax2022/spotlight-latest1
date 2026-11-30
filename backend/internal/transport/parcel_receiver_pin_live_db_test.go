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
	if to != receiverPinTestPhone { // Termii international format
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

	if line, ok := pinLeak(buf.String(), dropoffPin, receiverPinTestPhone); ok {
		t.Fatalf("logs carry the PIN or the full receiver phone:\n%s", line)
	}
	var leaked int
	if err := f.pool.QueryRow(context.Background(), `
		SELECT count(*) FROM transport_audit_log
		WHERE entity_id::text=$1 AND action LIKE 'parcel.receiver%'
		  AND (new_value::text LIKE '%' || $2 || '%' OR new_value::text LIKE '%' || $3 || '%')`,
		p.ID, dropoffPin, receiverPinTestPhone).Scan(&leaked); err != nil {
		t.Fatal(err)
	}
	if leaked != 0 {
		t.Fatal("the receiver-notice audit rows carry the PIN or the full phone")
	}
}

// receiverPinTestPhone is the fixture receiver's number in Termii international
// format (no "plus"), i.e. exactly what normaliseReceiverPhone produces and
// therefore exactly what must never reach a log line.
const receiverPinTestPhone = "2348000000000"

var (
	// Benign digit carriers in a transport log line. These are stripped before
	// looking for a secret because they are SUPPOSED to be there: the masked tail
	// is the documented phone form, and ids and timestamps are not the PIN.
	leakIDRe   = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)
	leakTimeRe = regexp.MustCompile(`\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?|\d{2}:\d{2}:\d{2}`)
	leakMaskRe = regexp.MustCompile(`\*{2,}\d{1,4}`)
)

// pinLeak reports the first line of a captured log buffer that carries the
// drop-off PIN or the full receiver phone. It exists because the naive
// strings.Contains(buf, pin) is wrong about 0.10% of runs: generatePin() is
// uniform over exactly 10,000 four-digit values, and a CORRECTLY redacted buffer
// legitimately contains digit runs — the tail of the phone mask (*********0000),
// the timestamp year (2026-…), and the parcel UUID. Release train 46442722994 was
// stranded that way: the gate reported red for a leak that had already been
// redacted, because the PIN happened to be 0000.
//
// So: drop the carriers that must be present, then require the secret to appear
// on its own. A PIN that is part of a longer number (an amount, a hex id) is not
// a leak; a PIN written out as a token — in a body, a query string, or bare — is.
func pinLeak(buf, pin, phone string) (string, bool) {
	for _, line := range strings.Split(buf, "\n") {
		hay := leakMaskRe.ReplaceAllString(
			leakTimeRe.ReplaceAllString(
				leakIDRe.ReplaceAllString(line, " "), " "), " ")
		if standsAlone(hay, pin) || standsAlone(hay, phone) {
			return line, true
		}
	}
	return "", false
}

// standsAlone reports whether secret occurs in hay without touching another
// alphanumeric byte on either side.
func standsAlone(hay, secret string) bool {
	if secret == "" {
		return false
	}
	alnum := func(b byte) bool {
		return b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
	}
	for from := 0; from <= len(hay); {
		j := strings.Index(hay[from:], secret)
		if j < 0 {
			return false
		}
		j += from
		leftOK := j == 0 || !alnum(hay[j-1])
		rightOK := j+len(secret) == len(hay) || !alnum(hay[j+len(secret)])
		if leftOK && rightOK {
			return true
		}
		from = j + 1
	}
	return false
}

// TestReceiverPinLogLeakDetectionIsNotADigitCollision is a pure test (no database)
// whose only job is to keep the security assertion honest in both directions: the
// real redacted log it was written against must read clean for EVERY value the
// generator can produce, and a line that genuinely prints the secret must not.
func TestReceiverPinLogLeakDetectionIsNotADigitCollision(t *testing.T) {
	// Verbatim from the failure this replaced: release train 46442722994, whose gate
	// went red at 15:15:38Z because of a substring collision, not a leak. The two
	// "[redacted]" markers are the product's own redact() output.
	incident := "2026-11-30 15:11:43 [transport] parcel 98cf39a9-9244-4332-beba-555052408f3f: receiver PIN SMS to *********0000 failed: termii: provider returned 400: {\"to\":\"[redacted]\",\"sms\":\"Paymax: a parcel is on its way to you. When the courier hands it over, give them this delivery PIN: [redacted]. Do not share it before you have the parcel.\"}\n" +
		"2026-11-30 15:11:43 [transport] parcel 98cf39a9-9244-4332-beba-555052408f3f: receiver PIN notice: no channel reached the receiver — the sender must pass the PIN on\n"

	for n := 0; n < 10000; n++ {
		pin := fmt.Sprintf("%04d", n)
		if line, ok := pinLeak(incident, pin, receiverPinTestPhone); ok {
			t.Fatalf("clean buffer flagged for PIN %s — the assertion is a digit collision, not a leak. line: %s", pin, line)
		}
	}

	leaks := []struct{ why, buf, pin, phone string }{
		{"provider error echoing the body", "2026-11-30 15:11:43 [transport] parcel 98cf: receiver PIN SMS to *********0000 failed: termii: 400 {\"sms\":\"give them this delivery PIN: 4721. Do not share it\"}", "4721", receiverPinTestPhone},
		{"bare assignment", "2026-11-30 15:11:43 [transport] audit pin=4721 actor=u", "4721", receiverPinTestPhone},
		{"whole line is the secret", "4721\n", "4721", receiverPinTestPhone},
		{"raw receiver phone", "2026-11-30 15:11:43 [transport] texting 2348000000000 now", "4721", receiverPinTestPhone},
		{"plus-prefixed phone", "2026-11-30 15:11:43 [transport] texting +2348000000000 now", "4721", receiverPinTestPhone},
	}
	for _, tc := range leaks {
		if _, ok := pinLeak(tc.buf, tc.pin, tc.phone); !ok {
			t.Errorf("%s: leak not detected in %q", tc.why, tc.buf)
		}
	}

	clean := []struct{ why, buf, pin, phone string }{
		{"PIN as a prefix of an amount", "2026-11-30 15:11:43 [transport] charge 472100 kobo", "4721", receiverPinTestPhone},
		{"PIN inside a parcel id", "2026-11-30 15:11:43 [transport] parcel 1f472139-9244-4332-beba-555052408f3f accepted", "4721", receiverPinTestPhone},
		{"PIN as the mask tail", "2026-11-30 15:11:43 [transport] SMS to *********4721 failed: no route", "4721", receiverPinTestPhone},
		{"PIN as the year", "2026-11-30 15:11:43 [transport] scheduled for 4721 days", "2026", receiverPinTestPhone},
		{"last 4 of a masked phone", "2026-11-30 15:11:43 [transport] SMS to *********0000 failed", "4721", receiverPinTestPhone},
	}
	for _, tc := range clean {
		if line, ok := pinLeak(tc.buf, tc.pin, tc.phone); ok {
			t.Errorf("%s: clean line flagged as a leak: %s", tc.why, line)
		}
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

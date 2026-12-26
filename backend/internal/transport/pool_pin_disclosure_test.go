package transport

// Guards for the handover-PIN disclosure rule, offline (audit rank 7 / F-5).
//
// Letting a commuter read their own seat code back is the fix; leaking somebody else's is
// the only way it can go badly wrong, and no money suite would notice — the rail is a read.
// Two invariants therefore get pinned here rather than left to a comment:
//
//   - No struct any pooling read serialises may expose a pin-shaped key, at any depth. The
//     credential travels as a sibling envelope key written by pool_handler.go, so a roster
//     stays PIN-free by construction and not by discipline.
//   - The lookup that decides WHO gets the code counts only PENDING and APPROVED rows, so a
//     withdrawn, declined or voided seat stops unlocking a PIN at the same moment it stops
//     being a seat.

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"spotlight/backend/internal/transport/pooling"
)

// credentialTokens are the words that mark a serialised field as a secret rather than a
// label. "token" is in the list because the pool invite's cleartext link is the other
// one-time credential this module mints, and only PoolInviteView.URL is allowed to carry it
// (it is named `url`, and only at creation).
var credentialTokens = map[string]bool{
	"pin": true, "otp": true, "passcode": true, "password": true, "secret": true, "token": true,
}

// keyTokens splits a JSON field name — camelCase, snake_case, or a mix of both — into
// lowercase words, so the check below is about meaning and not spelling: `HandoverPin`,
// `handover_pin` and `pin` all yield "pin".
func keyTokens(key string) []string {
	var out []string
	for _, part := range strings.FieldsFunc(key, func(r rune) bool {
		return r == '_' || r == '-' || r == '.' || r == ' '
	}) {
		var word []rune
		for i, r := range part {
			if i > 0 && r >= 'A' && r <= 'Z' {
				out = append(out, strings.ToLower(string(word)))
				word = word[:0]
			}
			word = append(word, r)
		}
		out = append(out, strings.ToLower(string(word)))
	}
	return out
}

func hasCredentialToken(key string) bool {
	for _, tok := range keyTokens(key) {
		if credentialTokens[tok] {
			return true
		}
	}
	return false
}

// walkForCredentials walks a wire type the way encoding/json would: exported fields only,
// the json tag as the client-visible name, `json:"-"` skipped, pointers/slices/maps/structs
// followed to their elements. `seen` stops the walk at a self-referential type.
func walkForCredentials(t *testing.T, typ reflect.Type, path string, seen map[reflect.Type]bool) {
	t.Helper()
	for k := typ.Kind(); k == reflect.Ptr || k == reflect.Slice || k == reflect.Array || k == reflect.Map; k = typ.Kind() {
		typ = typ.Elem()
	}
	if typ.Kind() != reflect.Struct || seen[typ] {
		return
	}
	seen[typ] = true
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		if f.PkgPath != "" {
			continue // unexported: json never sees it, so neither can a client
		}
		tag := strings.TrimSpace(f.Tag.Get("json"))
		if tag == "-" {
			continue
		}
		key := f.Name
		if tag != "" {
			key = strings.Split(tag, ",")[0]
		}
		if key != "" && hasCredentialToken(key) {
			t.Errorf("%s.%s serialises as %q: a pooling read must not carry a credential. "+
				"Give the value to its owner as the sibling key %q in pool_handler.go instead.",
				path, f.Name, key, keyHandoverPin)
		}
		walkForCredentials(t, f.Type, path+"."+f.Name, seen)
	}
}

// assertNoCredentialKeys serialises a read model and walks the JSON the client would parse.
// The reflection test below proves the Go structs; this proves the wire, so a field renamed
// into a shape the struct walk could still follow, or a map built by hand, fails too. The
// live-DB suite runs it on answers that only exist against a database.
func assertNoCredentialKeys(v any, what string) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("marshal %s: %w", what, err)
	}
	var doc any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return fmt.Errorf("re-read %s: %w", what, err)
	}
	return walkJSONCredentials(doc, what)
}

func walkJSONCredentials(v any, path string) error {
	switch node := v.(type) {
	case map[string]any:
		for k, child := range node {
			if hasCredentialToken(k) {
				return fmt.Errorf("%s: JSON key %q is a credential; a pooling read may not carry one", path, k)
			}
			if err := walkJSONCredentials(child, path+"."+k); err != nil {
				return err
			}
		}
	case []any:
		for i, child := range node {
			if err := walkJSONCredentials(child, fmt.Sprintf("%s[%d]", path, i)); err != nil {
				return err
			}
		}
	}
	return nil
}

func TestPoolingReadViewsExposeNoHandoverCredential(t *testing.T) {
	// Every type the pooling handlers hand to c.JSON. The request structs (PoolJoinRequest,
	// PoolConsentRequest, …) are deliberately absent: they RECEIVE a PIN from the client.
	for _, root := range []any{
		PoolView{},
		PoolQuoteView{},
		PoolParticipantView{},
		PoolInviteView{},
		PoolAdminRow{},
		PoolAdminDetailView{},
		PoolExceptionView{},
		PoolJournalEntryView{},
		PoolSettlementSummaryView{},
	} {
		walkForCredentials(t, reflect.TypeOf(root), reflect.TypeOf(root).Name(), map[reflect.Type]bool{})
	}

	// The sibling key is the whole delivery mechanism, so its spelling is part of the
	// contract; a rename must be a deliberate act in three places, not a typo in one.
	if keyHandoverPin != "handoverPin" {
		t.Fatalf("keyHandoverPin = %q, contracts/transport.openapi.yaml declares the response key", keyHandoverPin)
	}
}

func TestHandoverSeatLookupCoversOnlyActiveSeats(t *testing.T) {
	seat := func(state pooling.MemberState, pin *string) participantRow {
		return participantRow{ID: "m-1", RiderID: "r-1", State: state, Pin: pin}
	}
	code := "4913"

	// An active seat yields its own code, whichever of the two live states it is in.
	for _, state := range []pooling.MemberState{pooling.StatePending, pooling.StateApproved} {
		mine, ok := memberOf([]participantRow{seat(state, &code)}, "r-1")
		if !ok {
			t.Fatalf("memberOf lost a %s seat: a commuter in that state still has to board", state)
		}
		if got := derefStr(mine.Pin); got != code {
			t.Errorf("derefStr(%s seat Pin) = %q, want the stored code", state, got)
		}
	}

	// A finished relationship discloses nothing — and must not, because the row is still
	// readable on the pool for the record.
	for _, state := range []pooling.MemberState{pooling.StateDeclined, pooling.StateWithdrawn, pooling.StateVoided} {
		if _, ok := memberOf([]participantRow{seat(state, &code)}, "r-1"); ok {
			t.Errorf("memberOf matched a %s row: leaving a pool has to end the PIN disclosure too", state)
		}
		if containsRider([]participantRow{seat(state, &code)}, "r-1") {
			t.Errorf("containsRider admitted a %s row, so the read guard and the disclosure guard disagree", state)
		}
	}

	// Another rider's row is never the caller's own, however it is projected.
	if _, ok := memberOf([]participantRow{seat(pooling.StateApproved, &code)}, "r-2"); ok {
		t.Error("memberOf returned r-1's seat to r-2")
	}

	// The organiser's row exists and carries no code (pooling_service.go:1925-1930): the answer for
	// its owner is the empty string, which is what keeps `handoverPin` off the envelope rather
	// than emitting null — and derefStr must not panic on the NULL column.
	if mine, ok := memberOf([]participantRow{seat(pooling.StateApproved, nil)}, "r-1"); !ok {
		t.Error("memberOf lost the organiser's APPROVED row, which is a seat for admission purposes")
	} else if got := derefStr(mine.Pin); got != "" {
		t.Errorf("derefStr(nil Pin) = %q, want the empty string", got)
	}
}

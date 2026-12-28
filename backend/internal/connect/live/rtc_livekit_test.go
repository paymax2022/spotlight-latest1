package connectlive

// The Connect live session used to hand out an HMAC digest of a claim string — a
// credential no media server accepts. These tests pin the LiveKit-backed issuer to
// the same contract the rest of the app already relies on: a real join token, the
// room it is scoped to, the URL to connect to, and a permission set that comes from
// the participant's role and nothing else.

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"spotlight/backend/internal/integrations/livekit"
)

const (
	liveTestSession = "6f1e2b3a-7a3d-4b0e-9a51-0d0a9c1c2c33"
	liveTestUser    = "11111111-2222-3333-4444-555555555555"
	liveTestSecret  = "s3cr3t-s3cr3t-s3cr3t-s3cr3t-s3cr3t-0123" // >= 32 chars, LiveKit's minimum
)

func liveTestClient(t *testing.T) *livekit.Client {
	t.Helper()
	c, err := livekit.NewClient(livekit.Config{
		URL:       "wss://rtc.test.internal",
		APIKey:    "devkey",
		APISecret: liveTestSecret,
	})
	if err != nil {
		t.Fatalf("livekit.NewClient: %v", err)
	}
	return c
}

// signingRail is the real LiveKit token signer with the server API call taken out:
// it embeds *livekit.Client, so JoinToken and ClientURL are production code, and it
// overrides only CreateRoom, which would otherwise dial a host that does not exist
// in a unit test. Room provisioning as a behaviour is pinned by
// TestLiveKitIssuerCreatesTheRoomItGrants; the live-SFU harness exercises the real
// call. Splitting it this way keeps the grant assertions offline and still honest.
type signingRail struct{ *livekit.Client }

func (signingRail) CreateRoom(context.Context, string) error { return nil }

func liveTestIssuer(t *testing.T) RTCTokenIssuer {
	t.Helper()
	return NewLiveKitRTCIssuer(signingRail{liveTestClient(t)})
}

// liveTestClaims is the decoded LiveKit access-token payload: what the SFU will
// actually enforce for this participant.
type liveTestClaims struct {
	Identity string `json:"identity"`
	Name     string `json:"name"`
	Video    struct {
		Room           string `json:"room"`
		RoomJoin       bool   `json:"roomJoin"`
		CanPublish     *bool  `json:"canPublish"`
		CanSubscribe   *bool  `json:"canSubscribe"`
		CanPublishData *bool  `json:"canPublishData"`
		RoomAdmin      bool   `json:"roomAdmin"`
	} `json:"video"`
}

func decodeLiveToken(t *testing.T, jwt string) liveTestClaims {
	t.Helper()
	parts := strings.Split(jwt, ".")
	if len(parts) != 3 {
		t.Fatalf("token is not a JWT (got %d segments, want 3)", len(parts))
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode claims: %v", err)
	}
	var c liveTestClaims
	if err := json.Unmarshal(raw, &c); err != nil {
		t.Fatalf("unmarshal claims: %v", err)
	}
	return c
}

func TestLiveKitIssuerGivesTheHostAJoinableRoom(t *testing.T) {
	iss := liveTestIssuer(t)
	if iss == nil {
		t.Fatal("NewLiveKitRTCIssuer returned nil for a configured client")
	}
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue(host): %v", err)
	}
	if tok.Provider != "livekit" {
		t.Errorf("provider = %q, want livekit", tok.Provider)
	}
	if tok.URL != "wss://rtc.test.internal" {
		t.Errorf("url = %q, want the ws form of the configured server", tok.URL)
	}
	wantRoom := "live-connect-" + liveTestSession
	if tok.Channel != wantRoom {
		t.Errorf("channel = %q, want %q", tok.Channel, wantRoom)
	}
	if tok.Role != RoleHost {
		t.Errorf("role = %q, want %q", tok.Role, RoleHost)
	}
	if tok.ExpiresAt.IsZero() {
		t.Error("expires_at is zero; a client cannot tell when to re-issue")
	}
	claims := decodeLiveToken(t, tok.Token)
	if claims.Video.Room != wantRoom {
		t.Errorf("token is scoped to room %q, want %q", claims.Video.Room, wantRoom)
	}
	if claims.Identity != liveTestUser {
		t.Errorf("identity = %q, want %q", claims.Identity, liveTestUser)
	}
	if !claims.Video.RoomJoin {
		t.Error("roomJoin must be true — a host joins the broadcast")
	}
	if claims.Video.CanPublish == nil || !*claims.Video.CanPublish {
		t.Error("a host must be able to publish audio/video")
	}
	if claims.Video.CanSubscribe == nil || !*claims.Video.CanSubscribe {
		t.Error("a host must be able to subscribe")
	}
}

// TestLiveKitIssuerTokenIsSignedWithTheSharedSecret is the difference between a
// credential the SFU accepts and a string that only looks like one: the signature
// must be HMAC-SHA256 over `header.payload` keyed with LIVEKIT_API_SECRET, which is
// what livekit's own parser checks before it reads a single claim.
func TestLiveKitIssuerTokenIsSignedWithTheSharedSecret(t *testing.T) {
	tok, err := liveTestIssuer(t).Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue(host): %v", err)
	}
	parts := strings.Split(tok.Token, ".")
	if len(parts) != 3 {
		t.Fatalf("token is not a JWT (got %d segments, want 3)", len(parts))
	}
	mac := hmac.New(sha256.New, []byte(liveTestSecret))
	mac.Write([]byte(parts[0] + "." + parts[1]))
	if want := base64.RawURLEncoding.EncodeToString(mac.Sum(nil)); want != parts[2] {
		t.Error("signature does not verify against the shared secret — the SFU would reject this token")
	}
}

func TestLiveKitIssuerCoHostPublishes(t *testing.T) {
	iss := liveTestIssuer(t)
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleCohost)
	if err != nil {
		t.Fatalf("Issue(cohost): %v", err)
	}
	if c := decodeLiveToken(t, tok.Token); c.Video.CanPublish == nil || !*c.Video.CanPublish {
		t.Error("an accepted co-host is on camera: canPublish must be true")
	}
}

func TestLiveKitIssuerKeepsViewersFromPublishing(t *testing.T) {
	iss := liveTestIssuer(t)
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleViewer)
	if err != nil {
		t.Fatalf("Issue(viewer): %v", err)
	}
	c := decodeLiveToken(t, tok.Token)
	if c.Video.CanPublish == nil || *c.Video.CanPublish {
		t.Error("a viewer must not be able to publish — that is the whole audience hijacked")
	}
	if c.Video.CanSubscribe == nil || !*c.Video.CanSubscribe {
		t.Error("a viewer must be able to subscribe")
	}
	if c.Video.RoomAdmin {
		t.Error("a viewer must not hold room admin")
	}
}

func TestLiveKitIssuerRefusesAnUnknownRole(t *testing.T) {
	iss := liveTestIssuer(t)
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, "spectator")
	if !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("err = %v, want ErrInvalidInput", err)
	}
	if tok != nil {
		t.Fatal("an unknown role must not receive a token")
	}
}

func TestLiveKitIssuerRefusesANonUUIDSession(t *testing.T) {
	iss := liveTestIssuer(t)
	// The session id becomes part of the room name. Anything that is not a uuid
	// could steer the grant at another session's room.
	for _, bad := range []string{"", "  ", "../elsewhere", "live-connect-" + liveTestSession, "not-an-id"} {
		tok, err := iss.Issue(context.Background(), bad, liveTestUser, RoleHost)
		if !errors.Is(err, ErrInvalidInput) {
			t.Errorf("session %q: err = %v, want ErrInvalidInput", bad, err)
		}
		if tok != nil {
			t.Errorf("session %q: a token was minted for an unusable id", bad)
		}
	}
}

func TestNewLiveKitRTCIssuerIsNilWithoutAClient(t *testing.T) {
	// The service reads a nil issuer as "not configured" and answers 503. A typed-nil
	// interface here would instead panic on the first join attempt.
	if iss := NewLiveKitRTCIssuer(nil); iss != nil {
		t.Fatal("NewLiveKitRTCIssuer(nil) must be a nil RTCTokenIssuer so issuance fails closed")
	}
}

// recordingSFU is the seam the rail uses so the room lifecycle can be observed
// without a media server. infra/livekit/livekit.yaml runs with
// `auto_create: false` — deliberately, so a leaked participant token cannot
// conjure a room — which means the ONLY way a live room exists is that this
// package asked the server to create it.
type recordingSFU struct {
	created   []string
	deleted   []string
	joined    []livekit.JoinRequest
	failOn    string
	clientURL string
}

func (r *recordingSFU) ClientURL() string { return r.clientURL }

func (r *recordingSFU) CreateRoom(_ context.Context, name string) error {
	if r.failOn == name {
		return errors.New("sfu: cannot create room")
	}
	r.created = append(r.created, name)
	return nil
}

func (r *recordingSFU) DeleteRoom(_ context.Context, name string) error {
	r.deleted = append(r.deleted, name)
	return nil
}

func (r *recordingSFU) JoinToken(req livekit.JoinRequest) (livekit.Token, error) {
	r.joined = append(r.joined, req)
	return livekit.Token{JWT: "a.b.c", ExpiresAt: time.Now().Add(time.Minute)}, nil
}

func TestLiveKitIssuerCreatesTheRoomItGrants(t *testing.T) {
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal"}
	iss := NewLiveKitRTCIssuer(sfu)
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	want := "live-connect-" + liveTestSession
	if len(sfu.created) != 1 || sfu.created[0] != want {
		t.Fatalf("rooms created = %v, want exactly [%s] — with auto_create:false a token for an uncreated room is a dead end", sfu.created, want)
	}
	if len(sfu.joined) != 1 || sfu.joined[0].Room != want {
		t.Fatalf("join requests = %v, want one for %s", sfu.joined, want)
	}
	if tok.Channel != want {
		t.Errorf("channel = %q, want %q", tok.Channel, want)
	}
}

func TestLiveKitIssuerGivesNoTokenWhenTheRoomCannotBeCreated(t *testing.T) {
	want := "live-connect-" + liveTestSession
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal", failOn: want}
	tok, err := NewLiveKitRTCIssuer(sfu).Issue(context.Background(), liveTestSession, liveTestUser, RoleViewer)
	if err == nil {
		t.Fatal("a room the server refused to create must not hand out a token")
	}
	if tok != nil {
		t.Fatal("token must be nil when provisioning failed")
	}
	if len(sfu.joined) != 0 {
		t.Errorf("join token minted for a room that does not exist: %v", sfu.joined)
	}
}

func TestLiveKitIssuerCreatesTheRoomOncePerSession(t *testing.T) {
	// Two viewers of one broadcast share a room; CreateRoom is idempotent, but the
	// name must not drift between them or the audience splits across two rooms.
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal"}
	iss := NewLiveKitRTCIssuer(sfu)
	for _, u := range []string{"aaaaaaaa-0000-0000-0000-000000000001", "aaaaaaaa-0000-0000-0000-000000000002"} {
		if _, err := iss.Issue(context.Background(), liveTestSession, u, RoleViewer); err != nil {
			t.Fatalf("Issue(%s): %v", u, err)
		}
	}
	room := sfu.joined[0].Room
	for i, j := range sfu.joined {
		if j.Room != room {
			t.Fatalf("join %d used room %q, join 0 used %q", i, j.Room, room)
		}
	}
}

// TestLiveKitIssuerNamesTheRoomForTheClient pins the JSON contract a Connect
// live client reads. Every other LiveKit path in the app hands out the room
// under `room` — the free-call Ticket and the consult engine's RTC both do —
// so one client contract must work for all of them. The value must also be the
// room the token is scoped to: a name that only looks right is a client that
// connects to a room its grant does not cover.
func TestLiveKitIssuerNamesTheRoomForTheClient(t *testing.T) {
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal"}
	tok, err := NewLiveKitRTCIssuer(sfu).Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	raw, err := json.Marshal(tok)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	want := "live-connect-" + liveTestSession
	room, _ := body["room"].(string)
	if room != want {
		t.Fatalf("room = %q (body %s), want %q — every other LiveKit path names the room `room`", room, raw, want)
	}
}

// TestTheHMACIssuerNamesNoRoom keeps the legacy stub honest: it signs a claim
// and points at no media server, so it must not claim a room a client would
// try to join.
func TestTheHMACIssuerNamesNoRoom(t *testing.T) {
	iss := NewRTCIssuer(RTCConfig{AppID: "app", AppSecret: "secret", TokenTTL: time.Minute})
	if iss == nil {
		t.Fatal("NewRTCIssuer with a secret returned nil")
	}
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	raw, err := json.Marshal(tok)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if v, ok := body["room"]; ok {
		t.Fatalf("the HMAC stub names no media server, so it must not claim a room (got %v, body %s)", v, raw)
	}
}

// TestLiveKitIssuerClosesTheRoomItCreated pins the close side of the room
// lifecycle. The issuer is what created the room — with auto_create:false
// nothing else can — so it is also what must close it. A hosted project does
// not reliably reap an empty room, so an ended broadcast that left its room
// behind would keep a room alive on the shared project forever.
func TestLiveKitIssuerClosesTheRoomItCreated(t *testing.T) {
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal"}
	iss := NewLiveKitRTCIssuer(sfu)
	tok, err := iss.Issue(context.Background(), liveTestSession, liveTestUser, RoleHost)
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	closer, ok := iss.(RTCCloser)
	if !ok {
		t.Fatal("the LiveKit issuer must be able to close the room it created")
	}
	if err := closer.Close(context.Background(), liveTestSession); err != nil {
		t.Fatalf("Close: %v", err)
	}
	want := tok.Channel
	if len(sfu.deleted) != 1 || sfu.deleted[0] != want {
		t.Fatalf("rooms deleted = %v, want exactly [%s]", sfu.deleted, want)
	}
}

// TestLiveKitIssuerRefusesToCloseAnUnknownSession keeps the close side as
// careful as the open side: the session id is the only variable in the room
// name, so anything that is not a uuid must not become a room name.
func TestLiveKitIssuerRefusesToCloseAnUnknownSession(t *testing.T) {
	sfu := &recordingSFU{clientURL: "wss://rtc.test.internal"}
	closer, ok := NewLiveKitRTCIssuer(sfu).(RTCCloser)
	if !ok {
		t.Fatal("the LiveKit issuer must be able to close the room it created")
	}
	for _, bad := range []string{"", "  ", "../elsewhere", "not-an-id"} {
		if err := closer.Close(context.Background(), bad); err == nil {
			t.Errorf("session %q: closing an unusable id must be refused", bad)
		}
	}
	if len(sfu.deleted) != 0 {
		t.Errorf("rooms deleted = %v, want none for unusable ids", sfu.deleted)
	}
}

func TestServiceRefusesRTCWhenNoIssuer(t *testing.T) {
	s := NewService(nil, nil, nil)
	if _, err := s.IssueRTCToken(context.Background(), liveTestUser, liveTestSession); !errors.Is(err, ErrRTCUnconfig) {
		t.Fatalf("err = %v, want ErrRTCUnconfig", err)
	}
}

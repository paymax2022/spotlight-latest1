package calls

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"spotlight/backend/internal/integrations/livekit"
)

// fakeLiveKit records what the rail asked the SFU to do.
type fakeLiveKit struct {
	created    []string
	deleted    []string
	joinReqs   []livekit.JoinRequest
	createErr  error
	deleteErr  error
	joinErr    error
	clientURLs string
}

func (f *fakeLiveKit) ClientURL() string { return f.clientURLs }

func (f *fakeLiveKit) CreateRoom(_ context.Context, name string) error {
	f.created = append(f.created, name)
	return f.createErr
}

func (f *fakeLiveKit) DeleteRoom(_ context.Context, name string) error {
	f.deleted = append(f.deleted, name)
	return f.deleteErr
}

func (f *fakeLiveKit) JoinToken(req livekit.JoinRequest) (livekit.Token, error) {
	f.joinReqs = append(f.joinReqs, req)
	if f.joinErr != nil {
		return livekit.Token{}, f.joinErr
	}
	return livekit.Token{JWT: "jwt-" + req.Room + "-" + req.Identity, ExpiresAt: time.Now().Add(time.Minute)}, nil
}

const testRef = "6f1c9d2e-6a1b-4a6e-9d0f-2c1f0a7b4c33"

func TestOpenRefusesAnUnknownNamespace(t *testing.T) {
	svc := New(&fakeLiveKit{clientURLs: "wss://rtc.example.com"}, time.Minute)
	if _, err := svc.Open(context.Background(), Namespace("telemedicine"), testRef, "caller-1", RolePeer); !errors.Is(err, ErrInvalid) {
		t.Fatalf("want ErrInvalid, got %v", err)
	}
}

func TestOpenRefusesARefThatIsNotAUuid(t *testing.T) {
	svc := New(&fakeLiveKit{clientURLs: "wss://rtc.example.com"}, time.Minute)
	for _, ref := range []string{"", "not-a-uuid", "../../etc/passwd", "call-ride-x"} {
		if _, err := svc.Open(context.Background(), NamespaceRide, ref, "caller-1", RolePeer); !errors.Is(err, ErrInvalid) {
			t.Fatalf("ref %q: want ErrInvalid, got %v", ref, err)
		}
	}
}

func TestOpenFailsClosedWhenLiveKitIsNotConfigured(t *testing.T) {
	svc := New(nil, time.Minute)
	if _, err := svc.Open(context.Background(), NamespaceRide, testRef, "caller-1", RolePeer); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("want ErrUnavailable, got %v", err)
	}
	if err := svc.Close(context.Background(), NamespaceRide, testRef); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("close: want ErrUnavailable, got %v", err)
	}
}

func TestOpenProvisionsTheRoomAndMintsAToken(t *testing.T) {
	fk := &fakeLiveKit{clientURLs: "wss://rtc.example.com"}
	svc := New(fk, 90*time.Second)

	ticket, err := svc.Open(context.Background(), NamespaceRide, testRef, "caller-1", RolePeer)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	wantRoom := "call-ride-" + testRef
	if len(fk.created) != 1 || fk.created[0] != wantRoom {
		t.Fatalf("created rooms = %v, want [%s]", fk.created, wantRoom)
	}
	if len(fk.joinReqs) != 1 {
		t.Fatalf("join requests = %d, want 1", len(fk.joinReqs))
	}
	req := fk.joinReqs[0]
	if req.Room != wantRoom {
		t.Fatalf("token room = %q, want %q", req.Room, wantRoom)
	}
	if req.Identity != "caller-1" {
		t.Fatalf("token identity = %q, want caller-1", req.Identity)
	}
	if req.Role != livekit.RolePeer {
		t.Fatalf("token role = %q, want %q", req.Role, livekit.RolePeer)
	}
	if req.TTL != 90*time.Second {
		t.Fatalf("token ttl = %s, want 90s", req.TTL)
	}
	if ticket.Token == "" {
		t.Fatal("ticket carried no token")
	}
	if ticket.Provider != "livekit" {
		t.Fatalf("provider = %q, want livekit", ticket.Provider)
	}
	if ticket.URL != "wss://rtc.example.com" {
		t.Fatalf("url = %q", ticket.URL)
	}
	if ticket.Room != wantRoom {
		t.Fatalf("room = %q, want %q", ticket.Room, wantRoom)
	}
}

func TestOpenMapsTheOwnerRoleToRoomAdmin(t *testing.T) {
	fk := &fakeLiveKit{clientURLs: "wss://rtc.example.com"}
	svc := New(fk, time.Minute)
	if _, err := svc.Open(context.Background(), NamespaceFood, testRef, "caller-1", RoleOwner); err != nil {
		t.Fatalf("open: %v", err)
	}
	if fk.joinReqs[0].Role != livekit.RolePeerAdmin {
		t.Fatalf("role = %q, want %q", fk.joinReqs[0].Role, livekit.RolePeerAdmin)
	}
}

func TestOpenRefusesAnUnknownRole(t *testing.T) {
	svc := New(&fakeLiveKit{clientURLs: "wss://rtc.example.com"}, time.Minute)
	if _, err := svc.Open(context.Background(), NamespaceRide, testRef, "caller-1", Role("root")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("want ErrInvalid, got %v", err)
	}
}

func TestCloseDeletesTheRoom(t *testing.T) {
	fk := &fakeLiveKit{clientURLs: "wss://rtc.example.com"}
	svc := New(fk, time.Minute)
	if err := svc.Close(context.Background(), NamespaceConnect, testRef); err != nil {
		t.Fatalf("close: %v", err)
	}
	if len(fk.deleted) != 1 || fk.deleted[0] != "call-connect-"+testRef {
		t.Fatalf("deleted = %v", fk.deleted)
	}
}

func TestCloseIgnoresAnUnknownNamespace(t *testing.T) {
	fk := &fakeLiveKit{clientURLs: "wss://rtc.example.com"}
	svc := New(fk, time.Minute)
	if err := svc.Close(context.Background(), Namespace("nope"), testRef); !errors.Is(err, ErrInvalid) {
		t.Fatalf("want ErrInvalid, got %v", err)
	}
	if len(fk.deleted) != 0 {
		t.Fatalf("deleted = %v, want none", fk.deleted)
	}
}

func TestRoomNamesStayInsideTheCallNamespace(t *testing.T) {
	for _, ns := range []Namespace{NamespaceRide, NamespaceFood, NamespaceConnect, NamespacePharmacy, NamespaceLab} {
		name := roomName(ns, testRef)
		if !strings.HasPrefix(name, "call-") {
			t.Fatalf("room %q does not start with call-", name)
		}
		if !strings.HasPrefix(name, "call-"+string(ns)+"-") {
			t.Fatalf("room %q does not carry its namespace", name)
		}
	}
}

// TestEveryDeclaredNamespaceIsOpenable keeps the namespace list and the roomFor
// whitelist in step: a const added without whitelisting it would make that
// module's calls fail closed with ErrInvalid, which reads as a bad request to the
// client rather than a wiring bug.
func TestEveryDeclaredNamespaceIsOpenable(t *testing.T) {
	fk := &fakeLiveKit{clientURLs: "wss://rtc.example.com"}
	svc := New(fk, time.Minute)
	for _, ns := range []Namespace{NamespaceRide, NamespaceFood, NamespaceConnect, NamespacePharmacy, NamespaceLab} {
		ticket, err := svc.Open(context.Background(), ns, testRef, "caller-1", RolePeer)
		if err != nil {
			t.Fatalf("open %q: %v", ns, err)
		}
		if want := "call-" + string(ns) + "-" + testRef; ticket.Room != want {
			t.Fatalf("%q room = %q, want %q", ns, ticket.Room, want)
		}
	}
}

func TestValidateMode(t *testing.T) {
	for _, m := range []string{"", "voice", "video"} {
		if err := ValidateMode(m); err != nil {
			t.Errorf("ValidateMode(%q) = %v, want nil", m, err)
		}
	}
	for _, m := range []string{"hologram", "Voice", "chat", "audio"} {
		if err := ValidateMode(m); !errors.Is(err, ErrInvalid) {
			t.Errorf("ValidateMode(%q) = %v, want ErrInvalid", m, err)
		}
	}
}

package calls_test

// Live-SFU proof for the free call rail: for every product namespace, Open must
// provision a room the server actually reports, hand out a token LiveKit's own
// parser verifies with the right grant for the role, and Close must make the room
// go away. Skips unless LIVEKIT_TEST_URL / _API_KEY / _API_SECRET are set
// (internal/testsupport/livekit_sfu.go).

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/testsupport"
)

func TestLiveSFUOpensAndClosesARoomPerNamespace(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	svc := calls.New(sfu.Client, 0) // 0 = the package default TTL
	for _, ns := range []calls.Namespace{
		calls.NamespaceRide, calls.NamespaceFood, calls.NamespaceConnect,
		calls.NamespacePharmacy, calls.NamespaceLab,
	} {
		ref := uuid.NewString()
		room := "call-" + string(ns) + "-" + ref
		t.Run(string(ns), func(t *testing.T) {
			// Registered before anything can fail, so a red assertion never leaves a
			// room live on a shared server.
			t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), room) })
			caller := uuid.NewString()
			tk, err := svc.Open(context.Background(), ns, ref, caller, calls.RolePeer)
			if err != nil {
				t.Fatalf("Open(%s): %v", ns, err)
			}
			if tk.Provider != "livekit" {
				t.Errorf("provider = %q, want livekit", tk.Provider)
			}
			if tk.Room != room {
				t.Errorf("room = %q, want %q", tk.Room, room)
			}
			if tk.URL == "" {
				t.Error("url is empty; the client would have nothing to dial")
			}
			// The server itself must know the room: auto_create is off by design.
			sfu.RequireRoom(t, room)
			grants := sfu.Grants(t, tk.Token, room, caller)
			if grants.Video.CanPublish == nil || !*grants.Video.CanPublish {
				t.Error("a peer must publish — a two-party call where neither can speak is not a call")
			}
			if grants.Video.RoomAdmin {
				t.Error("a plain peer must not hold room admin")
			}

			// The owner of the interaction ends it for both sides.
			owner := uuid.NewString()
			host, err := svc.Open(context.Background(), ns, ref, owner, calls.RoleOwner)
			if err != nil {
				t.Fatalf("Open(%s, owner): %v", ns, err)
			}
			if !sfu.HasRoom(t, room) {
				t.Error("the second Open must reuse the room, not rename it")
			}
			if g := sfu.Grants(t, host.Token, room, owner); !g.Video.RoomAdmin {
				t.Error("an owner needs room admin to disconnect the room")
			}

			if err := svc.Close(context.Background(), ns, ref); err != nil {
				t.Fatalf("Close(%s): %v", ns, err)
			}
			sfu.RequireNoRoom(t, room)
		})
	}
}

func TestLiveSFURefusesANamespaceItDoesNotOwn(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	svc := calls.New(sfu.Client, 0)
	// telemedicine and vet are priced consult rooms and live in the consult engine;
	// the free rail must not be able to mint into their namespace.
	for _, ns := range []calls.Namespace{"telemedicine", "vet", ""} {
		if _, err := svc.Open(context.Background(), ns, uuid.NewString(), uuid.NewString(), calls.RolePeer); err == nil {
			t.Errorf("Open(%q) succeeded — the rail must refuse a namespace it does not own", ns)
		}
	}
}

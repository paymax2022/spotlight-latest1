package connectlive

// Live-SFU proof for a Connect live broadcast: the issuer must provision the room it
// names on the real server and mint a credential LiveKit's own parser accepts, with
// the host able to publish and a viewer able to watch but not to broadcast. Skips
// unless LIVEKIT_TEST_URL / _API_KEY / _API_SECRET are set.

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"spotlight/backend/internal/testsupport"
)

func TestLiveSFUIssuerProvisionsTheRoomItGrants(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	iss := NewLiveKitRTCIssuer(sfu.Client)
	if iss == nil {
		t.Fatal("nil issuer against a configured SFU")
	}
	session := uuid.NewString()
	room := "live-connect-" + session
	host := uuid.NewString()

	tok, err := iss.Issue(context.Background(), session, host, RoleHost)
	if err != nil {
		t.Fatalf("Issue(host): %v", err)
	}
	t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), room) })

	if g := sfu.Grants(t, tok.Token, room, host); g.Video.CanPublish == nil || !*g.Video.CanPublish {
		t.Error("the host of a live broadcast must publish")
	}

	viewer := uuid.NewString()
	vtok, err := iss.Issue(context.Background(), session, viewer, RoleViewer)
	if err != nil {
		t.Fatalf("Issue(viewer): %v", err)
	}
	if !sfu.HasRoom(t, room) {
		t.Error("the viewer was pointed at a room that is no longer live")
	}
	g := sfu.Grants(t, vtok.Token, room, viewer)
	if g.Video.CanPublish == nil || *g.Video.CanPublish {
		t.Error("a viewer may publish — that is the whole audience hijacked (an unset grant means allowed)")
	}
	if g.Video.RoomAdmin {
		t.Error("a viewer must not hold room admin")
	}
}

// TestLiveSFUIssuerClosesTheRoomItCreated proves the close side against the real
// server: the broadcast ends, the room is gone. A hosted project does not
// reliably reap an empty room, so the close is what keeps the shared project
// from filling up with the rooms of finished broadcasts.
func TestLiveSFUIssuerClosesTheRoomItCreated(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	iss := NewLiveKitRTCIssuer(sfu.Client)
	if iss == nil {
		t.Fatal("nil issuer against a configured SFU")
	}
	closer, ok := iss.(RTCCloser)
	if !ok {
		t.Fatal("the LiveKit issuer must be able to close the room it created")
	}
	session := uuid.NewString()
	room := "live-connect-" + session
	host := uuid.NewString()

	if _, err := iss.Issue(context.Background(), session, host, RoleHost); err != nil {
		t.Fatalf("Issue(host): %v", err)
	}
	t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), room) })
	sfu.RequireRoom(t, room)

	if err := closer.Close(context.Background(), session); err != nil {
		t.Fatalf("Close: %v", err)
	}
	sfu.RequireNoRoom(t, room)
}

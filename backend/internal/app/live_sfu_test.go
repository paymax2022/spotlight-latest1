package app

// Live-SFU proof for the two rails that carry paid media: the shared consult engine
// (telemedicine and veterinary) and academy live classes. Each must provision a room
// the real server reports and hand out a token LiveKit's own parser verifies, with the
// publish rights the product promises. Skips unless LIVEKIT_TEST_URL / _API_KEY /
// _API_SECRET are set.

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"

	"spotlight/backend/internal/health/consultengine"
	"spotlight/backend/internal/testsupport"
)

func TestLiveSFUConsultRailProvisionsAndGrants(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	rail := consultLiveKitRail{lk: sfu.Client, defaultTTL: time.Minute}
	for _, vertical := range []string{"tele", "vet"} {
		session := uuid.NewString()
		room := "consult-" + vertical + "-" + session
		t.Run(vertical, func(t *testing.T) {
			t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), room) })
			if err := rail.EnsureRoom(context.Background(), room); err != nil {
				t.Fatalf("EnsureRoom(%s): %v", room, err)
			}
			sfu.RequireRoom(t, room)

			patient := uuid.NewString()
			tok, err := rail.JoinToken(context.Background(), room, patient, consultengine.MediaPeer, time.Minute)
			if err != nil {
				t.Fatalf("JoinToken(peer): %v", err)
			}
			if g := sfu.Grants(t, tok, room, patient); g.Video.CanPublish == nil || !*g.Video.CanPublish {
				t.Error("a consult is a two-way call: the patient must be able to publish")
			}

			// The provider may end the call for both sides, so it needs room admin.
			provider := uuid.NewString()
			ptok, err := rail.JoinToken(context.Background(), room, provider, consultengine.MediaPeerAdmin, time.Minute)
			if err != nil {
				t.Fatalf("JoinToken(admin): %v", err)
			}
			if g := sfu.Grants(t, ptok, room, provider); !g.Video.RoomAdmin {
				t.Error("the provider needs room admin to disconnect the room")
			}

			if err := rail.CloseRoom(context.Background(), room); err != nil {
				t.Fatalf("CloseRoom: %v", err)
			}
			sfu.RequireNoRoom(t, room)
		})
	}
}

func TestLiveSFUAcademyRailProvisionsAndGrants(t *testing.T) {
	sfu := testsupport.NewLiveSFU(t)
	rail := academyLiveKitRail{lk: sfu.Client}
	session := uuid.NewString()
	room := academyRoomPrefix + session
	t.Cleanup(func() { _ = sfu.Client.DeleteRoom(context.Background(), room) })

	ref, err := rail.CreateRoom(context.Background(), session)
	if err != nil {
		t.Fatalf("CreateRoom: %v", err)
	}
	if ref != room {
		t.Fatalf("room ref = %q, want %q", ref, room)
	}
	sfu.RequireRoom(t, room)

	teacher := uuid.NewString()
	host, err := rail.Token(context.Background(), ref, teacher, "host")
	if err != nil {
		t.Fatalf("Token(host): %v", err)
	}
	if g := sfu.Grants(t, host, room, teacher); g.Video.CanPublish == nil || !*g.Video.CanPublish {
		t.Error("the teacher must publish audio and video")
	}

	learner := uuid.NewString()
	guest, err := rail.Token(context.Background(), ref, learner, "attendee")
	if err != nil {
		t.Fatalf("Token(attendee): %v", err)
	}
	if g := sfu.Grants(t, guest, room, learner); g.Video.CanPublish == nil || *g.Video.CanPublish {
		t.Error("an attendee may publish — a live class would let the audience interrupt the teacher (an unset grant means allowed)")
	}
}

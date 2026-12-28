package testsupport

// The live harness talks to a real LiveKit server over the internet. A hosted
// project answers ListRooms from a replicated index and sometimes misses the
// client's 5s deadline: measured against LiveKit Cloud, one request timed out
// and the very next call on the same server answered. A single slow answer
// must not be read as "the server is unreachable" — that red would say the
// media path is broken when it is only the network's turn.

import (
	"context"
	"errors"
	"testing"
	"time"

	"spotlight/backend/internal/integrations/livekit"
)

// The server is remote. A listing that times out says the network had a bad
// minute, not that the room is gone — and the room question is the one the
// harness exists to answer. The wait must survive a slow answer and only report
// what it actually observed.

func TestWaitForRoomToleratesASlowAnswer(t *testing.T) {
	calls := 0
	names, err := waitForRoom(time.Now().Add(time.Second), "call-ride-1", true, func() ([]string, error) {
		calls++
		if calls == 1 {
			return nil, errors.New("context deadline exceeded")
		}
		return []string{"call-ride-1"}, nil
	})
	if err != nil {
		t.Fatalf("one slow answer must not fail the wait: %v", err)
	}
	if len(names) != 1 || names[0] != "call-ride-1" {
		t.Fatalf("rooms = %v, want the room the server reports", names)
	}
	if calls < 2 {
		t.Errorf("calls = %d, want the listing to be retried", calls)
	}
}

func TestWaitForRoomReportsTheLastError(t *testing.T) {
	_, err := waitForRoom(time.Now().Add(50*time.Millisecond), "call-ride-1", true, func() ([]string, error) {
		return nil, errors.New("context deadline exceeded")
	})
	if err == nil {
		t.Fatal("a server that never answers must be reported, not waited out silently")
	}
}

func TestWaitForRoomReportsAMissingRoom(t *testing.T) {
	names, err := waitForRoom(time.Now().Add(30*time.Millisecond), "call-ride-1", true, func() ([]string, error) {
		return []string{"call-other-1"}, nil
	})
	if err != nil {
		t.Fatalf("a room that is simply not there is not a transport error: %v", err)
	}
	if len(names) != 1 || names[0] != "call-other-1" {
		t.Fatalf("rooms = %v, want the list the server actually gave", names)
	}
}

func TestProbeReachableRetriesASlowAnswer(t *testing.T) {
	calls := 0
	h, err := probeReachable(context.Background(), func(context.Context) livekit.Health {
		calls++
		if calls == 1 {
			return livekit.Health{Host: "rtc.test", Error: "context deadline exceeded"}
		}
		return livekit.Health{Host: "rtc.test", Reachable: true, Rooms: 2}
	}, 3, time.Millisecond)
	if err != nil {
		t.Fatalf("probeReachable: %v", err)
	}
	if !h.Reachable {
		t.Error("a server that answers on the second attempt is reachable")
	}
	if calls != 2 {
		t.Errorf("calls = %d, want 2 (one timeout, then one answer)", calls)
	}
}

func TestProbeReachableGivesUpAfterTheLastAttempt(t *testing.T) {
	calls := 0
	_, err := probeReachable(context.Background(), func(context.Context) livekit.Health {
		calls++
		return livekit.Health{Host: "rtc.test", Error: "connection refused"}
	}, 3, time.Millisecond)
	if err == nil {
		t.Fatal("a server that never answers must be reported as unreachable")
	}
	if calls != 3 {
		t.Errorf("calls = %d, want 3 (every attempt used)", calls)
	}
}

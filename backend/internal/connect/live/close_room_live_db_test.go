package connectlive

// Live-DB proof that a Connect live broadcast takes its media room with it when
// it ends. The issuer creates the room when it hands out the first join token
// (infra/livekit runs with auto_create:false, so nothing else can), and a hosted
// project does not reliably reap an empty room — the host ending the broadcast
// is the only event that closes it. Skips unless TEST_DATABASE_URL is set.

import (
	"context"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/testsupport"
)

type noopAuditor struct{}

func (noopAuditor) WriteAudit(context.Context, string, string, string, string, map[string]any) error {
	return nil
}

// closingIssuer is a stand-in for the LiveKit issuer: it hands out a token and
// records the rooms it was asked to close.
type closingIssuer struct {
	closed []string
}

func (c *closingIssuer) Issue(_ context.Context, sessionID, userID, role string) (*RTCToken, error) {
	return &RTCToken{SessionID: sessionID, UserID: userID, Role: role}, nil
}

func (c *closingIssuer) Close(_ context.Context, sessionID string) error {
	c.closed = append(c.closed, sessionID)
	return nil
}

func TestLiveDB_EndingABroadcastClosesItsRoom(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("no TEST_DATABASE_URL")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect to TEST_DATABASE_URL: %v", err)
	}
	t.Cleanup(pool.Close)

	issuer := &closingIssuer{}
	svc := NewService(NewRepository(pool), noopAuditor{}, issuer)
	host := uuid.NewString()
	if _, err := pool.Exec(ctx, `INSERT INTO auth.users (id,email) VALUES ($1,$2)`, host, host+"@seed.test"); err != nil {
		t.Fatalf("seed host: %v", err)
	}
	testsupport.CleanupUser(t, pool, host)

	sess, err := svc.CreateSession(ctx, host, CreateSessionInput{Title: "livekit close probe"})
	if err != nil {
		t.Fatalf("CreateSession: %v", err)
	}
	t.Cleanup(func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM connect_live_sessions WHERE id=$1`, sess.ID)
	})
	if _, err := svc.Start(ctx, host, sess.ID); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if _, err := svc.End(ctx, host, sess.ID); err != nil {
		t.Fatalf("End: %v", err)
	}
	if len(issuer.closed) != 1 || issuer.closed[0] != sess.ID {
		t.Fatalf("rooms closed = %v, want exactly [%s] — an ended broadcast must not leave its room alive", issuer.closed, sess.ID)
	}
}

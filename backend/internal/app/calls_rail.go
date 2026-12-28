package app

// The free voice/video call rail used by ride, food, connect, pharmacy and lab.
//
// internal/calls gives a module a real room WITHOUT the paid consult engine: no
// price, no escrow, no health audit. Telemedicine and vet deliberately stay on
// that engine (the rail refuses their namespace), so this is the second of the two
// LiveKit consumers and both fail closed the same way.
//
// Every register function calls this with the cfg it already has, the same way each
// of them already builds its own ledger/escrow/transport rails from cfg. The
// LiveKit client is a stateless signer over the same credentials — NewClient opens
// no connection — so an instance per module costs nothing at boot.

import (
	"log"
	"time"

	"spotlight/backend/internal/calls"
	"spotlight/backend/internal/config"
	"spotlight/backend/internal/integrations/livekit"
)

// callRailFor returns the call rail, or nil when live calls must fail closed.
// A nil rail is the working answer, not a broken one: every module's OpenCall
// checks it first and answers 503 "live calls are not available" instead of
// handing out a token for a server this deployment cannot reach. Unusable
// credentials are logged loudly and also return nil, matching registerLiveKit.
func callRailFor(cfg config.Config) *calls.Service {
	c := liveKitClientFor(cfg)
	if c == nil {
		return nil
	}
	return calls.New(c, time.Duration(cfg.LiveKitTokenTTLSeconds)*time.Second)
}

// liveKitClientFor returns the LiveKit client for a consumer that needs the SFU
// directly rather than through the 1:1 call rail — today that is Connect's live
// rooms, whose participant roles (host / co-host / viewer) are not the rail's
// peer / owner pair. nil means "no media server in this deployment", and every
// consumer turns that into a fail-closed 503. NewClient opens no connection, so
// building one per module costs nothing at boot.
func liveKitClientFor(cfg config.Config) *livekit.Client {
	if !cfg.FeatureLiveKitEnabled {
		return nil
	}
	c, err := livekit.NewClient(livekit.Config{
		URL: cfg.LiveKitURL, APIKey: cfg.LiveKitAPIKey, APISecret: cfg.LiveKitAPISecret,
		TokenTTL: time.Duration(cfg.LiveKitTokenTTLSeconds) * time.Second,
	})
	if err != nil {
		log.Printf("[livekit][ALERT] FEATURE_LIVEKIT_ENABLED is on but no client was built: %v", err)
		return nil
	}
	return c
}

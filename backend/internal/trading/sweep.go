package trading

import "spotlight/backend/internal/trading/kyc"

// bypassSweepInterval is how often the trading mount asks the Module-KYC service to close bypass
// boxes that have run out (§16B.1). Production gets kyc.BypassSweepInterval; it is a var rather
// than a literal so the live-DB suite can watch a real pass happen at the mount instead of waiting
// out the shipped cadence, and Register reads it at mount time.
var bypassSweepInterval = kyc.BypassSweepInterval

export type ContestStatus =
  | 'UPCOMING'
  | 'LIVE'
  | 'PAUSED'
  | 'CLOSED'
  | 'RESULTS_PUBLISHED';

export type ContestantStatus =
  | 'PENDING'
  | 'ACTIVE'
  | 'ELIMINATED'
  | 'QUALIFIED'
  | 'DISQUALIFIED'
  | 'WINNER'
  | 'RUNNER_UP'
  | 'HIDDEN';

export type VoteType = 'FREE' | 'PAID';

export type VoteTransactionStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCESSFUL'
  | 'FAILED'
  | 'REFUNDED'
  | 'REVERSED';

export interface Contest {
  id: string;
  title: string;
  description?: string;
  category: string;
  status: ContestStatus;
  bannerImage?: string;
  /** Contest logo (admin-uploaded), drawn over the banner. */
  logoImage?: string;
  contestantCount: number;
  /**
   * Total votes for the contest. May be `null` when the admin has hidden vote
   * counts for this contest/phase (`showVoteCount === false`).
   */
  totalVotes: number | null;
  /** Sum of likeCount across the contest's roster. Derived client-side, same as contestantCount/totalVotes. */
  totalLikes?: number;
  /** Sum of shareCount across the contest's roster. */
  totalShares?: number;
  startsAt?: string;
  endsAt?: string;
  freeVotesPerDay: number;
  paidVotingEnabled: boolean;
  sponsorName?: string;
  sponsorLogo?: string;
  prizes?: string[];
  /** Contest-specific voting rules/policies, shown above the platform defaults. */
  rulesText?: string;
  /**
   * Admin visibility flags. All default to `true` when undefined so existing
   * contests are unaffected. Resolve with `resolveContestVisibility`.
   */
  /** When false, hide ALL vote-count numbers for this contest. */
  showVoteCount?: boolean;
  /** When false, hide the leaderboard surface entirely. */
  showLeaderboard?: boolean;
  /** When false, hide rank/position badges. */
  showRank?: boolean;
  /** Optional label (e.g. "Auditions") explaining why something is hidden. */
  activePhaseLabel?: string | null;
}

export interface Contestant {
  id: string;
  contestId: string;
  name: string;
  stageName?: string;
  category?: string;
  state?: string;
  /**
   * Locality below the state, from the state-of-origin cascade the applicant
   * answered (migration 20272000000000). Both are optional twice over: a contestant
   * may leave either level blank, and a backend deployed before that migration
   * doesn't send the keys at all. Locality filters and displays — it never gates
   * entry or voting — so an absent value costs a card a word, not a submission.
   */
  lga?: string;
  village?: string;
  photo?: string;
  /**
   * The contestant's optional uploaded video profile, resolved by the API to
   * frontend-web's reader address (`/api/v1/contestants/<id>/video`) exactly the
   * way `photo` is the photo reader — the plane that holds the bytes decides, and
   * that reader is the only surface that answers a player's Range requests.
   *
   * Empty on the wire when the applicant skipped the upload, and also when the
   * stored value is one this app cannot serve, so an absent `videoUrl` means
   * "no player", never "broken player". Render on this URL alone, as with
   * `songUrl` below.
   */
  videoUrl?: string;
  mediaUrl?: string;
  /**
   * The Open Mic track this artist handed in, when the server considers it
   * publicly playable. `songUrl` is the reader URL and is the permission signal:
   * the Go roster only fills it for rows whose status is in
   * PUBLICLY_PLAYABLE_SONG_STATUSES, so a `draft` upload or a moderated entry
   * arrives with no URL at all. Render the player on the URL, never on the
   * status. `songStatus` is the server's word on the stage, for a caption only.
   */
  songUrl?: string;
  songStatus?: string;
  rank: number;
  /**
   * Contestant vote count. May be `null` when vote counts are hidden for the
   * contest (`showVoteCount === false`).
   */
  votes: number | null;
  bio?: string;
  isVerified?: boolean;
  status: ContestantStatus;
  votesNeededToNextRank?: number;
  movement?: 'UP' | 'DOWN' | 'SAME';
  likeCount?: number;
  likedByMe?: boolean;
  shareCount?: number;
}

export interface VotePackage {
  id: string;
  votes: number;
  amount: number;
  currency: 'NGN';
  label?: string;
  bonusVotes?: number;
  isPopular?: boolean;
  isBestValue?: boolean;
}

export interface VoteTransaction {
  id: string;
  contestId: string;
  contestantId: string;
  contestantName?: string;
  /** Signed by the server at read time; empty when the photo cannot be rendered. */
  contestantPhoto?: string;
  contestTitle?: string;
  voteType: VoteType;
  votes: number;
  amount?: number;
  currency?: 'NGN';
  status: VoteTransactionStatus;
  reference: string;
  createdAt: string;
}

export interface FreeVoteAllocation {
  total: number;
  used: number;
  remaining: number;
  resetsAt: string;
}

/**
 * Direction of a contestant's rank movement as reported by the leaderboard
 * endpoint. The API emits lowercase `rankChange` ('up' | 'down' | 'same').
 */
export type RankChange = 'up' | 'down' | 'same';

export interface LeaderboardEntry {
  rank: number;
  contestant: Contestant;
  previousRank?: number;
  movement?: 'UP' | 'DOWN' | 'SAME';
  /** Raw trend signal from the endpoint. Preferred source for trend arrows. */
  rankChange?: RankChange;
}

/**
 * Leaderboard payload that also carries whether the admin has hidden the board.
 * When `hidden` is true, `entries` is empty and `reason` may explain why.
 */
export interface LeaderboardState {
  hidden: boolean;
  reason?: string | null;
  entries: LeaderboardEntry[];
}

export interface VotingNotification {
  id: string;
  type:
    | 'FREE_VOTES_RESET'
    | 'VOTING_LIVE'
    | 'CONTEST_ENDING'
    | 'RANK_CHANGED'
    | 'VOTE_SUCCESS'
    | 'PAYMENT_FAILED'
    | 'RESULTS_PUBLISHED';
  title: string;
  message: string;
  contestId?: string;
  contestantId?: string;
  createdAt: string;
  read: boolean;
}

export interface VoteFreePayload {
  contestantId: string;
  contestId: string;
  votes: number;
  idempotencyKey: string;
}

export interface VotePaidInitiatePayload {
  contestantId: string;
  contestId: string;
  packageId?: string;
  /** Sent as `customVoteQuantity` when no packageId is supplied. */
  votes: number;
  amount: number;
  paymentMethod: PaymentMethod;
  /** Required by the backend; sourced from the authenticated user's profile. */
  voterEmail: string;
  voterName: string;
  idempotencyKey: string;
}

export type PaymentMethod = 'WALLET' | 'CARD' | 'BANK_TRANSFER' | 'USSD';

export interface VotePaidInitiateResult {
  /** Backend transaction id used for verification. */
  transactionId: string;
  /** Paystack payment reference used for verification. */
  reference: string;
  /** Paystack-hosted checkout URL (opened for non-wallet methods). */
  authorizationUrl?: string;
  amountExpected?: number;
  votesToCredit?: number;
  bonusVotes?: number;
  status: VoteTransactionStatus;
}

export interface VotePaidVerifyResult {
  status: VoteTransactionStatus;
  votes?: number;
  newTotalVotes?: number;
  receiptNumber?: string | null;
}

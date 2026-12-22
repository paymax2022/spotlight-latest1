import { notFound } from 'next/navigation';
import Link from 'next/link';
import { getContestBySlug, getLeaderboard } from '@/src/server/openmic/persistence';
import { slugifyArtist } from '@/src/features/openmic/workflow';
import { clientStandings, standingsSwitches } from '@/src/features/openmic/standings-visibility';
import OpenMicArtistVotingCard from '@/components/openmic/OpenMicArtistVotingCard';
import { newSsrReadDeadline } from '@/lib/supabase/readDeadline';

export const dynamic = 'force-dynamic';

export default async function OpenMicArtistVotingPage({
  params,
}: {
  params: Promise<{ slug: string; artistSlug: string }>;
}) {
  const { slug, artistSlug } = await params;
  // 19.88 s on the dead staging database (2026-12-20). This is the page a share link opens, so a
  // blip must not become a 404 that tells the artist their own link is wrong.
  const deadlineAt = newSsrReadDeadline();
  const contest = await getContestBySlug(slug, { deadlineAt });
  if (!contest) notFound();

  const entries = await getLeaderboard(contest.id, { deadlineAt });
  const entry = entries.find((e) => slugifyArtist(e.stageName) === artistSlug);
  if (!entry) notFound();

  const sorted = [...entries].sort((a, b) => b.voteCount - a.voteCount);
  const rank = sorted.findIndex((e) => e.id === entry.id) + 1;
  const totalVotes = entries.reduce((s, e) => s + e.voteCount, 0);
  const { showLeaderboard, showVoteCounts } = standingsSwitches(contest.votingConfig);
  // The card is a client component, so its props land in the served HTML.
  // Anything the switches hide has to be absent from them, not just unrendered.
  const standingsProps = clientStandings(
    { showLeaderboard, showVoteCounts },
    { voteCount: entry.voteCount, totalVotes, rank },
  );

  // Nearby entries for "also vote for" section
  const others = sorted.filter((e) => e.id !== entry.id).slice(0, 3);

  return (
    <section
      style={{ background: 'linear-gradient(160deg,#0d0d1a 0%,#14102b 60%,#0d0d1a 100%)', minHeight: '80vh', paddingTop: 0 }}
    >
      {/* Contest banner */}
      <div style={{ background: 'linear-gradient(90deg,#f59e0b,#d97706)', padding: '8px 24px', textAlign: 'center' }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 13, color: '#000' }}>
          🎤 {contest.title} — Voting is LIVE
        </p>
      </div>

      <div className="container" style={{ paddingTop: 40, paddingBottom: 60 }}>
        <div className="row justify-content-center">
          <div className="col-12 col-md-8 col-lg-6">

            {/* Main voting card */}
            <OpenMicArtistVotingCard
              contestId={contest.id}
              contestSlug={contest.slug}
              entry={{
                id: entry.id,
                stageName: entry.stageName,
                songTitle: entry.songTitle,
                songUrl: entry.songUrl,
                voteCount: standingsProps.voteCount,
                status: entry.status,
              }}
              rank={standingsProps.rank}
              totalVotes={standingsProps.totalVotes}
              votePriceNgn={contest.votingConfig.votePrice}
              freeVoting={contest.votingConfig.freeVoting}
              paidVoting={contest.votingConfig.paidVoting}
              showVoteCounts={showVoteCounts}
              showLeaderboard={showLeaderboard}
            />

            {/* Back to the standings — a hand-off here would refute the card's own
                silence while the leaderboard is private. */}
            {showLeaderboard && (
              <div style={{ textAlign: 'center', marginTop: 20 }}>
                <Link
                  href={`/open-mic/${contest.slug}/entries`}
                  style={{ color: 'rgba(255,255,255,0.45)', fontSize: 13, textDecoration: 'none' }}
                >
                  ← View all entries &amp; leaderboard
                </Link>
              </div>
            )}
          </div>

          {/* Others to vote for */}
          {showLeaderboard && others.length > 0 && (
            <div className="col-12 mt-5">
              <h5 style={{ color: 'rgba(255,255,255,0.4)', fontWeight: 600, fontSize: 13, textAlign: 'center', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: 16 }}>
                Also support these artists
              </h5>
              <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
                {others.map((o, i) => (
                  <Link
                    key={o.id}
                    href={`/open-mic/${contest.slug}/entry/${slugifyArtist(o.stageName)}`}
                    style={{
                      background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)',
                      borderRadius: 12, padding: '12px 20px', textDecoration: 'none',
                      display: 'flex', alignItems: 'center', gap: 10, minWidth: 180,
                    }}
                  >
                    <span style={{
                      width: 24, height: 24, borderRadius: '50%',
                      background: i === 0 ? '#f59e0b' : 'rgba(255,255,255,0.1)',
                      color: i === 0 ? '#000' : 'rgba(255,255,255,0.5)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontWeight: 800, fontSize: 11, flexShrink: 0,
                    }}>#{i + 1}</span>
                    <div>
                      <p style={{ color: '#e2e8f0', fontWeight: 700, fontSize: 13, marginBottom: 1 }}>{o.stageName}</p>
                      {showVoteCounts && (
                        <p style={{ color: 'rgba(255,255,255,0.4)', fontSize: 11, marginBottom: 0 }}>{o.voteCount.toLocaleString()} votes</p>
                      )}
                    </div>
                  </Link>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

import { notFound } from 'next/navigation';
import OpenMicEntryForm from '@/components/openmic/OpenMicEntryForm';
import { getContestBySlug } from '@/src/server/openmic/persistence';
import { readHandinRecord } from '@/src/server/openmic/handin-record';
import OpenMicProgressTracker from '@/components/openmic/OpenMicProgressTracker';
import OpenMicAuthGate from '@/components/openmic/OpenMicAuthGate';
import { newSsrReadDeadline } from '@/lib/supabase/readDeadline';

export const dynamic = 'force-dynamic';

export default async function OpenMicContestEntryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Signed-in path only (anonymous gets the 307), but the same unbounded read: one deadline for
  // the contest lookup and the hand-in record below it.
  const deadlineAt = newSsrReadDeadline();
  const contest = await getContestBySlug(slug, { deadlineAt });
  if (!contest) notFound();
  // What this artist already answered, so the form confirms it instead of asking
  // again. Never required: an empty record leaves every question on screen.
  const handinRecord = await readHandinRecord(contest.slug, { deadlineAt });

  return (
    <section className="about-section section-padding fix bg-cover" style={{ backgroundImage: 'url("/assets/img/service/service-bg-2.jpg")' }}>
      <div className="container">
        <div className="mb-4">
          <h1>Enter {contest.title}</h1>
          <p>
            Download/access the official beat, record your finished song, and submit before the deadline.
          </p>
          <div className="mt-3">
            <OpenMicProgressTracker currentStep={4} />
          </div>
        </div>

        <section className="glass-card rounded-md p-4">
          <OpenMicAuthGate nextPath={`/open-mic/${contest.slug}/enter`}>
            <OpenMicEntryForm
              contestSlug={contest.slug}
              contestTitle={contest.title}
              beatAvailable={Boolean(contest.beat)}
              beatRequiresPaidEntry={contest.beat?.requiresPaidEntryForDownload === true}
              inheritance={handinRecord.inheritance}
              accountEmail={handinRecord.accountEmail}
            />
          </OpenMicAuthGate>
        </section>
      </div>
    </section>
  );
}

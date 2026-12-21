import { notFound, redirect } from 'next/navigation';
import { getContestBySlug } from '@/src/server/openmic/persistence';
import { readHandinRecord } from '@/src/server/openmic/handin-record';
import { getActiveOpenMicEdition } from '@/src/features/openmic/active-edition';
import OpenMicEntryForm from '@/components/openmic/OpenMicEntryForm';
import OpenMicProgressTracker from '@/components/openmic/OpenMicProgressTracker';
import OpenMicAuthGate from '@/components/openmic/OpenMicAuthGate';
import Link from 'next/link';
import { newSsrReadDeadline } from '@/lib/supabase/readDeadline';

export const dynamic = 'force-dynamic';

export default async function OpenMicApplyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  // Anonymous visitors reach the auth redirect before any read (307 in 0.37 s), so this route was
  // never in the census; a signed-in artist on the dead database paid the full upstream wait.
  const deadlineAt = newSsrReadDeadline();
  let contest = await getContestBySlug(slug, { deadlineAt });
  if (!contest) {
    const fallback = await getActiveOpenMicEdition({ deadlineAt });
    if (fallback) {
      redirect(`/open-mic/${fallback.slug}/apply`);
    }
    notFound();
  }
  // What this artist already answered, so the form confirms it instead of asking
  // again. Never required: an empty record leaves every question on screen.
  const handinRecord = await readHandinRecord(contest.slug, { deadlineAt });

  return (
    <section
      className="about-section section-padding fix bg-cover"
      style={{ backgroundImage: 'url("/assets/img/service/service-bg-2.jpg")' }}
    >
      <div className="container">
        <div className="service-details-wrapper">
          <div className="row g-4">
            <div className="col-12 col-lg-4 order-2 order-md-1">
              <div className="single-sidebar-widget">
                <div className="wid-title">
                  <h3>Application Journey</h3>
                </div>
                <div className="opening-category">
                  <ul>
                    <li><i className="fa-regular fa-circle-check" />Authenticate through central Open Mic login.</li>
                    <li><i className="fa-regular fa-circle-check" />Access/download the official beat first.</li>
                    <li><i className="fa-regular fa-circle-check" />Record your final song with your own lyrics/vocals.</li>
                    <li><i className="fa-regular fa-circle-check" />Complete the wizard and submit song details.</li>
                  </ul>
                </div>
              </div>
            </div>

            <div className="col-12 col-lg-8 order-1 order-md-2">
              <div className="service-details-items">
                <div className="details-content">
                  <h3>Apply: {contest.title}</h3>
                  <p className="mt-3">
                    This page follows the official flow: auth first, beat download second, and final song submission last.
                  </p>
                  <div className="mt-4 d-flex flex-wrap gap-2">
                    <Link href={`/open-mic/${contest.slug}`} className="theme-btn style-2">
                      View Contest Details
                      <i className="fa-solid fa-arrow-right-long" />
                    </Link>
                  </div>
                  <div className="mt-4">
                    <OpenMicProgressTracker currentStep={2} />
                  </div>
                  <div className="glass-card rounded-md p-4 mt-4" id="beat-step">
                    <OpenMicAuthGate nextPath={`/open-mic/${contest.slug}/apply`}>
                      <OpenMicEntryForm
                        contestSlug={contest.slug}
                        contestTitle={contest.title}
                        beatAvailable={Boolean(contest.beat)}
                        beatRequiresPaidEntry={contest.beat?.requiresPaidEntryForDownload === true}
                        inheritance={handinRecord.inheritance}
                        accountEmail={handinRecord.accountEmail}
                      />
                    </OpenMicAuthGate>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

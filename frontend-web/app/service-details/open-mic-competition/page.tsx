import OpenMicCompetitionView from '@/components/openmic/competition/OpenMicCompetitionView';
import { loadOpenMicEditionSteps } from '@/src/features/openmic/active-edition';
import { newSsrReadDeadline } from '@/lib/supabase/readDeadline';
import './open-mic.css';

export const dynamic = 'force-dynamic';

/**
 * Server read, client shell: the five steps carry live edition state (beat,
 * windows, standings) that has to come from Supabase, while the page keeps the
 * hash-opened accordions, the lounge dialog and the carousel exactly as they
 * were. Metadata stays in layout.tsx.
 */
export default async function OpenMicCompetitionPage() {
  // Measured 20.38 s on the dead staging database (2026-12-20). The helper takes one deadline and
  // spends it across both of its reads; `data === null` is the shape the view already draws.
  const deadlineAt = newSsrReadDeadline();
  const data = await loadOpenMicEditionSteps({ deadlineAt });
  return <OpenMicCompetitionView data={data} />;
}

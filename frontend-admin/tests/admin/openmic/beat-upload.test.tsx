// The Open Mic create form used to offer only "paste a hosted URL", and the public
// beat reader allowlists /api/open-mic/beats/ — so every URL an operator could file
// here was one artists could not open. This guards the console that admins actually
// use: picking an mp3 uploads it through the web proxy and files the paths the
// server returns; a pasted URL that cannot play says so.
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const uploadOpenMicBeat = vi.fn();
const createOpenMicContest = vi.fn();
const fileOpenMicBeat = vi.fn();
const uploadContestBanner = vi.fn();
vi.mock('@/services/openMicAdminService', () => ({
  uploadOpenMicBeat: (...a: unknown[]) => uploadOpenMicBeat(...a),
  createOpenMicContest: (...a: unknown[]) => createOpenMicContest(...a),
  fileOpenMicBeat: (...a: unknown[]) => fileOpenMicBeat(...a),
}));
vi.mock('@/services/contestsAdminService', () => ({
  uploadContestBanner: (...a: unknown[]) => uploadContestBanner(...a),
  adminMediaUrl: (url: string) => `http://localhost:3001${url}`,
}));

// Vite does not resolve a Next route *directory*, so the page must be imported by
// file: `/page` is the module Next itself loads for `/admin/open-mic/new`. (The
// sibling precedent at tests/admin/crypto/reconciliation.test.tsx gets away with
// a bare directory only because a same-named file exists there.)
import NewOpenMicContestPage from '../../../app/admin/open-mic/new/page';

// The page calls useRouter() on render and vitest has no mounted Next app router,
// so every case dies on "invariant expected app router to be mounted" before it
// reaches the beat fields without this shim. Same mock this app already uses at
// src/components/guards/AdminRouteGuard.test.tsx:16; `push` is recorded so a later
// case can assert the post-create redirect.
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

// A real reader path: base64url of `openmic-beats/unassigned/a.mp3`, exactly what
// beatObjectKey() + encodeBeatFileKey() produce. An invented key would let this
// guard pass against a URL the server can never return.
const READER = '/api/open-mic/beats/b3Blbm1pYy1iZWF0cy91bmFzc2lnbmVkL2EubXAz';

beforeEach(() => {
  uploadOpenMicBeat.mockReset();
  createOpenMicContest.mockReset();
  fileOpenMicBeat.mockReset();
  uploadContestBanner.mockReset();
  // The filing cases pin "did the operator get sent away before reading the
  // warning", so a redirect left recorded by an earlier case would fake a pass.
  push.mockReset();
});
afterEach(() => cleanup());

function downloadField(): HTMLInputElement {
  return screen.getByLabelText(/Beat file URL \(Download\)/i) as HTMLInputElement;
}

function set(container: HTMLElement, id: string, value: string) {
  const el = container.querySelector(`#${id}`) as
    | HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
  if (!el) throw new Error(`no field with id "${id}" — every gated input carries one`);
  fireEvent.change(el, { target: { value } });
}

/**
 * `errors` gates title, slug, description, month, year, the two weights and beat title.
 * A submit-path case must satisfy
 * all of them except the beat, or it proves nothing: `createOpenMicContest` would go
 * uncalled for an unrelated empty field and the blocked case would pass for the wrong
 * reason. The weights default to 30/70 (`:55`) and already sum to 100. Fields are
 * addressed by `id`, not by label, because /Month/i matches both "Month*" and
 * "Repeat Months" once the labels gain `htmlFor`.
 */
function fillRequiredExceptBeat(container: HTMLElement) {
  set(container, 'open-mic-title', 'November Open Mic');
  set(container, 'open-mic-slug', 'november-open-mic');
  set(container, 'open-mic-description', 'Monthly Open Mic edition.');
  set(container, 'open-mic-month', '11');
  set(container, 'open-mic-year', '2026');
  set(container, 'open-mic-beat-title', 'Spotlight Beat');
}

// Every case below renders the whole contest form (~0.4s per render in jsdom, 2s per
// case), which passes the 5s default alone and times out inside a parallel `npm test`.
// Same 20s budget as the other heavy component specs in this app (AdminSidebar).
describe('Open Mic beat upload in the admin console', () => {
  it('uploads the picked mp3, files both reader paths and warns about neither', async () => {
    uploadOpenMicBeat.mockResolvedValue({ previewUrl: READER, downloadUrl: `${READER}?download=1` });
    render(<NewOpenMicContestPage />);
    const file = new File([new Uint8Array([1, 2, 3])], 'beat.mp3', { type: 'audio/mp3' });
    fireEvent.change(screen.getByLabelText(/Upload beat file/i), { target: { files: [file] } });
    // One async wait, not three. The download field can only hold that value after
    // uploadOpenMicBeat resolved, and its setField/setBeatNote commits land together,
    // so everything below is synchronous afterwards. This page costs ~0.4s per render
    // in jsdom; with three waits the case passed 2.1s alone and timed out at 5s inside
    // a full-suite run.
    await waitFor(() => expect(downloadField().value).toBe(`${READER}?download=1`));
    expect(uploadOpenMicBeat).toHaveBeenCalledTimes(1);
    expect(uploadOpenMicBeat.mock.calls[0][0]).toBe(file);
    expect(screen.getByLabelText(/Beat preview URL/i)).toHaveValue(READER);
    // An uploaded beat must read as *good*: nothing amber, and the confirmation in
    // its own tone rather than the error one — an operator who just uploaded should
    // not be shown #ea5455. The two absent warnings are also the only assertions that
    // pin BEAT_READER_BASE in this app's mirror: if that literal drifts from the
    // reader's, a real path stops matching the allowlist and both fail.
    expect(screen.queryByText(/Upload the mp3 instead/i)).toBeNull();
    expect(screen.queryByText(/before the public-beat fix/i)).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(/artists can now play and download/i);
    expect(screen.queryByRole('alert')).toBeNull();
  }, 20_000);

  it('surfaces the server error in the alert tone, not as silence', async () => {
    // Wording copied from the real route: a hand-declared Content-Type is what
    // breaks the boundary, and this is the answer it earns (415, not 400).
    uploadOpenMicBeat.mockRejectedValue(new Error('Beat upload failed: 415 — Expected multipart/form-data'));
    render(<NewOpenMicContestPage />);
    fireEvent.change(screen.getByLabelText(/Upload beat file/i), {
      target: { files: [new File([new Uint8Array([1])], 'beat.mp3', { type: 'audio/mp3' })] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(/415 — Expected multipart\/form-data/);
    expect(screen.queryByRole('status')).toBeNull();
    // The operator's next move is to correct the field by hand, and a red note left
    // hanging over a fixed value reads as "still failing".
    fireEvent.change(downloadField(), { target: { value: '/api/open-mic/beats/k' } });
    expect(screen.queryByRole('alert')).toBeNull();
  }, 20_000);

  it('warns about a pasted URL an artist cannot open', async () => {
    render(<NewOpenMicContestPage />);
    fireEvent.change(downloadField(), { target: { value: 'https://cdn.example.com/beat.mp3' } });
    expect(await screen.findByText(/Upload the mp3 instead/i)).toBeInTheDocument();
  }, 20_000);

  it('names a pre-fix registration URL as legacy, not as a URL', async () => {
    render(<NewOpenMicContestPage />);
    fireEvent.change(downloadField(), { target: { value: '/api/registration/uploads/abc' } });
    expect(await screen.findByText(/before the public-beat fix/i)).toBeInTheDocument();
  }, 20_000);

  it('refuses to publish a beat URL the reader cannot serve', async () => {
    // Spec decision D: what this console stores must be a reader path, so an
    // off-site URL has to stop the POST and say why in the field error — which is
    // the copy only a blocked submit produces. An amber line is not that guarantee.
    const { container } = render(<NewOpenMicContestPage />);
    fireEvent.change(downloadField(), { target: { value: 'https://cdn.example.com/beat.mp3' } });
    fillRequiredExceptBeat(container);
    fireEvent.click(screen.getByRole('button', { name: /Create Monthly Contest/i }));
    expect(await screen.findByText(/cannot play that address/i)).toBeInTheDocument();
    expect(createOpenMicContest).not.toHaveBeenCalled();
  }, 20_000);

  it('publishes the reader path when the beat came from the picker', async () => {
    // The positive half of the pair: with every required field valid and the beat
    // uploaded, blocking would be a dead affordance instead of a guard.
    uploadOpenMicBeat.mockResolvedValue({ previewUrl: READER, downloadUrl: `${READER}?download=1` });
    createOpenMicContest.mockResolvedValue({ success: true });
    const { container } = render(<NewOpenMicContestPage />);
    fireEvent.change(screen.getByLabelText(/Upload beat file/i), {
      target: { files: [new File([new Uint8Array([1])], 'beat.mp3', { type: 'audio/mp3' })] },
    });
    await waitFor(() => expect(downloadField().value).toBe(`${READER}?download=1`));
    fillRequiredExceptBeat(container);
    fireEvent.click(screen.getByRole('button', { name: /Create Monthly Contest/i }));
    await waitFor(() => expect(createOpenMicContest).toHaveBeenCalledTimes(1));
    const sent = createOpenMicContest.mock.calls[0][0] as { beat: { downloadUrl: string; previewUrl: string } };
    expect(sent.beat.downloadUrl).toBe(`${READER}?download=1`);
    expect(sent.beat.previewUrl).toBe(READER);
    expect('finale' in sent).toBe(false);
  }, 20_000);

  it('creates without a finale venue and includes an uploaded banner', async () => {
    uploadContestBanner.mockResolvedValue('/api/admin/contests/banner/YmFubmVyLWtleQ');
    createOpenMicContest.mockResolvedValue({ success: true });
    const { container } = render(<NewOpenMicContestPage />);
    expect(screen.queryByText('Finale Venue')).toBeNull();

    const file = new File([new Uint8Array([1, 2, 3])], 'banner.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Contest banner image'), { target: { files: [file] } });
    await waitFor(() => expect(uploadContestBanner).toHaveBeenCalledWith(file));
    expect(await screen.findByRole('img', { name: 'Contest banner preview' })).toHaveAttribute(
      'src',
      'http://localhost:3001/api/admin/contests/banner/YmFubmVyLWtleQ',
    );

    fillRequiredExceptBeat(container);
    set(container, 'open-mic-beat-download-url', READER);
    fireEvent.click(screen.getByRole('button', { name: /Create Monthly Contest/i }));
    await waitFor(() => expect(createOpenMicContest).toHaveBeenCalledTimes(1));
    const sent = createOpenMicContest.mock.calls[0][0] as { bannerImageUrl: string; finale?: unknown };
    expect(sent.bannerImageUrl).toBe('/api/admin/contests/banner/YmFubmVyLWtleQ');
    expect('finale' in sent).toBe(false);
  }, 20_000);
});

// Filing is a SECOND write, and this page was doing only the first. Storing bytes
// does not make a beat downloadable: the public reader resolves the edition's
// active `competition_beats` row and answers "Beat is not available for this
// contest" when there is none, while `createContest` inserts only the `contests`
// row (frontend-web/src/server/openmic/persistence.ts:673) — a beat carried in the
// create body lands in the memory store and dies there. So after the create
// returns, the console must file the paths it uploaded against the id the server
// minted, exactly as the edition editor now does.
describe('filing the uploaded beat for the edition just created', () => {
  /** Reach the only state that matters: a valid form with a picked-and-uploaded mp3,
   *  submit clicked, create POSTed. The caller seeds createOpenMicContest first. */
  async function createEditionWithUploadedBeat() {
    uploadOpenMicBeat.mockResolvedValue({ previewUrl: READER, downloadUrl: `${READER}?download=1` });
    const { container } = render(<NewOpenMicContestPage />);
    fireEvent.change(screen.getByLabelText(/Upload beat file/i), {
      target: { files: [new File([new Uint8Array([1])], 'beat.mp3', { type: 'audio/mp3' })] },
    });
    await waitFor(() => expect(downloadField().value).toBe(`${READER}?download=1`));
    fillRequiredExceptBeat(container);
    fireEvent.click(screen.getByRole('button', { name: /Create Monthly Contest/i }));
    await waitFor(() => expect(createOpenMicContest).toHaveBeenCalledTimes(1));
  }

  /** The page defers its redirect 700 ms so the confirmation is readable; waiting
   *  past it is what separates "sent to the list" from "kept here to read a warning". */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 800));

  it('files the uploaded beat against the id the server created, then leaves', async () => {
    createOpenMicContest.mockResolvedValue({ success: true, contest: { id: 'c-new' } });
    fileOpenMicBeat.mockResolvedValue(undefined);
    await createEditionWithUploadedBeat();

    await waitFor(() => expect(fileOpenMicBeat).toHaveBeenCalledTimes(1));
    // Ordered, not just both-called: filing needs the id, so a create that had not
    // returned yet would file against nothing.
    expect(createOpenMicContest.mock.invocationCallOrder[0])
      .toBeLessThan(fileOpenMicBeat.mock.invocationCallOrder[0]);
    const [contestId, beat] = fileOpenMicBeat.mock.calls[0] as [string, Record<string, unknown>];
    expect(contestId).toBe('c-new');
    expect(beat).toMatchObject({
      beatTitle: 'Spotlight Beat',
      downloadUrl: `${READER}?download=1`,
      previewUrl: READER,
    });
    expect(await screen.findByText(/beat filed/i)).toBeInTheDocument();
    await settled();
    expect(push).toHaveBeenCalledWith('/admin/open-mic');
  }, 20_000);

  it('says the beat was not filed and keeps the operator on the page', async () => {
    createOpenMicContest.mockResolvedValue({ success: true, contest: { id: 'c-new' } });
    fileOpenMicBeat.mockRejectedValue(new Error('Beat save failed: 403 — this account cannot edit Open Mic contests.'));
    await createEditionWithUploadedBeat();

    const note = await screen.findByText(/the beat was not filed/i);
    expect(note).toHaveTextContent(/403/);
    // The recovery has to be named: the mp3 is already stored, and the edition
    // editor's beat section files it on Save Changes. Without that sentence the
    // operator creates the edition believing the beat is live.
    expect(note).toHaveTextContent(/Save Changes/i);
    expect(screen.queryByText(/beat filed/i)).toBeNull();
    await settled();
    expect(push).not.toHaveBeenCalled();
  }, 20_000);

  it('will not claim success when the response carries no edition id', async () => {
    // A create that echoes no contest cannot be filed. Reporting "created
    // successfully" here is the original bug with better grammar, so the case
    // asserts the loud branch: no filing call, no redirect, warning on screen.
    createOpenMicContest.mockResolvedValue({ success: true });
    await createEditionWithUploadedBeat();

    expect(fileOpenMicBeat).not.toHaveBeenCalled();
    expect(await screen.findByText(/beat could not be filed/i)).toBeInTheDocument();
    expect(screen.queryByText(/beat filed/i)).toBeNull();
    await settled();
    expect(push).not.toHaveBeenCalled();
  }, 20_000);
});

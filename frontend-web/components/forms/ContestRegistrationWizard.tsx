'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname } from 'next/navigation';
import {
  buildRegistrationSteps,
  getStepIndex,
  contestRegistrationCatalog,
  NIGERIA_CITIES_BY_STATE,
  resolveContestRegistration,
} from '@/src/features/registration/config';
import { registrationMicrocopy } from '@/src/features/registration/microcopy';
import {
  LOCAL_GOVERNMENT_KEY,
  STATE_OF_ORIGIN_KEY,
  VILLAGE_KEY,
  lgaAvailabilityFor,
  lgaOptionsFor,
  localityResetsFor,
  parseVillagesResponse,
  villagesUrl,
  type VillagesChoice,
} from '@/src/features/registration/locality-picker';
import type {
  RegistrationDraft,
  RegistrationStatusEvent,
  RegistrationStep,
} from '@/src/features/registration/types';
import { getOptionalEnv } from '@/src/lib/config';
import { loadPaystackClient } from '@/src/lib/payments';
import { createClient } from '@/src/lib/supabase/client';
import { authFetch, isUnauthorized, redirectToLogin } from '@/src/lib/auth/flow';

const HIDDEN_AUTH_FIELDS = new Set([
  'account.fullName',
  'account.email',
  'account.password',
  'account.confirmPassword',
]);
// The curated quarters of the selected LGA hang off this <datalist>, so the
// village box stays a text input (an alternate spelling is still typeable) while
// the published list is one keystroke away.
const VILLAGE_SUGGESTIONS_ID = 'registration-village-suggestions';
const FRONTEND_LOCKED_CONTEST_FIELDS = new Set([
  'contest.category',
  'contest.applicantCategory',
  'contest.type',
  'contest.auditionPreference',
  'contest.preferredAuditionCity',
  'audition.state',
  'audition.city',
  'audition.venue',
]);
const SUBMITTED_APPLICATION_STATUSES = new Set([
  'submitted',
  'awaiting_payment',
  'under_review',
  'more_information_requested',
  'shortlisted',
  'callback_invited',
  'approved',
  'rejected',
  'waitlisted',
  'disqualified',
  'audition_scheduled',
  'selected_for_bootcamp',
  'selected_for_public_voting',
  'eliminated',
  'winner',
]);

function getFieldValue(formData: Record<string, unknown>, key: string) {
  return formData[key];
}

function stringifyFieldValue(value: unknown) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return '';
}

function arrayFieldValue(value: unknown) {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function formatOptionLabel(option: string) {
  if (!option) return option;
  if (!option.includes('_')) return option;
  return option
    .split('_')
    .map((chunk) => chunk.charAt(0).toUpperCase() + chunk.slice(1))
    .join(' ');
}

export default function ContestRegistrationWizard({ contestSlug }: { contestSlug: string }) {
  const supabase = useMemo(() => createClient(), []);
  const pathname = usePathname();
  const formTextColor = '#000000';
  const ui = {
    pageBg: '#F5F7FA',
    cardBg: '#FFFFFF',
    border: '#D7DEE8',
    mutedText: '#4B5563',
    subtleText: '#6B7280',
    primary: '#2563EB',
    success: '#166534',
    successBg: '#ECFDF3',
    danger: '#B42318',
    dangerBg: '#FEF3F2',
    fieldBg: '#FFFFFF',
  };
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [draft, setDraft] = useState<RegistrationDraft | null>(null);
  const [steps, setSteps] = useState<RegistrationStep[]>([]);
  const [stepIndex, setStepIndex] = useState(0);
  const [formData, setFormData] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [timeline, setTimeline] = useState<RegistrationStatusEvent[]>([]);
  const [availableContestTitles, setAvailableContestTitles] = useState<string[]>(
    contestRegistrationCatalog.map((item) => item.title)
  );
  const [loggedInUserLabel, setLoggedInUserLabel] = useState<string>('');
  const [loggedInUserAvatar, setLoggedInUserAvatar] = useState<string>('');
  // Villages are curated server data (public.villages), not a bundle: an admin
  // publishing a quarter must not need an app redeploy. free_text + [] is both the
  // initial value and the failure value, because a locality that cannot be read
  // stays typeable rather than blocking the application.
  const [villageChoices, setVillageChoices] = useState<VillagesChoice>({ mode: 'free_text', villages: [] });

  const contest = useMemo(() => resolveContestRegistration(contestSlug), [contestSlug]);
  const currentStep = steps[stepIndex];
  const isFinalStep = stepIndex === steps.length - 1;
  const isLoggedInUser = Boolean(loggedInUserLabel);
  const applicationSubmitted = draft ? SUBMITTED_APPLICATION_STATUSES.has(draft.status) : false;
  const visibleCurrentFields = useMemo(() => {
    if (!currentStep) return [];
    let fields = currentStep.fields;

    if (currentStep.key === 'account_gate' && isLoggedInUser) {
      fields = fields.filter((field) => !HIDDEN_AUTH_FIELDS.has(field.key));
    }

    fields = fields.filter((field) => !FRONTEND_LOCKED_CONTEST_FIELDS.has(field.key));

    if (currentStep.key === 'contest_selection' && String(formData['contest.category'] || '') !== 'stem_innovation') {
      fields = fields.filter((field) => field.key !== 'contest.schoolEntry');
    }

    return fields;
  }, [currentStep, isLoggedInUser, formData]);

  async function fetchTimeline(applicationId: string) {
    const response = await authFetch(`/api/registration/applications/${applicationId}/status`, {
      cache: 'no-store',
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload?.success && Array.isArray(payload?.timeline)) {
      setTimeline(payload.timeline);
    }
  }

  async function fetchContestTitles() {
    try {
      const res = await fetch('/api/registration/contests', { cache: 'no-store' });
      const payload = await res.json().catch(() => ({}));
      const list = Array.isArray(payload?.contests) ? payload.contests : [];
      const titles = list
        .map((item: { title?: string }) => String(item?.title || '').trim())
        .filter(Boolean);
      if (titles.length > 0) setAvailableContestTitles(titles);
    } catch {
      // keep local fallback catalog titles
    }
  }

  // Locality pair the village list is keyed by. Derived as plain strings so the
  // effect below re-runs when the APPLICANT MOVES A LEVEL, not on every keystroke
  // elsewhere in the form.
  const originState = String(formData[STATE_OF_ORIGIN_KEY] || '').trim();
  const selectedLga = String(formData[LOCAL_GOVERNMENT_KEY] || '').trim();

  // The village list follows the pair, so it refetches when either level moves.
  // An older response must not land after a newer one, which would show one LGA's
  // quarters under another; `isCurrent` is what the cleanup flips.
  useEffect(() => {
    if (!originState || !selectedLga) {
      setVillageChoices({ mode: 'free_text', villages: [] });
      return;
    }

    let isCurrent = true;
    void (async () => {
      let choice: VillagesChoice = { mode: 'free_text', villages: [] };
      try {
        const res = await fetch(villagesUrl(originState, selectedLga), { cache: 'no-store' });
        choice = parseVillagesResponse(await res.json().catch(() => ({})));
      } catch {
        // Unreachable database / offline: stay a text box, never an error.
      }
      if (isCurrent) setVillageChoices(choice);
    })();

    return () => {
      isCurrent = false;
    };
  }, [originState, selectedLga]);

  useEffect(() => {
    let isMounted = true;

    async function bootstrap() {
      if (!contest) {
        setLoading(false);
        return;
      }

      setLoading(true);
      setErrorMessage('');

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (!sessionData?.session?.access_token) {
          redirectToLogin(pathname || `/apply/${contestSlug}`);
          return;
        }
        const authUser = sessionData.session.user;
        const authMeta = (authUser.user_metadata || {}) as Record<string, unknown>;
        const userName =
          String(authMeta.full_name || authMeta.name || '').trim() ||
          String(authUser.email || '').split('@')[0] ||
          'User';
        const avatarUrl =
          String(authMeta.avatar_url || authMeta.avatarUrl || '').trim() ||
          '';
        if (isMounted) {
          setLoggedInUserLabel(userName);
          setLoggedInUserAvatar(avatarUrl);
        }

        // React StrictMode double-mounts this effect in dev (and a second tab
        // or a re-click can do the same in prod): two concurrent creates race
        // the one-live-application-per-contest unique index and the loser gets
        // a 500. Reusing the 409's existing registration, plus one retry so the
        // race loser lands on it, keeps bootstrap single-draft.
        let appId: string | undefined;
        let createError = 'Unable to start application.';
        for (let attempt = 0; attempt < 2 && !appId; attempt++) {
          const createRes = await authFetch('/api/registration/applications', {
            method: 'POST',
            body: JSON.stringify({ contestSlug: contest.slug }),
          }, { json: true });

          const createPayload = await createRes.json().catch(() => ({}));
          if (isUnauthorized(createRes)) {
            redirectToLogin(pathname || `/apply/${contestSlug}`);
            return;
          }
          if (createRes.ok && createPayload?.success && createPayload?.draft?.id) {
            appId = createPayload.draft.id as string;
            break;
          }
          // 409 carries the already-live application — continue into it.
          const existingId = createPayload?.registration?.id;
          if (typeof existingId === 'string' && existingId) {
            appId = existingId;
            break;
          }
          createError = createPayload?.error || createError;
        }
        if (!appId) {
          throw new Error(createError);
        }
        const readRes = await authFetch(`/api/registration/applications/${appId}`, {
          cache: 'no-store',
        });
        const readPayload = await readRes.json().catch(() => ({}));
        if (isUnauthorized(readRes)) {
          redirectToLogin(pathname || `/apply/${contestSlug}`);
          return;
        }
        if (!readRes.ok || !readPayload?.success || !readPayload?.draft) {
          throw new Error(readPayload?.error || 'Unable to load application.');
        }

        if (!isMounted) return;

        const loadedDraft = readPayload.draft as RegistrationDraft;
        const loadedSteps = (readPayload.steps || buildRegistrationSteps(loadedDraft)) as RegistrationStep[];
        const hydratedFormData: Record<string, unknown> = {
          ...(loadedDraft.formData || {}),
          'account.fullName': String(loadedDraft.formData?.['account.fullName'] || userName),
          'account.email': String(loadedDraft.formData?.['account.email'] || authUser.email || ''),
        };
        if (!hydratedFormData['account.password']) hydratedFormData['account.password'] = '__authenticated__';
        if (!hydratedFormData['account.confirmPassword']) hydratedFormData['account.confirmPassword'] = '__authenticated__';

        setDraft(loadedDraft);
        setFormData(hydratedFormData);
        setSteps(loadedSteps);
        setStepIndex(getStepIndex(loadedSteps, loadedDraft.currentStep));
        setMessage(registrationMicrocopy.startApplication);

        await fetchTimeline(loadedDraft.id);
      } catch (error) {
        if (!isMounted) return;
        setErrorMessage(error instanceof Error ? error.message : 'Failed to initialize application.');
      } finally {
        if (isMounted) setLoading(false);
      }
    }

    void bootstrap();
    void fetchContestTitles();

    return () => {
      isMounted = false;
    };
  }, [contest]);

  function getDynamicOptions(fieldKey: string, fallback: string[] = []) {
    if (fieldKey === 'contest.title') return availableContestTitles;
    if (fieldKey === 'contest.region' || fieldKey === 'audition.state') {
      const states = formData['derived.auditionStates'];
      if (Array.isArray(states) && states.length > 0) return states.map((item) => String(item));
    }
    if (fieldKey === 'contest.applicantCategory') {
      const categories = formData['derived.applicantCategories'];
      if (Array.isArray(categories) && categories.length > 0) return categories.map((item) => String(item));
    }
    if (fieldKey === 'account.city') {
      const state = String(formData['account.state'] || '');
      return NIGERIA_CITIES_BY_STATE[state] || [];
    }
    if (fieldKey === 'personal.city') {
      const state = String(formData['personal.stateOfResidence'] || '');
      return NIGERIA_CITIES_BY_STATE[state] || [];
    }
    // Locality tier: the LGA list follows the state of ORIGIN (the city pickers
    // above follow residence — two different questions, two different geographies),
    // and the village list comes from the server.
    if (fieldKey === LOCAL_GOVERNMENT_KEY) {
      return lgaOptionsFor(formData[STATE_OF_ORIGIN_KEY]);
    }
    if (fieldKey === VILLAGE_KEY) {
      return villageChoices.mode === 'curated' ? villageChoices.villages : [];
    }
    if (fieldKey === 'emergency.city') {
      const state = String(formData['emergency.state'] || '');
      return NIGERIA_CITIES_BY_STATE[state] || [];
    }
    if (fieldKey === 'contest.preferredAuditionCity') {
      const state = String(formData['contest.region'] || '');
      return NIGERIA_CITIES_BY_STATE[state] || [];
    }
    if (fieldKey === 'audition.city') {
      const state = String(formData['audition.state'] || formData['contest.region'] || '');
      return NIGERIA_CITIES_BY_STATE[state] || [];
    }
    if (fieldKey === 'talent.primarySkill') {
      const allowedSkills = formData['derived.allowedTalentSkills'];
      if (Array.isArray(allowedSkills) && allowedSkills.length > 0) {
        return allowedSkills.map((item) => String(item));
      }
    }
    return fallback;
  }

  async function saveCurrentStep(nextStepIndex?: number) {
    if (!draft || !currentStep) return false;

    setSaving(true);
    setErrorMessage('');
    setMessage('');

    try {
      const res = await authFetch(`/api/registration/applications/${draft.id}/step`, {
        method: 'PATCH',
        body: JSON.stringify({
          stepKey: currentStep.key,
          values: formData,
        }),
      }, { json: true });
      const payload = await res.json().catch(() => ({}));
      if (isUnauthorized(res)) {
        redirectToLogin(pathname || `/apply/${contestSlug}`);
        return false;
      }

      // The strict step endpoint answers 422 with the validation payload on a
      // failed step — check it before the generic !res.ok branch so the
      // offending fields still get highlighted.
      if (payload.validation?.isValid === false) {
        setErrors(payload.validation.errors || {});
        setErrorMessage('Please fix the highlighted fields before continuing.');
        return false;
      }

      if (!res.ok || !payload?.success) {
        throw new Error(payload?.error || 'Failed to save application step.');
      }

      const updatedDraft = payload.draft as RegistrationDraft;
      const updatedSteps = (payload.steps || buildRegistrationSteps(updatedDraft)) as RegistrationStep[];

      setErrors({});
      setDraft(updatedDraft);
      setSteps(updatedSteps);
      setFormData(updatedDraft.formData || {});

      if (typeof nextStepIndex === 'number') {
        const boundedIndex = Math.max(0, Math.min(updatedSteps.length - 1, nextStepIndex));
        setStepIndex(boundedIndex);
      }

      setMessage(registrationMicrocopy.saveDraft);
      await fetchTimeline(updatedDraft.id);
      return true;
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to save step.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleUpload(fieldKey: string, file: File) {
    const uploadForm = new FormData();
    uploadForm.append('file', file);

    const response = await fetch('/api/registration/uploads', {
      method: 'POST',
      body: uploadForm,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || !payload?.success) {
      throw new Error(payload?.error || registrationMicrocopy.uploadFailed);
    }

    const upload = payload.upload || {};
    setFormData((prev) => ({
      ...prev,
      [fieldKey]: upload.previewUrl || upload.storagePath || '',
      [`${fieldKey}.__meta`]: upload,
    }));
  }

  function handleFieldChange(fieldKey: string, value: unknown) {
    setFormData((prev) => {
      const next = { ...prev, [fieldKey]: value };
      if (fieldKey === 'account.state') next['account.city'] = '';
      if (fieldKey === 'personal.stateOfResidence') next['personal.city'] = '';
      if (fieldKey === 'emergency.state') next['emergency.city'] = '';
      if (fieldKey === 'contest.region') {
        next['contest.preferredAuditionCity'] = '';
        next['audition.city'] = '';
      }
      if (fieldKey === 'audition.state') next['audition.city'] = '';
      // Origin -> LGA -> village: moving a level invalidates everything below it, so
      // a saved application can never read "Onitsha North / Ikeja" and then be
      // counted under the wrong locality.
      Object.assign(next, localityResetsFor(fieldKey, prev, value));
      return next;
    });
    setErrors((prev) => {
      if (!prev[fieldKey]) return prev;
      const next = { ...prev };
      delete next[fieldKey];
      return next;
    });
  }

  async function handleSubmitFinal() {
    if (!draft) return;
    if (SUBMITTED_APPLICATION_STATUSES.has(draft.status)) {
      setErrorMessage('');
      setMessage(`Application submitted successfully. Your application reference number is ${draft.reference}.`);
      return;
    }

    setSubmitting(true);
    setErrorMessage('');
    setMessage('');

    try {
      const saveOk = await saveCurrentStep(stepIndex);
      if (!saveOk) return;

      const isPaidContest = Boolean(formData['derived.isPaidContest']);
      const feeAmount = Number(formData['payment.feeAmount'] || 0);
      const alreadyPaid = String(formData['payment.paymentStatus'] || '') === 'paid';

      if (isPaidContest && feeAmount > 0 && !alreadyPaid) {
        const email =
          String(formData['personal.email'] || formData['account.email'] || '').trim();
        if (!email) {
          setErrorMessage('Email is required before payment can be processed.');
          return;
        }

        const publicKey = getOptionalEnv('NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY');
        if (!publicKey) {
          setErrorMessage('Paystack public key is missing. Please contact support.');
          return;
        }

        // Register the charge BEFORE Paystack collects: the intent row is the
        // pending record the webhook/recover fulfilment arm settles on when the
        // browser never returns (AUD-FE-003 residual), and the server-minted
        // reference is what the submit gate re-verifies.
        const initRes = await authFetch(`/api/registration/applications/${draft.id}/payment/initiate`, {
          method: 'POST',
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({ method: 'PAYSTACK', email, inline: true }),
        }, { json: true });
        const initPayload = await initRes.json().catch(() => ({})) as {
          success?: boolean; reference?: string; status?: string; amountKobo?: number; error?: string;
        };
        if (!initRes.ok || !initPayload?.success) {
          setErrorMessage(initPayload?.error || 'Could not start payment. Please try again.');
          return;
        }
        if (initPayload.status === 'completed') {
          // Already settled by an earlier attempt — mark paid and skip the popup.
          setFormData((prev) => ({
            ...prev,
            'payment.transactionReference': initPayload.reference || '',
            'payment.paymentStatus': 'paid',
          }));
        } else {
          const Paystack = await loadPaystackClient();
          const reference = initPayload.reference || '';
          // Server-quoted fee (locked draft) — what fulfilment reconciles
          // against; the local figure is only a fallback for older backends.
          const amountKobo = Number(initPayload.amountKobo) || Math.round(feeAmount * 100);

        await new Promise<void>((resolve, reject) => {
          const popup = new Paystack();
          popup.newTransaction({
            key: publicKey,
            email,
            amount: amountKobo,
            currency: 'NGN',
            firstName: String(formData['personal.firstName'] || formData['account.fullName'] || ''),
            lastName: String(formData['personal.lastName'] || ''),
            phone: String(formData['personal.primaryPhone'] || formData['account.phone'] || ''),
            metadata: {
              custom_fields: [
                { display_name: 'Application Reference', variable_name: 'application_reference', value: String(draft.reference) },
                { display_name: 'Contest', variable_name: 'contest_title', value: String(formData['contest.title'] || '') },
              ],
            },
            onSuccess: (tx) => {
              void (async () => {
                try {
                  // Server-side verify settles the intent and stamps the paid
                  // marker + reference + method on the draft — the submit gate
                  // re-verifies them; self-asserted PATCH flags are not the
                  // proof path.
                  await authFetch(
                    `/api/registration/applications/${draft.id}/payment/verify?reference=${encodeURIComponent(tx?.reference || reference)}`,
                  );
                } catch {
                  // Webhook/recover fulfilment still covers the charge; submit
                  // lands on awaiting_payment if the marker never persisted.
                }
                setFormData((prev) => ({
                  ...prev,
                  'payment.transactionReference': tx?.reference || reference,
                  'payment.paymentStatus': 'paid',
                }));
                resolve();
              })();
            },
            onCancel: () => reject(new Error('Payment was cancelled.')),
            onError: (error) => reject(new Error(error?.message || 'Payment failed.')),
          });
        });
        }
      }

      const res = await authFetch(`/api/registration/applications/${draft.id}/submit`, {
        method: 'POST',
      });
      const payload = await res.json().catch(() => ({}));
      if (isUnauthorized(res)) {
        redirectToLogin(pathname || `/apply/${contestSlug}`);
        return;
      }

      if (!res.ok || !payload?.success) {
        throw new Error(payload?.error || 'Submission failed.');
      }

      const submittedDraft = payload.draft as RegistrationDraft;
      setDraft(submittedDraft);
      setErrorMessage('');
      setMessage(payload.message || `Application submitted successfully. Your application reference number is ${submittedDraft.reference}.`);
      await fetchTimeline(submittedDraft.id);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWithdraw() {
    if (!draft) return;
    setErrorMessage('');

    const res = await authFetch(`/api/registration/applications/${draft.id}/withdraw`, {
      method: 'POST',
      body: JSON.stringify({ note: 'Applicant withdrew from wizard page' }),
    }, { json: true });
    const payload = await res.json().catch(() => ({}));
    if (isUnauthorized(res)) {
      redirectToLogin(pathname || `/apply/${contestSlug}`);
      return;
    }

    if (!res.ok || !payload?.success) {
      setErrorMessage(payload?.error || 'Unable to withdraw application.');
      return;
    }

    setDraft(payload.draft as RegistrationDraft);
    setMessage('Application withdrawn. You can start a new application at any time.');
    await fetchTimeline((payload.draft as RegistrationDraft).id);
  }

  if (!contest) {
    return <p style={{ color: formTextColor }}>Contest not found for this application route.</p>;
  }

  if (loading) {
    return <p style={{ color: formTextColor }}>Loading registration wizard...</p>;
  }

  if (!draft || !currentStep) {
    return <p style={{ color: formTextColor }}>Unable to initialize the registration form.</p>;
  }

  const progress = draft.completionPercent || 0;
  const avatarInitial = loggedInUserLabel ? loggedInUserLabel.charAt(0).toUpperCase() : 'U';

  return (
    <div
      style={{
        color: formTextColor,
        backgroundColor: ui.pageBg,
        border: `1px solid ${ui.border}`,
        borderRadius: 16,
        padding: 24,
      }}
    >
      <div className="section-title" style={{ color: formTextColor, marginBottom: 0 }}>
        <div className="d-flex align-items-center gap-2">
          {loggedInUserLabel ? (
            loggedInUserAvatar ? (
              <img
                src={loggedInUserAvatar}
                alt={`${loggedInUserLabel} avatar`}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: `1px solid ${ui.border}`,
                }}
              />
            ) : (
              <span
                aria-label={`${loggedInUserLabel} avatar`}
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: ui.primary,
                  color: '#FFFFFF',
                  fontWeight: 700,
                  fontSize: 14,
                  border: `1px solid ${ui.primary}`,
                }}
              >
                {avatarInitial}
              </span>
            )
          ) : null}
          <span style={{ color: ui.primary, fontWeight: 700, letterSpacing: '0.06em' }}>
            CONTEST REGISTRATION ENGINE{loggedInUserLabel ? ` - ${loggedInUserLabel}` : ''}
          </span>
        </div>
        <h2>{contest.title}</h2>
      </div>
      <p className="mt-3" style={{ color: ui.mutedText }}>{registrationMicrocopy.startApplication}</p>

      <div
        className="mt-4"
        style={{
          backgroundColor: ui.cardBg,
          border: `1px solid ${ui.border}`,
          borderRadius: 12,
          padding: 16,
        }}
      >
        <div className="d-flex justify-content-between">
          <strong>Application Reference</strong>
          <span>{draft.reference}</span>
        </div>
        <div className="d-flex justify-content-between mt-1">
          <strong>Status</strong>
          <span style={{ textTransform: 'capitalize', color: ui.primary, fontWeight: 600 }}>
            {draft.status.replaceAll('_', ' ')}
          </span>
        </div>
      </div>

      <div className="mt-4" style={{ backgroundColor: ui.cardBg, border: `1px solid ${ui.border}`, borderRadius: 12, padding: 16 }}>
        <div className="d-flex justify-content-between mb-2">
          <span style={{ fontWeight: 600 }}>Completion</span>
          <span style={{ fontWeight: 700 }}>{progress}%</span>
        </div>
        <div style={{ width: '100%', background: '#E5E7EB', borderRadius: 9999, height: 12 }}>
          <div style={{ width: `${progress}%`, background: ui.primary, borderRadius: 9999, height: 12, transition: 'width 220ms ease' }} />
        </div>
      </div>

      <div className="mt-4 mb-3" style={{ backgroundColor: ui.cardBg, border: `1px solid ${ui.border}`, borderRadius: 12, padding: 16 }}>
        <strong>
          Step {stepIndex + 1} of {steps.length}: {currentStep.title}
        </strong>
        <p className="mt-1" style={{ color: ui.mutedText }}>{currentStep.description}</p>
      </div>

      <form
        className="contact-form-items"
        onSubmit={(e) => e.preventDefault()}
        style={{
          color: formTextColor,
          backgroundColor: ui.cardBg,
          border: `1px solid ${ui.border}`,
          borderRadius: 12,
          padding: 16,
        }}
      >
        <div className="row g-4">
          {visibleCurrentFields.map((field) => {
            const value = getFieldValue(formData, field.key);
            const error = errors[field.key];
            const colClass = field.type === 'textarea' || field.type === 'file' || field.type === 'multi_select' ? 'col-lg-12' : 'col-lg-6';
            // The LGA list is derived, not fetched: it follows the state of ORIGIN, which is
            // optional, while the state the applicant usually sees already filled in is their
            // residence. So an LGA dropdown can legitimately have nothing to show, and a plain
            // empty dropdown reads as a failed request. Ask the picker what it should say.
            const lgaWaiting = field.key === LOCAL_GOVERNMENT_KEY
              ? lgaAvailabilityFor(formData[STATE_OF_ORIGIN_KEY])
              : null;

            return (
              <div className={colClass} key={field.key}>
                <div className="form-clt">
                  <span style={{ display: 'block', marginBottom: 8, fontWeight: 600, color: formTextColor }}>
                    {field.label}
                    {field.required ? <span style={{ color: ui.danger }}> *</span> : ''}
                  </span>

                  {field.type === 'textarea' && (
                    <textarea
                      name={field.key}
                      placeholder={field.placeholder || field.label}
                      value={stringifyFieldValue(value)}
                      onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      disabled={field.readOnly}
                      style={{
                        color: formTextColor,
                        backgroundColor: ui.fieldBg,
                        border: `1px solid ${error ? ui.danger : ui.border}`,
                        borderRadius: 10,
                        minHeight: 130,
                        padding: '12px 14px',
                      }}
                    />
                  )}

                  {field.type === 'select' && (
                    <select
                      name={field.key}
                      value={stringifyFieldValue(value)}
                      onChange={(e) => handleFieldChange(field.key, e.target.value)}
                      disabled={field.readOnly || lgaWaiting?.disabled === true}
                      style={{
                        color: formTextColor,
                        backgroundColor: ui.fieldBg,
                        border: `1px solid ${error ? ui.danger : ui.border}`,
                        borderRadius: 10,
                        minHeight: 48,
                        padding: '0 14px',
                      }}
                    >
                      <option value="">{lgaWaiting ? lgaWaiting.placeholder : 'Select an option'}</option>
                      {getDynamicOptions(field.key, field.options || []).map((option) => (
                        <option value={option} key={option}>
                          {formatOptionLabel(option)}
                        </option>
                      ))}
                    </select>
                  )}

                  {field.type === 'multi_select' && (
                    <select
                      multiple
                      name={field.key}
                      value={arrayFieldValue(value)}
                      onChange={(e) => {
                        const selected = Array.from(e.currentTarget.selectedOptions).map((option) => option.value);
                        handleFieldChange(field.key, selected);
                      }}
                      disabled={field.readOnly}
                      style={{
                        color: formTextColor,
                        backgroundColor: ui.fieldBg,
                        border: `1px solid ${error ? ui.danger : ui.border}`,
                        borderRadius: 10,
                        minHeight: 120,
                        padding: '10px 14px',
                      }}
                    >
                      {getDynamicOptions(field.key, field.options || []).map((option) => (
                        <option value={option} key={option}>
                          {formatOptionLabel(option)}
                        </option>
                      ))}
                    </select>
                  )}

                  {field.type === 'checkbox' && (
                    <label className="d-flex align-items-start gap-2" style={{ marginTop: 8 }}>
                      <input
                        type="checkbox"
                        checked={value === true}
                        onChange={(e) => handleFieldChange(field.key, e.target.checked)}
                        style={{ marginTop: 4 }}
                      />
                      <span style={{ color: formTextColor }}>{field.helpText || field.label}</span>
                    </label>
                  )}

                  {field.type === 'file' && (
                    <>
                      <input
                        type="file"
                        accept={field.accept}
                        style={{
                          color: formTextColor,
                          backgroundColor: ui.fieldBg,
                          border: `1px solid ${error ? ui.danger : ui.border}`,
                          borderRadius: 10,
                          minHeight: 48,
                          padding: '10px 12px',
                        }}
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          try {
                            setSaving(true);
                            setErrorMessage('');
                            await handleUpload(field.key, file);
                            setMessage('File uploaded successfully.');
                          } catch (error) {
                            setErrorMessage(error instanceof Error ? error.message : registrationMicrocopy.uploadFailed);
                          } finally {
                            setSaving(false);
                          }
                        }}
                      />
                      {typeof value === 'string' && value ? (
                        <p className="mt-1" style={{ fontSize: 12, color: ui.success }}>
                          Uploaded: <a href={value} target="_blank" rel="noreferrer" style={{ color: ui.primary, textDecoration: 'underline' }}>View file</a>
                        </p>
                      ) : null}
                    </>
                  )}

                  {!['textarea', 'select', 'multi_select', 'checkbox', 'file'].includes(field.type) && (
                    <>
                      <input
                        type={field.type}
                        name={field.key}
                        placeholder={field.placeholder || field.label}
                        value={stringifyFieldValue(value)}
                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                        disabled={field.readOnly}
                        list={
                          field.key === VILLAGE_KEY && villageChoices.mode === 'curated'
                            ? VILLAGE_SUGGESTIONS_ID
                            : undefined
                        }
                        style={{
                          color: formTextColor,
                          backgroundColor: ui.fieldBg,
                          border: `1px solid ${error ? ui.danger : ui.border}`,
                          borderRadius: 10,
                          minHeight: 48,
                          padding: '0 14px',
                        }}
                      />
                      {field.key === VILLAGE_KEY && villageChoices.mode === 'curated' ? (
                        <>
                          <datalist id={VILLAGE_SUGGESTIONS_ID}>
                            {villageChoices.villages.map((name) => (
                              <option key={name} value={name} />
                            ))}
                          </datalist>
                          {/* The published quarters of the chosen LGA, visible without
                              opening a dropdown. Choosing one fills the field; typing
                              something else is still allowed, which is the whole point
                              of keeping this a text input. */}
                          <div className="d-flex flex-wrap gap-1" style={{ marginTop: 8 }}>
                            {villageChoices.villages.map((name) => {
                              const picked = stringifyFieldValue(value) === name;
                              return (
                                <button
                                  type="button"
                                  key={name}
                                  onClick={() => handleFieldChange(VILLAGE_KEY, name)}
                                  style={{
                                    color: picked ? '#FFFFFF' : formTextColor,
                                    backgroundColor: picked ? ui.primary : ui.fieldBg,
                                    border: `1px solid ${picked ? ui.primary : ui.border}`,
                                    borderRadius: 9999,
                                    padding: '4px 10px',
                                    fontSize: 12,
                                  }}
                                >
                                  {name}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                    </>
                  )}

                  {field.helpText ? <small style={{ color: ui.subtleText, display: 'block', marginTop: 6 }}>{field.helpText}</small> : null}
                  {error ? <small style={{ color: ui.danger, display: 'block', marginTop: 6, fontWeight: 600 }}>{error}</small> : null}
                </div>
              </div>
            );
          })}
        </div>
      </form>

      {errorMessage ? (
        <p className="mt-3" style={{ color: ui.danger, fontWeight: 600, backgroundColor: ui.dangerBg, borderRadius: 10, padding: '10px 12px' }}>
          {errorMessage}
        </p>
      ) : null}
      {message ? (
        <div
          className="mt-3"
          role="status"
          aria-live="polite"
          style={{
            color: ui.success,
            fontWeight: 700,
            backgroundColor: ui.successBg,
            border: `1px solid rgba(22,101,52,0.25)`,
            borderRadius: 12,
            padding: '12px 14px',
            boxShadow: applicationSubmitted ? '0 12px 30px rgba(22,101,52,0.12)' : 'none',
          }}
        >
          <span style={{ display: 'block', fontSize: 12, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 2 }}>
            Success
          </span>
          {message}
        </div>
      ) : null}

      <div className="mt-4 d-flex flex-wrap gap-2">
        <button
          type="button"
          className="theme-btn"
          onClick={() => void saveCurrentStep(stepIndex)}
          disabled={saving || submitting}
        >
          {saving ? 'Saving...' : 'Save Draft'}
          <i className="fa-solid fa-arrow-right-long" />
        </button>

        <button
          type="button"
          className="theme-btn"
          onClick={() => {
            if (stepIndex > 0) setStepIndex(stepIndex - 1);
          }}
          disabled={stepIndex === 0 || saving || submitting}
        >
          Previous
          <i className="fa-solid fa-arrow-right-long" />
        </button>

        {!isFinalStep ? (
          <button
            type="button"
            className="theme-btn"
            onClick={() => void saveCurrentStep(stepIndex + 1)}
            disabled={saving || submitting}
          >
            Continue
            <i className="fa-solid fa-arrow-right-long" />
          </button>
        ) : (
          <button
            type="button"
            className="theme-btn"
            onClick={() => void handleSubmitFinal()}
            disabled={saving || submitting || applicationSubmitted}
            style={
              applicationSubmitted
                ? {
                    backgroundColor: '#B42318',
                    borderColor: '#B42318',
                    color: '#FFFFFF',
                    opacity: 0.85,
                    cursor: 'not-allowed',
                    pointerEvents: 'none',
                  }
                : undefined
            }
          >
            {applicationSubmitted ? 'Application submitted' : submitting ? 'Submitting...' : 'Submit Application'}
            <i className="fa-solid fa-arrow-right-long" />
          </button>
        )}

        <button
          type="button"
          className="theme-btn"
          onClick={() => void handleWithdraw()}
          disabled={saving || submitting}
        >
          Withdraw Application
          <i className="fa-solid fa-arrow-right-long" />
        </button>
      </div>

      <div className="mt-5" style={{ backgroundColor: ui.cardBg, border: `1px solid ${ui.border}`, borderRadius: 12, padding: 16 }}>
        <h4>Application Status Timeline</h4>
        <div className="mt-2">
          {timeline.length === 0 ? (
            <p style={{ color: ui.mutedText }}>No status updates yet.</p>
          ) : (
            <ul style={{ color: formTextColor }}>
              {timeline
                .slice()
                .reverse()
                .map((event) => (
                  <li key={event.id} style={{ marginBottom: 10, borderBottom: `1px solid ${ui.border}`, paddingBottom: 10 }}>
                    <strong style={{ textTransform: 'capitalize' }}>{event.newStatus.replaceAll('_', ' ')}</strong> •{' '}
                    <span style={{ color: ui.subtleText }}>{new Date(event.createdAt).toLocaleString()}</span>
                    {event.note ? <div>{event.note}</div> : null}
                  </li>
                ))}
            </ul>
          )}
        </div>
      </div>

      <p className="mt-4" style={{ fontSize: 12, opacity: 0.75 }}>
        Legal note: these consent templates are implementation drafts and should be reviewed by a qualified legal practitioner before public launch.
      </p>
    </div>
  );
}

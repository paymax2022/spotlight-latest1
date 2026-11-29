// The optional contestant video profile, from the field catalog to the entry form.
//
// Every contest has to OFFER it and no contest may REQUIRE it: contestants who
// skip it simply have no player on their voter profile. The offer survives an
// admin deselecting it in the console only through the schema builder's always-add,
// because contests created before the field existed have saved `includedFields`
// lists that cannot contain it.
import { describe, expect, it } from 'vitest';

import {
  CATEGORY_FIELD_PRESETS,
  PROFILE_VIDEO_KEY,
  getCatalogField,
} from '@/src/features/registration/field-catalog';
import { buildStepsFromSchema } from '@/src/features/registration/forms/from-schema';
import type { RegistrationDraft } from '@/src/features/registration/types';

const field = getCatalogField(PROFILE_VIDEO_KEY);

describe('the video profile catalog field', () => {
  it('is a video file in the public voting profile group', () => {
    expect(field).toBeDefined();
    expect(field?.type).toBe('file');
    expect(field?.accept).toBe('.mp4,.mov');
    expect(field?.group).toBe('Public voting profile');
  });

  // Optional at the platform level: a contest admin can still mark it required,
  // but the entry form never blocks a submission for skipping it.
  it('is not required by default', () => {
    expect(field?.defaultRequired).toBeFalsy();
  });
});

describe('category presets', () => {
  it('offer the video profile in every preset', () => {
    for (const [category, keys] of Object.entries(CATEGORY_FIELD_PRESETS)) {
      expect(keys, `${category} preset`).toContain(PROFILE_VIDEO_KEY);
    }
  });

  // The fallback list a contest of an unknown category seeds from.
  it('lists no key that is missing from the catalog', () => {
    for (const keys of Object.values(CATEGORY_FIELD_PRESETS)) {
      for (const key of keys) expect(getCatalogField(key), key).toBeDefined();
    }
  });
});

function draft(): RegistrationDraft {
  return { formData: {} } as unknown as RegistrationDraft;
}

describe('buildStepsFromSchema', () => {
  it('adds the video field to a schema saved before it existed', () => {
    const steps = buildStepsFromSchema(draft(), {
      version: 1,
      includedFields: ['personal.firstName'],
      customFields: [],
    });
    const requirements = steps.find((step) => step.key === 'category_specific');
    expect(requirements?.fields.map((f) => f.key)).toContain(PROFILE_VIDEO_KEY);
    expect(requirements?.fields.find((f) => f.key === PROFILE_VIDEO_KEY)?.required).toBeFalsy();
  });

  it('honours an explicit required override', () => {
    const steps = buildStepsFromSchema(draft(), {
      version: 1,
      includedFields: [],
      requiredOverrides: { [PROFILE_VIDEO_KEY]: true },
      customFields: [],
    });
    const requirements = steps.find((step) => step.key === 'category_specific');
    expect(requirements?.fields.find((f) => f.key === PROFILE_VIDEO_KEY)?.required).toBe(true);
  });

  it('does not leak the field into the personal-information step', () => {
    const steps = buildStepsFromSchema(draft(), {
      version: 1,
      includedFields: ['personal.firstName'],
      customFields: [],
    });
    const profile = steps.find((step) => step.key === 'personal_information');
    expect(profile?.fields.map((f) => f.key)).not.toContain(PROFILE_VIDEO_KEY);
  });
});

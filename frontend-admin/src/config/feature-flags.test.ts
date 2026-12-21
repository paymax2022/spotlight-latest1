// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { envFlag, featureFlags, FEATURE_ENV_VARS, enabledFeatures } from './feature-flags';

/**
 * The pooling console's flag, pinned to the semantics the repo uses everywhere else:
 * a feature is ON only when the variable is the literal string "true".
 *
 * WHY THIS MATTERS FOR THIS CONSOLE: the same function gates the sidebar entry, both
 * screens, and the server-side refusal inside app/api/admin-proxy. If an unset value
 * read as truthy (which is what `!== 'false'` and `Boolean(v)` both do), a deployment
 * that never opted in would publish a pool console showing who shares a car with whom.
 */
describe('featureFlags (admin console)', () => {
  const saved = process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
  afterEach(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
    else process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = saved;
  });

  it('envFlag is strict-equals, not truthiness', () => {
    expect(envFlag('true')).toBe(true);
    expect(envFlag(undefined)).toBe(false);
    expect(envFlag('')).toBe(false);
    expect(envFlag('1')).toBe(false);
    expect(envFlag('TRUE')).toBe(false);
    expect(envFlag('false')).toBe(false);
    expect(envFlag(null)).toBe(false);
  });

  it('is off when nothing is set', () => {
    delete process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED;
    expect(featureFlags.pooling()).toBe(false);
    expect(enabledFeatures()).toEqual([]);
  });

  it('turns on only for the literal string true', () => {
    process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = 'true';
    expect(featureFlags.pooling()).toBe(true);
    expect(enabledFeatures()).toEqual(['pooling']);

    process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = 'false';
    expect(featureFlags.pooling()).toBe(false);

    process.env.NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED = 'yes';
    expect(featureFlags.pooling()).toBe(false);
  });

  it('names the variable it reads, once, so ops can grep for it', () => {
    expect(FEATURE_ENV_VARS.pooling).toBe('NEXT_PUBLIC_FEATURE_RIDE_POOLING_ENABLED');
    expect(Object.keys(FEATURE_ENV_VARS)).toEqual(['pooling']);
  });
});

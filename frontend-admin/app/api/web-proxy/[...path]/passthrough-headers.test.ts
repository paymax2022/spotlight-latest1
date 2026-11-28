/**
 * The console proxy's header allowlist vs the studio preview verdict.
 *
 * The 2026-11-28 review found the preview bug end to end: the BFF route stamps
 * `X-Blend-Applied` / `X-Render-Decisions` onto every preview response
 * (`[templateId]/preview/route.ts`), `contestTemplatesService` reads both to
 * render "blend applied" and the per-knob decision list — and this proxy, the
 * only path the console's fetch actually takes (`webProxyBase()` prefixes every
 * call), forwarded neither. Every successful preview would have reported
 * "blend declined — the compositor answered with the plain paste" even when
 * blending applied, because the panel's default for a missing header is
 * `false`. The test that covers the service stubs `fetch` directly, so it
 * cannot see the strip.
 *
 * The allowlist itself stays an allowlist: the same test pins that
 * `set-cookie` and other ambient upstream headers still do not travel
 * (see passthroughHeaders' doc comment for why a second credential in the
 * browser is the failure mode the allowlist exists to prevent).
 */
// @vitest-environment node
//
// Node on purpose: this package's jsdom environment cannot start a worker on
// Node 22.14.0 (undici 8.12.3 / zlib.createZstdDecompress — see the header of
// template-studio-request.test.ts). Nothing here needs a DOM.
import { describe, expect, it } from 'vitest';

import { passthroughHeaders } from '../passthrough-headers';

function upstreamOf(entries: Record<string, string>): Headers {
  const h = new Headers();
  for (const [k, v] of Object.entries(entries)) h.set(k, v);
  return h;
}

describe('passthroughHeaders relays the preview verdict the studio panel reads', () => {
  it('forwards X-Blend-Applied and X-Render-Decisions alongside the byte headers', () => {
    const out = passthroughHeaders(upstreamOf({
      'Content-Type': 'image/jpeg',
      'X-Blend-Applied': 'true',
      'X-Render-Decisions': encodeURIComponent(JSON.stringify({ subjectFill: 'kept' })),
    }));
    expect(out['X-Blend-Applied']).toBe('true');
    expect(out['X-Render-Decisions']).toBe(encodeURIComponent(JSON.stringify({ subjectFill: 'kept' })));
    expect(out['Content-Type']).toBe('image/jpeg');
  });

  it('keeps the verdict out when the upstream did not send one, without inventing a value', () => {
    const out = passthroughHeaders(upstreamOf({ 'Content-Type': 'image/jpeg' }));
    expect(out).not.toHaveProperty('X-Blend-Applied');
    expect(out).not.toHaveProperty('X-Render-Decisions');
  });

  it('still refuses to relay ambient upstream headers — the allowlist got two entries, not a policy change', () => {
    const out = passthroughHeaders(upstreamOf({
      'Set-Cookie': 'sb-access-token=secret; Path=/; HttpOnly',
      'WWW-Authenticate': 'Bearer realm="upstream"',
      'X-Blend-Applied': 'true',
    }));
    expect(out).not.toHaveProperty('Set-Cookie');
    expect(out).not.toHaveProperty('WWW-Authenticate');
    expect(out['X-Blend-Applied']).toBe('true');
  });
});

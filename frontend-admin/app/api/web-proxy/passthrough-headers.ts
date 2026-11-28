/**
 * The headers that describe the bytes being relayed, plus the two headers that
 * annotate them, and nothing else.
 *
 * The proxy forwards the body verbatim, so the headers a client needs to read
 * that body correctly have to travel with it: `Content-Type` says what the
 * bytes are, `Content-Range` is what makes a 206 legal (a 206 without it is a
 * protocol error the media element rejects outright), `Accept-Ranges` tells the
 * player it may seek, and `Content-Disposition` is the difference between the
 * console's Download button saving a beat and opening one.
 *
 * `X-Blend-Applied` / `X-Render-Decisions` are the studio preview route's
 * verdict (frontend-web `[templateId]/preview/route.ts` sets both): the panel
 * renders "blend declined — the compositor answered with the plain paste" from
 * the first and the per-knob decision list from the second. They are set by our
 * own frontend-web route, not by anything ambient, so relaying them cannot leak
 * another origin's state — but they are still allowlisted rather than copied,
 * because a header name that stops being ours should stop travelling.
 *
 * Deliberately an allowlist rather than a copy of everything upstream returned:
 * this proxy talks to frontend-web with the admin session bearer attached, and
 * relaying a `set-cookie` — or any other header the upstream sets for its own
 * origin — back through a console response would put a second credential in the
 * browser that nothing here decided to issue.
 *
 * Owns its own module (not a private function of the catch-all route) so the
 * tests can import it without fighting the `[...path]` segment in the resolver.
 */
export function passthroughHeaders(upstream: Headers): Record<string, string> {
  const out: Record<string, string> = {
    'Content-Type': upstream.get('content-type') || 'application/json',
  };
  for (const name of ['Content-Range', 'Accept-Ranges', 'Content-Disposition', 'X-Blend-Applied', 'X-Render-Decisions'] as const) {
    const value = upstream.get(name.toLowerCase());
    if (value) out[name] = value;
  }
  return out;
}

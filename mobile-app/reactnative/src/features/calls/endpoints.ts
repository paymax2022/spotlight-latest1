// Which resource a free (unpriced) call hangs off, and where the server mounts it.
//
// Six Go handlers own these routes; this file is the mobile mirror of that table,
// so a screen never hand-writes a path and a backend move is one diff to fix. The
// rail behind them names rooms `call-<namespace>-<id>` and refuses anything outside
// this list: telemedicine and vet are NOT call kinds because their room is bought
// through /api/v1/consult/sessions/:id/join, and a second door would bypass the
// billing gate.

export const CALL_KINDS = ['ride', 'ride-driver', 'food', 'pharmacy', 'lab', 'connect'] as const;

export type CallKind = (typeof CALL_KINDS)[number];

/** The two modes the rail validates; anything else is a 400 before the SFU is touched. */
export type CallMode = 'voice' | 'video';

/** Collection segment per kind — the id is appended, then `/call`. */
const PATH: Record<CallKind, string> = {
  ride: '/api/finance/mobility/trips',
  'ride-driver': '/api/finance/driver/trips',
  food: '/api/finance/restaurant/orders',
  pharmacy: '/api/finance/health/pharmacy/orders',
  lab: '/api/finance/health/lab/orders',
  connect: '/api/v1/connect/conversations',
};

/** How the user refers to the resource, for error copy. */
const LABEL: Record<CallKind, string> = {
  ride: 'this trip',
  'ride-driver': 'this trip',
  food: 'this order',
  pharmacy: 'this order',
  lab: 'this order',
  connect: 'this match',
};

/** The entry-point caption, worded from the side of the screen that shows it. */
const ACTION_LABEL: Record<CallKind, string> = {
  ride: 'Call driver',
  'ride-driver': 'Call rider',
  food: 'Call about this order',
  pharmacy: 'Call about this order',
  lab: 'Call about this order',
  connect: 'Call',
};

export function isCallKind(value: unknown): value is CallKind {
  return typeof value === 'string' && (CALL_KINDS as readonly string[]).includes(value);
}

export function callUrl(kind: CallKind, id: string): string {
  return `${PATH[kind]}/${encodeURIComponent(id)}/call`;
}

export function callLabel(kind: CallKind): string {
  return LABEL[kind];
}

export function callActionLabel(kind: CallKind): string {
  return ACTION_LABEL[kind];
}

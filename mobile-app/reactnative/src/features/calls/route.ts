// /call/[module]/[id] is one screen for six modules, so the route values have to
// become a validated target before anything is posted. Two rules: a module outside
// the table never reaches the network (it is the app's only typo guard), and a mode
// the rail would refuse with a 400 degrades to voice instead of failing the call.

import { isCallKind, type CallKind, type CallMode } from './endpoints';

export interface CallTarget {
  kind: CallKind;
  id: string;
  mode: CallMode;
}

type RouteValues = Record<string, string | string[] | undefined> | undefined;

function one(value: string | string[] | undefined): string {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' ? first : '';
}

export function parseCallRoute(params?: RouteValues, query?: RouteValues): CallTarget | null {
  const module = one(params?.module);
  const id = one(params?.id).trim();
  if (!isCallKind(module) || id === '') return null;
  return { kind: module, id, mode: one(query?.mode) === 'video' ? 'video' : 'voice' };
}

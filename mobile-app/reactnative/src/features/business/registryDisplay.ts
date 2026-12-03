// Registry presentation labels — shared by every /profile/business/registry screen so one
// service key reads the same way on a hub row, a price list and a receipt.
//
// Deliberately label-only: no amounts live here. The ₦20,000 / ₦100,000 figures are rows in
// public.business_registry_prices that an admin can change, so a label module that carried a
// number would be a second source of truth for money. See FeeBreakdown.tsx.

import type { StatusChip, StatusTone } from './statusDisplay';
import type { RegistryEngine, RegistryTaskStatus } from '@/types/registry';

export const REGISTRY_STATUS_DISPLAY: Record<RegistryTaskStatus, StatusChip> = {
  draft:          { label: 'Draft',           tone: 'neutral' },
  in_progress:    { label: 'In progress',     tone: 'pending' },
  awaiting_query: { label: 'CAC has queries', tone: 'danger' },
  paid:           { label: 'Paid',            tone: 'pending' },
  submitted:      { label: 'Submitted',       tone: 'pending' },
  approved:       { label: 'Approved',        tone: 'success' },
  delivered:      { label: 'Delivered',       tone: 'success' },
  rejected:       { label: 'Rejected',        tone: 'danger' },
  failed:         { label: 'Failed',          tone: 'danger' },
  cancelled:      { label: 'Cancelled',       tone: 'neutral' },
};

/** The API types `status` as a string, so an unknown value must still render readably. */
export function registryStatusChip(status: string): StatusChip {
  const known = REGISTRY_STATUS_DISPLAY[status as RegistryTaskStatus];
  if (known) return known;
  return { label: status ? status.replace(/_/g, ' ') : 'Unknown', tone: 'neutral' };
}

export const REGISTRY_ENGINE_LABEL: Record<RegistryEngine, string> = {
  bn:            'Business name registration',
  llc:           'Limited company registration',
  annual_returns: 'Annual returns filing',
  vrc:           'Vendor verification report',
  lookup:        'Registry lookup',
};

export function registryEngineLabel(engine: string): string {
  return REGISTRY_ENGINE_LABEL[engine as RegistryEngine] ?? engine.replace(/_/g, ' ');
}

/**
 * One label per priced rail. The keys mirror internal/business/pricing.go; a rail that arrives
 * here without a label still renders its key rather than an empty row, because the server's
 * fail-closed 503 names that key and the member needs to see the same words.
 */
export const REGISTRY_SERVICE_LABEL: Record<string, string> = {
  bn_registration:         'Business name registration',
  llc_registration:        'Limited company (LLC) registration',
  single_service:          'Single search (company view)',
  status_report:           'Company status report',
  generate_tin:            'Generate TIN',
  annual_returns_filing:   'Annual returns filing',
  vrc_company:             'VRC — company particulars',
  vrc_affiliates:          'VRC — directors & secretaries',
  vrc_share_capital:       'VRC — share capital',
  vrc_share_distribution:  'VRC — shareholder distribution',
  vrc_charges:             'VRC — charge on assets',
  vrc_winding_up:          'VRC — winding-up / insolvency',
  vrc_certificate:         'VRC — certificate',
  vrc_status_report:       'VRC — status report',
};

export function registryServiceLabel(serviceKey: string): string {
  return REGISTRY_SERVICE_LABEL[serviceKey] ?? serviceKey.replace(/_/g, ' ');
}

/** Tone for a CAC entity verdict, so "ACTIVE" and "INACTIVE" are not both green. */
export function entityStatusTone(status?: string): StatusTone {
  const s = (status ?? '').toUpperCase();
  if (s === 'ACTIVE' || s === 'LIVE') return 'success';
  if (s === 'INACTIVE' || s === 'DISSOLVED' || s === 'WOUND UP') return 'danger';
  if (!s) return 'neutral';
  return 'pending';
}

/** CAC returns affiliation roles as a list; a person is usually DIRECTOR + SHAREHOLDER. */
export function rolesLabel(roles?: string[]): string {
  if (!roles || !roles.length) return '—';
  return roles.map((r) => r.charAt(0) + r.slice(1).toLowerCase()).join(' · ');
}

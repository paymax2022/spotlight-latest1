import { describe, expect, it } from 'vitest';
import { fakeDb } from '../academy/fakeDb';
import { settleSelfEnrolment, settleSelfEnrolmentByApplication } from '@/src/server/services/academy/directEnrol';

describe('settleSelfEnrolment', () => {
  it('maps the RPC scalar and returns the application id on approval', async () => {
    const db = fakeDb({
      academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'paid' }],
    });
    db.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    const res = await settleSelfEnrolment(db, 'e1');
    expect(res).toEqual({ result: 'approved', applicationId: 'a1' });
    expect(db.rpcCalls[0]).toEqual({ fn: 'confirm_direct_enrolment', args: { p_enrolment_id: 'e1' } });
  });

  it('RPC error never claims approval', async () => {
    const db = fakeDb({});
    db.setRpc('confirm_direct_enrolment', () => ({ data: null, error: { message: 'boom' } }));
    const res = await settleSelfEnrolment(db, 'e1');
    expect(res).toEqual({ result: 'unpaid' });
  });
});

describe('settleSelfEnrolmentByApplication', () => {
  it('is a no-op for ordinary applications', async () => {
    const db = fakeDb({ academy_self_enrolments: [] });
    expect(await settleSelfEnrolmentByApplication(db, 'a-plain')).toBe('not_direct');
    expect(db.rpcCalls).toHaveLength(0);
  });

  it('settles a pending direct enrolment and skips paid ones', async () => {
    const pending = fakeDb({ academy_self_enrolments: [{ id: 'e1', application_id: 'a1', status: 'pending' }] });
    pending.setRpc('confirm_direct_enrolment', () => ({ data: 'approved', error: null }));
    expect(await settleSelfEnrolmentByApplication(pending, 'a1')).toBe('approved');
    expect(pending.rpcCalls).toHaveLength(1);

    const paid = fakeDb({ academy_self_enrolments: [{ id: 'e2', application_id: 'a2', status: 'paid' }] });
    expect(await settleSelfEnrolmentByApplication(paid, 'a2')).toBe('noop');
    expect(paid.rpcCalls).toHaveLength(0);
  });

  it('admin-held statuses (expired/flagged/captured_no_seat) are never auto-settled', async () => {
    const db = fakeDb({ academy_self_enrolments: [{ id: 'e3', application_id: 'a3', status: 'captured_no_seat' }] });
    expect(await settleSelfEnrolmentByApplication(db, 'a3')).toBe('captured_no_seat');
    expect(db.rpcCalls).toHaveLength(0);
  });
});

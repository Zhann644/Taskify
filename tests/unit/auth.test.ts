import { describe, expect, it } from 'vitest';
import { Auth } from '../../src/server/auth';

describe('Auth', () => {
  it('authenticates the admin token and rejects others', () => {
    const auth = new Auth('admin-secret');

    expect(auth.authenticate('Bearer admin-secret')).toEqual({ role: 'admin' });
    expect(auth.authenticate('bearer admin-secret')).toEqual({ role: 'admin' });
    expect(auth.authenticate('Bearer wrong')).toBeNull();
    expect(auth.authenticate(undefined)).toBeNull();
    expect(auth.authenticate('Basic admin-secret')).toBeNull();
  });

  it('registers task tokens scoped to one task and revokes them', () => {
    const auth = new Auth('admin-secret');
    auth.registerTaskToken('task-secret-one', 't_aaa111');
    auth.registerTaskToken('task-secret-two', 't_bbb222');

    expect(auth.authenticate('Bearer task-secret-one')).toEqual({ role: 'task', taskId: 't_aaa111' });
    expect(auth.authenticate('Bearer task-secret-two')).toEqual({ role: 'task', taskId: 't_bbb222' });

    auth.revokeTaskToken('task-secret-one');
    expect(auth.authenticate('Bearer task-secret-one')).toBeNull();

    auth.revokeTaskId('t_bbb222');
    expect(auth.authenticate('Bearer task-secret-two')).toBeNull();
  });
});

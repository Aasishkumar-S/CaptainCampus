import { describe, expect, it } from 'vitest';
import { adminProfile, classifySessionError, signInMessage } from './adminSession';

const user = { uid: 'test-admin', displayName: 'Admin', email: 'admin@example.test', photoURL: null };

describe('admin session authorization', () => {
  it.each(['admin', 'super_admin'] as const)('accepts active %s profiles', (role) => {
    expect(adminProfile(user, { role, status: 'active' })).toMatchObject({ role, userId: user.uid });
  });

  it('denies missing profiles, non-admin roles, and suspended accounts', () => {
    expect(adminProfile(user, undefined)).toBeNull();
    expect(adminProfile(user, { role: 'student' })).toBeNull();
    expect(adminProfile(user, { role: 'admin', status: 'suspended' })).toBeNull();
    expect(adminProfile(user, { role: 'super_admin', status: 'inactive' })).toBeNull();
  });

  it('separates transient profile failures from confirmed access failures', () => {
    expect(classifySessionError({ code: 'unavailable' }).status).toBe('offline');
    expect(classifySessionError({ code: 'deadline-exceeded' }).status).toBe('retry');
    expect(classifySessionError({ code: 'permission-denied' }).status).toBe('unauthorized');
    expect(classifySessionError({ code: 'auth/user-token-expired' }).status).toBe('unauthorized');
  });

  it('uses friendly sign-in messages without displaying provider diagnostics', () => {
    expect(signInMessage({ code: 'auth/invalid-credential' })).toBe('Invalid email or password.');
    expect(signInMessage({ message: 'synthetic private detail' })).not.toContain('synthetic private detail');
  });
});

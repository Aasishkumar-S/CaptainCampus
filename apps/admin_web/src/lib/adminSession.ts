import type { UserProfile } from '@captain-campus/shared_types';

export type SessionStatus = 'loading' | 'signed-out' | 'authorized' | 'unauthorized' | 'offline' | 'retry';

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : '';
}

export function classifySessionError(error: unknown): { status: 'unauthorized' | 'offline' | 'retry'; message: string } {
  switch (errorCode(error)) {
    case 'permission-denied':
    case 'unauthenticated':
    case 'auth/user-disabled':
    case 'auth/user-token-expired':
    case 'auth/invalid-user-token':
      return { status: 'unauthorized', message: 'Admin access could not be verified for this account.' };
    case 'unavailable':
    case 'auth/network-request-failed':
      return { status: 'offline', message: 'You appear to be offline. Reconnect to verify admin access.' };
    default:
      return { status: 'retry', message: 'Admin access could not be checked. Try again.' };
  }
}

export function signInMessage(error: unknown): string {
  switch (errorCode(error)) {
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password.';
    case 'auth/user-disabled':
      return 'This account is disabled.';
    case 'auth/network-request-failed':
      return 'Could not reach the sign-in service. Check your connection.';
    case 'auth/too-many-requests':
      return 'Too many sign-in attempts. Try again later.';
    case 'auth/web-storage-unsupported':
      return 'Your browser is blocking session storage. Enable storage or try another browser.';
    default:
      return 'Could not sign in. Try again.';
  }
}

export function adminProfile(
  user: { uid: string; displayName: string | null; email: string | null; photoURL: string | null },
  data: (Partial<UserProfile> & { status?: string }) | undefined,
): UserProfile | null {
  if (!data || (data.role !== 'admin' && data.role !== 'super_admin')
      || (data.status !== undefined && data.status !== 'active')) return null;
  return {
    userId: user.uid,
    role: data.role,
    name: data.name || user.displayName || 'Admin User',
    email: user.email || '',
    photoUrl: data.photoUrl || user.photoURL || undefined,
  };
}

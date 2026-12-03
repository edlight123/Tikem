/**
 * Change password, the rules of the website's ChangePasswordPanel
 * (components/auth/ChangePasswordPanel.tsx): Firebase holds the password, so
 * the change runs on the client (reauthenticate, then updatePassword) in the
 * app exactly as on the site. Pure helpers here; the screen does the calls.
 */

export const PASSWORD_MIN_LENGTH = 8;

export type PasswordChangeError =
  | 'tooShort'
  | 'mismatch'
  | 'wrongCurrent'
  | 'tooMany'
  | 'weak'
  | 'signedOut'
  | 'failed';

/** The form's own checks, before any network call. */
export function checkPasswordChange(current: string, next: string, confirm: string): PasswordChangeError | null {
  if (!current) return 'wrongCurrent';
  if (next.length < PASSWORD_MIN_LENGTH) return 'tooShort';
  if (next !== confirm) return 'mismatch';
  return null;
}

/** A Firebase auth error code, as the message key the form shows. */
export function passwordChangeErrorFor(code: unknown): PasswordChangeError {
  const c = String(code || '');
  if (c === 'auth/wrong-password' || c === 'auth/invalid-credential' || c === 'auth/invalid-login-credentials') return 'wrongCurrent';
  if (c === 'auth/too-many-requests') return 'tooMany';
  if (c === 'auth/weak-password' || c === 'auth/password-does-not-meet-requirements') return 'weak';
  if (c === 'auth/requires-recent-login' || c === 'auth/user-token-expired') return 'signedOut';
  return 'failed';
}

/** True when the account signs in with a password (not only Google / Apple / phone). */
export function hasPasswordProvider(providerData: ReadonlyArray<{ providerId?: string | null } | null> | null | undefined): boolean {
  return (providerData || []).some((p) => p?.providerId === 'password');
}

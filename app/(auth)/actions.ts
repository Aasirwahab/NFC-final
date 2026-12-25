'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { APPROVAL_UNAVAILABLE_MESSAGE, INVITE_ONLY_MESSAGE } from '@/lib/auth/access-copy';
import { emailMayUseApp } from '@/lib/auth/approval';
import { isPwnedPassword, PWNED_PASSWORD_MESSAGE } from '@/lib/auth/pwned';
import { invitePath, safeNextPath } from '@/lib/auth/safe-next';
import { isStaffEmail } from '@/lib/auth/staff-check';
import { createAuthClient } from '@/lib/db/server';
import { env } from '@/lib/env';
import { serviceClient } from '@/lib/db/service';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';
import {
  type AuthFormState,
  resetCodeSchema,
  resetRequestSchema,
  signInSchema,
  signUpSchema,
  updatePasswordSchema,
} from '@/lib/schemas/auth';

function safeNext(value: FormDataEntryValue | null): string {
  return safeNextPath(value);
}

/** Someone invited to a team goes back to the invite; everyone else starts on Today. */
function afterSignUp(formData: FormData): string {
  return (env.TEAMS_ENABLED && invitePath(formData.get('next'))) || '/dashboard';
}

const SIGN_IN_BLOCKED = 'That email and password do not match an account.';
const SIGN_UP_BLOCKED = 'Could not create the account. Try again in a few minutes.';

/** True when either the per-IP or the per-IP+email limit is spent. */
async function authBlocked(kind: 'SignIn' | 'SignUp', email: string): Promise<boolean> {
  const ip = clientIp(await headers());
  const byIp = await checkRateLimit(`auth${kind}`, ip);
  if (!byIp.allowed) return true;
  const byEmail = await checkRateLimit(`auth${kind}Email`, `${ip}:${email.trim().toLowerCase()}`);
  return !byEmail.allowed;
}

export async function signInAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = signInSchema.safeParse({
    email: formData.get('email'),
    password: formData.get('password'),
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Check the form and try again.' };
  }

  if (await authBlocked('SignIn', parsed.data.email)) return { error: SIGN_IN_BLOCKED };

  const supabase = await createAuthClient();
  const { data, error } = await supabase.auth.signInWithPassword(parsed.data);

  // Only reachable with the right password, so it says nothing about who has an account.
  if (error?.code === 'email_not_confirmed') {
    return { error: 'Confirm your email address first.', confirmEmail: true };
  }

  if (error) {
    // Deliberately identical for a wrong password and an unknown address: the
    // difference tells an attacker which emails have accounts.
    return { error: 'That email and password do not match an account.' };
  }

  // Staff land in the operator console unless they were sent somewhere specific
  // (the proxy sets `next` when it bounces a signed-out visitor).
  const requested = formData.get('next');
  const wentSomewhere = safeNextPath(requested, '') !== '';
  if (!wentSomewhere && isStaffEmail(data.user?.email, env.STAFF_EMAILS)) redirect('/ops');

  redirect(safeNext(requested));
}

export async function signUpAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = signUpSchema.safeParse({
    fullName: formData.get('fullName'),
    email: formData.get('email'),
    password: formData.get('password'),
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Check the form and try again.' };
  }

  if (await authBlocked('SignUp', parsed.data.email)) return { error: SIGN_UP_BLOCKED };

  // Invitation-only early access. The answer is the same whether or not this
  // address has asked for access, so the form cannot be used to find out who has.
  const approval = await emailMayUseApp(parsed.data.email);
  if (approval === null) return { error: APPROVAL_UNAVAILABLE_MESSAGE };
  if (!approval) {
    return { error: INVITE_ONLY_MESSAGE, requestAccess: true };
  }

  if (await isPwnedPassword(parsed.data.password)) return { error: PWNED_PASSWORD_MESSAGE };

  const supabase = await createAuthClient();
  const { data, error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error || !data.user) {
    // Never the provider's text: it can say whether an address already has an account.
    return { error: 'Could not create the account.' };
  }

  // An address that already has an account comes back with no identities. Writing a
  // profile for it would overwrite the real owner's name.
  if (data.user.identities?.length === 0) return signUpCodeSent(parsed.data.email);

  // The profile is written with the service role because sign-up may not return a
  // session at all when email confirmation is on, and the rep's name is needed on
  // the prospect page either way.
  const { error: profileError } = await serviceClient()
    .from('profiles')
    .upsert({ id: data.user.id, full_name: parsed.data.fullName }, { onConflict: 'id' });

  if (profileError) {
    return { error: 'Account created, but your profile could not be saved. Try signing in.' };
  }

  if (!data.session) return signUpCodeSent(parsed.data.email);

  redirect(afterSignUp(formData));
}

/** The same words whether or not the address has an account (or the limit was hit). */
const RESET_NOTICE =
  'If that address has an account, we have emailed it a code. Enter it below to choose a new password.';

export async function requestPasswordResetAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = resetRequestSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' };
  }

  // The sign-in limits apply: a reset form must not be a cheaper way to hammer one address.
  const answer = { notice: RESET_NOTICE, sentTo: parsed.data.email };
  if (await authBlocked('SignIn', parsed.data.email)) return answer;

  const supabase = await createAuthClient();
  // The provider's answer is ignored: it can say whether an address has an account.
  // redirectTo still serves an email template that sends a link instead of the code.
  await supabase.auth
    .resetPasswordForEmail(parsed.data.email, {
      redirectTo: `${new URL(env.NEXT_PUBLIC_APP_URL).origin}/update-password/confirm`,
    })
    .catch(() => undefined);

  return answer;
}

const CODE_WRONG = 'That code is wrong or has expired. Check the latest email, or send a new code.';

/**
 * Checks a code from an email and, when it is right, signs the rep in and moves on.
 * Unlike a link, a code cannot be spent by a mail scanner opening it first, and it works
 * on any device. The sign-in limits apply, so the code cannot be guessed by trying many.
 */
async function verifyEmailCode(
  formData: FormData,
  type: 'recovery' | 'email',
  next: string,
): Promise<AuthFormState> {
  const email = String(formData.get('email') ?? '');
  const parsed = resetCodeSchema.safeParse({ email, code: formData.get('code') ?? '' });
  if (!parsed.success) {
    return {
      error: parsed.error.issues[0]?.message ?? 'Enter the code from the email.',
      sentTo: email,
    };
  }

  // Per IP and email, then per email alone: guesses spread over many IPs still run out.
  const byEmail = await checkRateLimit('authCodeEmail', parsed.data.email.trim().toLowerCase());
  if (!byEmail.allowed || (await authBlocked('SignIn', parsed.data.email))) {
    return { error: CODE_WRONG, sentTo: parsed.data.email };
  }

  const supabase = await createAuthClient();
  const { error } = await supabase.auth
    .verifyOtp({ email: parsed.data.email, token: parsed.data.code, type })
    .catch(() => ({ error: true }));
  if (error) return { error: CODE_WRONG, sentTo: parsed.data.email };

  redirect(next);
}

/** The code from the reset email signs the rep in for one purpose: choosing a new password. */
export async function verifyResetCodeAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  return verifyEmailCode(formData, 'recovery', '/update-password');
}

/** The same words whether or not the address has an account, or is already confirmed. */
function signUpCodeSent(email: string): AuthFormState {
  return {
    notice: 'We have emailed you a code. Enter it below to confirm your address.',
    sentTo: email,
  };
}

/** The code from the sign-up email confirms the address and signs the rep in. */
export async function verifySignUpCodeAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  return verifyEmailCode(formData, 'email', afterSignUp(formData));
}

/** Sends the sign-up code again, for a lost email or a rep who left before entering it. */
export async function resendSignUpCodeAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = resetRequestSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' };
  }

  if (await authBlocked('SignUp', parsed.data.email)) return signUpCodeSent(parsed.data.email);

  const supabase = await createAuthClient();
  // The provider's answer is ignored: it can say whether an address has an account.
  await supabase.auth.resend({ type: 'signup', email: parsed.data.email }).catch(() => undefined);

  return signUpCodeSent(parsed.data.email);
}

export async function updatePasswordAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = updatePasswordSchema.safeParse({
    password: formData.get('password'),
    confirm: formData.get('confirm'),
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Check the form and try again.' };
  }

  const supabase = await createAuthClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: 'Your reset has expired. Ask for a new code from the sign-in page.' };

  if (await isPwnedPassword(parsed.data.password)) return { error: PWNED_PASSWORD_MESSAGE };

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { error: 'Could not change the password. Try again, or ask for a new code.' };

  redirect('/dashboard');
}

export async function signOutAction() {
  const supabase = await createAuthClient();
  const { error } = await supabase.auth.signOut();
  if (error) throw new Error('Sign out failed');
  // On a shared device the next person's tap must not be mistaken for this rep's own.
  (await cookies()).delete(REP_DEVICE_COOKIE);
  redirect('/sign-in');
}

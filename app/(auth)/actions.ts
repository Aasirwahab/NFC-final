'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { REP_DEVICE_COOKIE } from '@/lib/domain/audience';
import { APPROVAL_UNAVAILABLE_MESSAGE, INVITE_ONLY_MESSAGE } from '@/lib/auth/access-copy';
import { emailMayUseApp } from '@/lib/auth/approval';
import { isPwnedPassword, PWNED_PASSWORD_MESSAGE } from '@/lib/auth/pwned';
import { safeNextPath } from '@/lib/auth/safe-next';
import { isStaffEmail } from '@/lib/auth/staff-check';
import { createAuthClient } from '@/lib/db/server';
import { env } from '@/lib/env';
import { serviceClient } from '@/lib/db/service';
import { checkRateLimit, clientIp } from '@/lib/security/rate-limit';
import {
  type AuthFormState,
  resetRequestSchema,
  signInSchema,
  signUpSchema,
  updatePasswordSchema,
} from '@/lib/schemas/auth';

function safeNext(value: FormDataEntryValue | null): string {
  return safeNextPath(value);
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
  if (data.user.identities?.length === 0) {
    return { notice: 'Check your email to confirm the address, then sign in.' };
  }

  // The profile is written with the service role because sign-up may not return a
  // session at all when email confirmation is on, and the rep's name is needed on
  // the prospect page either way.
  const { error: profileError } = await serviceClient()
    .from('profiles')
    .upsert({ id: data.user.id, full_name: parsed.data.fullName }, { onConflict: 'id' });

  if (profileError) {
    return { error: 'Account created, but your profile could not be saved. Try signing in.' };
  }

  if (!data.session) {
    return { notice: 'Check your email to confirm the address, then sign in.' };
  }

  redirect('/dashboard');
}

/** The same words whether or not the address has an account (or the limit was hit). */
const RESET_NOTICE =
  'If that address has an account, we have emailed a link to choose a new password.';

export async function requestPasswordResetAction(
  _previous: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = resetRequestSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' };
  }

  // The sign-in limits apply: a reset form must not be a cheaper way to hammer one address.
  if (await authBlocked('SignIn', parsed.data.email)) return { notice: RESET_NOTICE };

  const supabase = await createAuthClient();
  // The provider's answer is ignored: it can say whether an address has an account.
  await supabase.auth
    .resetPasswordForEmail(parsed.data.email, {
      redirectTo: `${new URL(env.NEXT_PUBLIC_APP_URL).origin}/update-password/confirm`,
    })
    .catch(() => undefined);

  return { notice: RESET_NOTICE };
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
  if (!user) return { error: 'This link has expired. Ask for a new one from the sign-in page.' };

  if (await isPwnedPassword(parsed.data.password)) return { error: PWNED_PASSWORD_MESSAGE };

  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { error: 'Could not change the password. Try again, or ask for a new link.' };

  redirect('/dashboard');
}

export async function signOutAction() {
  const supabase = await createAuthClient();
  await supabase.auth.signOut();
  // On a shared device the next person's tap must not be mistaken for this rep's own.
  (await cookies()).delete(REP_DEVICE_COOKIE);
  redirect('/sign-in');
}

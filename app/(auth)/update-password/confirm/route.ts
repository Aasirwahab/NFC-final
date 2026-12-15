import { NextResponse, type NextRequest } from 'next/server';
import { createAuthClient } from '@/lib/db/server';

/**
 * The link in the password-reset email lands here with a one-time `code`. It is exchanged for a
 * session (the same browser that asked for the link holds the matching verifier), then the rep
 * is sent to choose a new password. Anything else goes to the page that explains the link expired.
 */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const target = request.nextUrl.clone();
  target.search = '';
  target.pathname = '/update-password';

  if (code) {
    const supabase = await createAuthClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(target);
  }
  // No session was made: the page shows "this link has expired".
  return NextResponse.redirect(target);
}

import type { Email } from './tap-alert';

/** The email a person gets when staff approve their early access. PURE. */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function accessApprovedEmail(input: { signUpUrl: string }): Email {
  const first = 'Set up your profile, then show My QR to your first prospect.';
  return {
    subject: "You're in: INSIGNAR early access",
    text: [
      'Your INSIGNAR early access is approved.',
      '',
      `Sign up: ${input.signUpUrl}`,
      '',
      first,
      '',
      '— INSIGNAR',
    ].join('\n'),
    html: [
      '<p>Your INSIGNAR early access is approved.</p>',
      `<p><a href="${escapeHtml(input.signUpUrl)}">Sign up</a></p>`,
      `<p>${first}</p>`,
      '<p>— INSIGNAR</p>',
    ].join('\n'),
  };
}

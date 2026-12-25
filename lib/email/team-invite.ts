import type { Email } from './tap-alert';

/** The invite to a team. The names are typed by people, so the HTML escapes them. PURE. */

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function teamInviteEmail({ team, url }: { team: string; url: string }): Email {
  // One line, whatever the team is called: a subject cannot hold a line break.
  const name = team.replace(/\s+/g, ' ').trim();
  const about = 'See what your manager will and will not see before you join.';
  const ends = 'The link works once, for this address, for 7 days.';
  return {
    subject: `Join ${name} on INSIGNAR`,
    text: [`You're invited to join ${name} on INSIGNAR.`, about, '', url, '', ends].join('\n'),
    html: [
      `<p>You're invited to join ${escapeHtml(name)} on INSIGNAR.</p>`,
      `<p>${about}</p>`,
      `<p><a href="${escapeHtml(url)}">See the invite</a></p>`,
      `<p>${ends}</p>`,
    ].join('\n'),
  };
}

import { splitContact } from './onboarding';
export function setupContact(
  before: { contact_email: string | null; phone: string | null } | null,
  displayed: string,
  contactText: string,
) {
  const contact = splitContact(contactText);
  const channels = ['contact_email', 'phone'] as const;
  const contactPatch: { contact_email?: string | null; phone?: string | null } = {};
  if (contactText !== displayed) {
    const shown = channels.find((channel) => before?.[channel]?.trim() === displayed);
    for (const channel of channels) {
      const existing = before?.[channel]?.trim() ?? '';
      const submitted = contact?.[channel] ?? '';
      if (existing === submitted) continue;
      if (existing && channel !== shown) {
        if (submitted)
          return {
            ok: false,
            errors: {
              contact: `Edit your saved ${channel === 'phone' ? 'phone' : 'email'} in Settings.`,
            },
          };
        continue;
      }
      contactPatch[channel] = submitted || null;
    }
  }

  return { ok: true, patch: contactPatch } as const;
}

export function hasContact(input: {
  phone: string;
  email: string;
  linkedin: string;
  submittedPhone?: string | null;
  submittedEmail?: string | null;
}): boolean {
  return [
    input.phone,
    input.email,
    input.linkedin,
    input.submittedPhone,
    input.submittedEmail,
  ].some((value) => Boolean(value?.trim()));
}

export function leadSaveError(input: {
  name: string;
  company: string;
  note: string;
  topic: string;
  problems: string[];
  phone: string;
  email: string;
  linkedin: string;
  website: string;
}): string | null {
  if (
    !input.email.trim() &&
    !input.phone.trim() &&
    !input.linkedin.trim() &&
    !input.website.trim() &&
    !input.name.trim() &&
    !input.company.trim() &&
    !input.note.trim() &&
    !input.topic.trim() &&
    input.problems.length === 0
  )
    return 'Add a name, company or note before saving.';
  if (
    input.phone.trim() &&
    (!/^[+\d\s().-]+$/.test(input.phone.trim()) || input.phone.replace(/\D/g, '').length < 7)
  )
    return 'Enter a valid phone number.';
  return null;
}

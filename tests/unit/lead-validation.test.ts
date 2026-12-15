import { expect, it } from 'vitest';
import { leadSaveError } from '@/lib/capture/lead-validation';

const empty = {
  name: '',
  company: '',
  note: '',
  topic: '',
  problems: [],
  phone: '',
  email: '',
  linkedin: '',
  website: '',
};
it('requires identifying context and rejects invalid phone numbers', () => {
  expect(leadSaveError(empty)).toMatch(/name, company or note/);
  expect(leadSaveError({ ...empty, email: 'sam@example.com' })).toBeNull();
  expect(leadSaveError({ ...empty, phone: '+44 7700 900123' })).toBeNull();
  expect(leadSaveError({ ...empty, note: 'Met at an event' })).toBeNull();
  expect(leadSaveError({ ...empty, name: 'Sam', phone: 'abc' })).toMatch(/phone/);
  expect(leadSaveError({ ...empty, name: 'Sam', phone: '+44 7700 900123' })).toBeNull();
});

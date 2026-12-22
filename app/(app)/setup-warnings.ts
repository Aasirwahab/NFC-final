import { parseBookingUrl } from '@/lib/booking/link';
import { emailConfigured } from '@/lib/email/mailer';

export function repSetupWarnings(bookingUrl: string | null | undefined) {
  const warnings = [];
  if (!parseBookingUrl(bookingUrl)) warnings.push('Add a booking link');
  if (!emailConfigured()) warnings.push('Email alerts off');
  return warnings;
}

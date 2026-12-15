import { Mail, MessageCircle, Phone } from 'lucide-react';
import { emailHref, phoneHref, whatsappHref } from '@/lib/landing/contact-links';
import styles from './signal.module.css';

export function LeadContactActions({
  name,
  phone,
  email,
  submittedPhone,
  submittedEmail,
}: {
  name: string;
  phone?: string | null;
  email?: string | null;
  submittedPhone?: string | null;
  submittedEmail?: string | null;
}) {
  const activePhone = phoneHref(phone) ? phone : submittedPhone;
  const call = phoneHref(activePhone);
  const whatsapp = whatsappHref(activePhone);
  const mail = emailHref(email) ?? emailHref(submittedEmail);
  if (!call && !whatsapp && !mail) return null;

  return (
    <div className={styles.leadActions}>
      {call ? (
        <a className={styles.call} href={call} aria-label={`Call ${name}`}>
          <Phone size={16} aria-hidden="true" /> Call
        </a>
      ) : null}
      {whatsapp ? (
        <a href={whatsapp} aria-label={`WhatsApp ${name}`}>
          <MessageCircle size={16} aria-hidden="true" /> WhatsApp
        </a>
      ) : null}
      {mail ? (
        <a href={mail} aria-label={`Email ${name}`}>
          <Mail size={16} aria-hidden="true" /> Email
        </a>
      ) : null}
    </div>
  );
}

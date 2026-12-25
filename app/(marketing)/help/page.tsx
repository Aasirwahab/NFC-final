import { TrustCard } from '@/app/trust-card';
import styles from '@/app/trust.module.css';
import { CONTACT_EMAIL } from '../trust-details';

export const metadata = { title: 'Help' };

const questions = [
  [
    'Why am I awaiting approval?',
    'Early access is by invitation. Use the email address you applied with.',
  ],
  [
    'Where is my email code?',
    'Check spam and confirm the address is correct. Use “Send a new code” if it hasn’t arrived.',
  ],
  [
    'How do I reset my password?',
    'Choose “Forgot password?” on the sign-in screen and enter the code from your email.',
  ],
  [
    'What if my card won’t tap?',
    'Try the QR code. If that doesn’t work, ask the person who gave you the card for a fresh link.',
  ],
  [
    'Why isn’t a shared page available?',
    'The link may be inactive or the details may have been removed. Ask the person you met for a fresh link.',
  ],
  [
    'Can I edit what my card shows?',
    'Open Settings, then My profile, to edit and preview what people see.',
  ],
  ['Where do I find replies?', 'Open Today to see replies and details people have shared.'],
  [
    'How do I remove my details from a card page?',
    'Open the page in the same browser as before and choose “Remove my details” at the bottom. On another device, use the Privacy page.',
  ],
  ['Can I change my sign-in email?', 'Email changes aren’t available during early access.'],
  [
    'How do I request account deletion?',
    'In Settings, open Account and privacy, then “Request account deletion”.',
  ],
];

export default function HelpPage() {
  return (
    <TrustCard title="Help" description="Quick answers for using INSIGNAR.">
      <div className={styles.questions}>
        {questions.map(([question, answer]) => (
          <details key={question}>
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>

      <a href={`mailto:${CONTACT_EMAIL}`} className={styles.primary}>
        Email support
      </a>
    </TrustCard>
  );
}

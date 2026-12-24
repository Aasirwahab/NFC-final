import { getBusinessProfile, getProfile } from '@/lib/db/rep';
import { loadOffers } from '@/lib/rep/offer-store';
import { PRACTICE_PERSON, practicePreview } from '@/lib/rep/practice';
import s from './welcome.module.css';

export async function sampleFor(userId: string) {
  const [profile, business, { cards }] = await Promise.all([
    getProfile(userId),
    getBusinessProfile(userId),
    loadOffers(userId),
  ]);
  const name = profile?.full_name || 'Your name';
  const company = business?.company_name;
  const { offer } = practicePreview(name, company ?? null, cards);
  return { name, company, offer, photo: profile?.photo_url };
}

export function SampleMail({
  sample,
  mailbox = false,
}: {
  sample: Awaited<ReturnType<typeof sampleFor>>;
  mailbox?: boolean;
}) {
  const { offer, name } = sample;
  return (
    <article className={s.card + ' ' + s.mail} aria-label="Sample follow-up">
      <div>
        <p>Hi {PRACTICE_PERSON.first},</p>
        <p>
          Good to meet you.{' '}
          {offer?.headline ? (
            <>
              <b dir="auto">{offer.headline}</b>
              {offer.price && (
                <>
                  , <bdi>{offer.price.replace(/^From /, 'from ')}</bdi>
                </>
              )}
              .{offer.example && ' Here is the example.'}
            </>
          ) : (
            'Here is my page, whenever it suits you.'
          )}
        </p>
        {name !== 'Your name' && <p dir="auto">{name.trim().split(/\s+/)[0]}</p>}
      </div>
      {mailbox && (
        <div className={s.when}>
          Preview only<span>Nothing is sent.</span>
        </div>
      )}
    </article>
  );
}

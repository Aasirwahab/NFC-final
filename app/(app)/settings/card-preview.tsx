import styles from '../signal.module.css';

export function CardPreview({
  name,
  title,
  company,
  photoUrl,
  logoUrl,
  children,
}: {
  name: string;
  title?: string | null;
  company?: string | null;
  photoUrl?: string | null;
  logoUrl?: string | null;
  children?: React.ReactNode;
}) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
  return (
    <div className={styles.cardPreview}>
      <div className={styles.cardIdentity}>
        <span className={styles.cardAvatar} aria-hidden="true">
          {photoUrl ? (
            // The existing upload owns the image URL.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={photoUrl} alt="" width={48} height={48} />
          ) : (
            initials || '·'
          )}
        </span>
        <div className="min-w-0">
          <strong>
            <bdi>{name.trim() || 'Your name'}</bdi>
          </strong>
          <p>
            <bdi>{[title?.trim(), company?.trim()].filter(Boolean).join(' · ')}</bdi>
          </p>
        </div>
        {logoUrl ? (
          // Match the stored company logo displayed on the prospect page.
          // eslint-disable-next-line @next/next/no-img-element
          <img className={styles.cardLogo} src={logoUrl} alt="" width={48} height={48} />
        ) : null}
      </div>
      {children}
    </div>
  );
}

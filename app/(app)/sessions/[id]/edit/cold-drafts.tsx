import { visibleDrafts, draftStatus } from '@/lib/capture/phone-save';
import { leadLabel } from '@/lib/domain/lead-label';
import type { Draft } from '@/lib/offline/store';
import s from './session.module.css';
export function ColdDrafts({
  drafts,
  owner,
  open,
}: {
  drafts: Draft[];
  owner: string;
  open: (d: Draft) => void;
}) {
  const mine = visibleDrafts(owner, drafts);
  if (!mine.length) return null;
  return (
    <details className={s.panel}>
      <summary>On this phone · {mine.length}</summary>
      {mine.map((d) =>
        d.joinedTo && d.lastError === 'photos_kept' ? (
          <a className={s.row} key={d.id} href={'/sessions/' + d.joinedTo + '/edit'}>
            <bdi>{leadLabel(d.fields)}</bdi>
            <small>{draftStatus(d)}</small>
          </a>
        ) : (
          <button className={s.row} key={d.id} onClick={() => open(d)}>
            <bdi>{leadLabel(d.fields)}</bdi>
            <small>{draftStatus(d)}</small>
          </button>
        ),
      )}
    </details>
  );
}

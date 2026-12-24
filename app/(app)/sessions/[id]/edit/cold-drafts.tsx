import { visibleDrafts, draftStatus } from '@/lib/capture/phone-save';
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
        d.joinedTo ? (
          <a className={s.row} key={d.id} href={'/sessions/' + d.joinedTo + '/edit'}>
            <bdi>{d.fields.prospect_name || d.fields.prospect_company || 'Contact'}</bdi>
            <small>{draftStatus(d)}</small>
          </a>
        ) : (
          <button className={s.row} key={d.id} onClick={() => open(d)}>
            <bdi>{d.fields.prospect_name || d.fields.prospect_company || 'No name yet'}</bdi>
            <small>{draftStatus(d)}</small>
          </button>
        ),
      )}
    </details>
  );
}

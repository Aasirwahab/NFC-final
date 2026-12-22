import s from './session.module.css';
export function EditPage({ onClick }: { onClick: () => void }) {
  return (
    <button className={s.pill} onClick={onClick}>
      Edit page
    </button>
  );
}

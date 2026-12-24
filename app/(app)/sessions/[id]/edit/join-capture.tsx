import type { CaptureDuplicate } from '@/lib/capture/duplicate';
import s from './session.module.css';

export function JoinCapture({
  duplicate,
  busy,
  onJoin,
  onBack,
}: {
  duplicate: CaptureDuplicate;
  busy: boolean;
  onJoin: () => void;
  onBack: () => void;
}) {
  return (
    <div className={s.panel}>
      <p role="status">
        Already saved as <bdi>{duplicate.name}</bdi>.
      </p>
      <div className={s.row}>
        <button className={s.primary} disabled={busy} onClick={onJoin}>
          Join
        </button>
        <button className={s.link} disabled={busy} onClick={onBack}>
          Check details
        </button>
      </div>
    </div>
  );
}

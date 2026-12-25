const stepNames = [
  'auth',
  'body',
  'rate_limit',
  'budget',
  'vision',
  'primary',
  'fallback',
  'validate',
  'lookup',
  'save',
  'qr_read',
  'shrink',
  'upload_wait',
] as const;
type Step = (typeof stepNames)[number];

export function startTimer(clock = () => performance.now()) {
  const read = () => {
    try {
      const now = clock();
      return Number.isFinite(now) ? now : undefined;
    } catch {
      return undefined;
    }
  };
  const started = read();
  const steps: Partial<Record<Step, number>> = {};
  let active: Step | undefined;
  let stepStart: number | undefined;

  function record(now: number | undefined) {
    if (active === undefined || now === undefined || stepStart === undefined) return;
    const elapsed = (steps[active] ?? 0) + now - stepStart;
    if (Number.isFinite(elapsed) && elapsed >= 0) steps[active] = elapsed;
  }

  return {
    step(name: Step) {
      if (!stepNames.includes(name)) return;
      const now = read();
      record(now);
      active = name;
      stepStart = now;
    },
    endStep() {
      record(read());
      active = undefined;
    },
    finish() {
      const now = read();
      record(now);
      if (started === undefined || now === undefined) return;
      const total = now - started;
      if (Number.isFinite(total) && total >= 0) return { steps, total };
    },
  };
}

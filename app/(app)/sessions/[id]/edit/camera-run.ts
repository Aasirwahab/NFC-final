export type Picture = MediaStream | 'failed' | 'paused' | 'starting';
export class CameraRun {
  private generation = 0;
  private media?: MediaStream;
  private pending = false;
  private retried = false;
  private muted?: ReturnType<typeof setTimeout>;
  private healthy?: ReturnType<typeof setTimeout>;
  private stable() {
    clearTimeout(this.healthy);
    this.healthy = setTimeout(() => {
      this.retried = false;
    }, 10000);
  }
  constructor(
    private get: () => Promise<MediaStream>,
    private display: (value: Picture) => void,
  ) {}
  stop() {
    clearTimeout(this.muted);
    clearTimeout(this.healthy);
    ++this.generation;
    this.pending = false;
    this.media?.getTracks().forEach((t) => t.stop());
    this.media = undefined;
  }
  restart() {
    this.stop();
    if (this.retried) {
      this.display('paused');
      return;
    }
    this.retried = true;
    void this.start();
  }
  resume() {
    this.retried = false;
    void this.start();
  }
  async start() {
    if (this.pending || this.media) return;
    const token = ++this.generation;
    this.pending = true;
    this.display('starting');
    try {
      const media = await this.get();
      if (token !== this.generation) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      this.media = media;
      this.stable();
      const interrupted = () => {
        if (token === this.generation) this.restart();
      };
      for (const t of media.getTracks()) {
        t.addEventListener('ended', interrupted);
        t.addEventListener('mute', () => {
          if (token !== this.generation) return;
          clearTimeout(this.healthy);
          clearTimeout(this.muted);
          this.muted = setTimeout(() => {
            if (t.muted) interrupted();
          }, 2000);
        });
        t.addEventListener('unmute', () => {
          if (token === this.generation) {
            clearTimeout(this.muted);
            this.stable();
          }
        });
      }
      this.display(media);
    } catch {
      if (token === this.generation) this.display(this.retried ? 'paused' : 'failed');
    } finally {
      if (token === this.generation) this.pending = false;
    }
  }
}
export function steadyReader() {
  let previous: number[] | undefined,
    stable = 0,
    used = false;
  return (pixels: Uint8ClampedArray, width: number) => {
    if (used) return false;
    const values: number[] = [];
    let edges = 0,
      motion = 0;
    for (let row = 0; row < pixels.length; row += width * 16) {
      for (let i = row; i < row + width * 4; i += 16) {
        const v = (pixels[i]! + pixels[i + 1]! + pixels[i + 2]!) / 3;
        if (i > row && Math.abs(v - values[values.length - 1]!) > 28) edges++;
        if (previous) motion += Math.abs(v - previous[values.length]!);
        values.push(v);
      }
    }
    stable =
      previous?.length === values.length &&
      motion / values.length < 6 &&
      edges / values.length > 0.07
        ? stable + 1
        : 0;
    previous = values;
    used = stable >= 3;
    return used;
  };
}

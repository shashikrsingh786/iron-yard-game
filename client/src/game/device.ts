export type InputDeviceMode = 'desktop' | 'touch';

/**
 * Detects whether the current device should use touch controls (phones/tablets)
 * rather than desktop mouse+keyboard with Pointer Lock.
 */
export function detectTouchDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;

  const coarsePointer = window.matchMedia?.('(pointer: coarse)').matches ?? false;
  const noHover = window.matchMedia?.('(hover: none)').matches ?? false;
  const mobileUA = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
  const touchCapable = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

  return mobileUA || (touchCapable && (coarsePointer || noHover));
}

/**
 * Conservative performance tier for phones. Budget Android handsets usually
 * expose 4 cores / 4 GB or less; they get a lower starting render scale.
 */
export function isConstrainedMobileDevice(): boolean {
  if (!detectTouchDevice()) return false;
  const nav = navigator as Navigator & { deviceMemory?: number };
  const cores = nav.hardwareConcurrency ?? 4;
  const memory = nav.deviceMemory ?? Infinity;
  return cores <= 4 || memory <= 4;
}

export function subscribeInputModeChange(onChange: (isTouch: boolean) => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(pointer: coarse)');
  const handler = () => onChange(detectTouchDevice());
  if (mq.addEventListener) {
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }
  mq.addListener(handler);
  return () => mq.removeListener(handler);
}

/** Keep the UI at native resolution and scale only the WebGL drawing buffer.
 * Use sustained frame misses to shed work and wait for a quiet interval before
 * increasing resolution. This prevents repeated reallocations during bursts. */
export class MobileResolution {
  private elapsed = 0;
  private slowTime = 0;
  private stableTime = 0;
  private ceiling = 1;
  private floor = 0.7;

  constructor(private constrained: boolean) {}

  resize(width: number, height: number, dpr: number, current?: number): number {
    const pixels = this.constrained ? 750000 : 1600000;
    const cap = Math.sqrt(pixels / Math.max(1, width * height));
    this.ceiling = Math.min(dpr, this.constrained ? 1.35 : 2, cap);
    this.floor = Math.min(this.ceiling, this.constrained ? 0.66 : 0.78);
    this.elapsed = this.slowTime = this.stableTime = 0;
    return Math.max(this.floor, Math.min(this.ceiling, current ?? (this.constrained ? 1 : 1.3)));
  }

  sample(frameMs: number, current: number, fighting: boolean): number {
    if (frameMs <= 0 || frameMs > 160) return current;
    const weight = Math.min(45, frameMs);
    this.elapsed += weight;
    if (frameMs > 20) this.slowTime += weight;
    if (fighting) this.stableTime = 0;
    if (this.elapsed < 450) return current;

    const missed = this.slowTime / this.elapsed;
    this.stableTime = missed < 0.06 && !fighting ? this.stableTime + this.elapsed : 0;
    this.elapsed = this.slowTime = 0;
    if (missed >= 0.2) return Math.max(this.floor, current * (missed > 0.55 ? 0.79 : 0.9));
    if (this.stableTime >= 2200) {
      this.stableTime = 0;
      return Math.min(this.ceiling, current + 0.1);
    }
    return current;
  }
}

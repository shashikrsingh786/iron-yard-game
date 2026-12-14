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

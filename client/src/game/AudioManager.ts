export class AudioManager {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private loadingStarted = false;
  public muted = false;
  public volume = 0.55;

  public unlock(): void {
    this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    if (this.ctx && !this.loadingStarted) {
      this.loadingStarted = true;
      void this.preloadSounds();
    }
    return this.ctx;
  }

  private async preloadSounds(): Promise<void> {
    const files: Array<[string, string]> = [
      ['rifle1', '/assets/audio/rifle1.wav'],
      ['rifle2', '/assets/audio/rifle2.wav'],
      ['rifle3', '/assets/audio/rifle3.wav'],
      ['reload', '/assets/audio/reload.wav'],
      ['impact_metal', '/assets/audio/impact_metal.wav'],
      ['impact_concrete', '/assets/audio/impact_concrete.wav']
    ];
    await Promise.all(
      files.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok || !this.ctx) return;
          const arr = await res.arrayBuffer();
          const decoded = await this.ctx.decodeAudioData(arr);
          this.buffers.set(key, decoded);
        } catch {
          // Ignore individual load failures
        }
      })
    );
  }

  private playBuffer(key: string, gainVal: number, playbackRate = 1.0): boolean {
    const ctx = this.ensureContext();
    if (!ctx) return false;
    const buf = this.buffers.get(key);
    if (!buf) return false;

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = playbackRate;

    const gain = ctx.createGain();
    gain.gain.value = gainVal * this.volume;
    src.connect(gain).connect(ctx.destination);
    src.start();
    return true;
  }

  public playShot(isRifle: boolean): void {
    const idx = 1 + Math.floor(Math.random() * 3);
    const rate = isRifle
      ? 0.96 + Math.random() * 0.08
      : 1.24 + Math.random() * 0.06;
    const played = this.playBuffer(`rifle${idx}`, isRifle ? 0.72 : 0.6, rate);
    if (!played) {
      // Trigger preload on first user gesture
      this.ensureContext();
    }
  }

  public playHitMarker(isHeadshot: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isHeadshot ? 1850 : 1200, now);
    osc.frequency.exponentialRampToValueAtTime(isHeadshot ? 2500 : 820, now + 0.055);
    gain.gain.setValueAtTime(0.4 * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.07);
  }

  public playReload(): void {
    this.playBuffer('reload', 0.65, 1.0);
  }

  public playTakeDamage(): void {
    const played = this.playBuffer('impact_metal', 0.5, 0.85);
    if (!played) this.ensureContext();
  }

  public playRoundEnd(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    [440, 554.37, 659.25].forEach((freq, i) => {
      const now = ctx.currentTime + i * 0.1;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.24 * this.volume, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.26);
    });
  }
}

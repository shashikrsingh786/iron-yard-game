export type Vec3Tuple = [number, number, number];

export interface SpatialAudioListener {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

const MAX_REMOTE_SHOT_DIST = 72;
const REMOTE_SHOT_COOLDOWN_MS = 28;
const SHOTS = {
  rifle: ['rifle1', 'rifle2', 'rifle3'],
  pistol: ['pistol1', 'pistol2', 'pistol3']
};

export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastTake = { rifle: -1, pistol: -1 };
  private buffers = new Map<string, AudioBuffer>();
  private reloadSource: AudioBufferSourceNode | null = null;
  private loadingStarted = false;
  private lastRemoteShotAt = -Infinity;

  public muted = false;
  private _volume = 0.55;

  public get volume(): number {
    return this._volume;
  }

  public set volume(v: number) {
    this._volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this._volume, this.ctx.currentTime, 0.02);
    }
  }

  public unlock(): void {
    this.ensureContext();
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== 'undefined') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx({ latencyHint: 'interactive' });
        this.setupGraph(this.ctx);
      }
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

  private setupGraph(ctx: AudioContext): void {
    // Master bus: compressor prevents clipping in heavy 10v10 firefights while keeping punch.
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 18;
    comp.ratio.value = 6;
    comp.attack.value = 0.002;
    comp.release.value = 0.14;

    const master = ctx.createGain();
    master.gain.value = this._volume;

    comp.connect(master).connect(ctx.destination);
    this.compressor = comp;
    this.masterGain = master;

    // Hit markers and damage cues share this short noise buffer.
    const len = Math.ceil(ctx.sampleRate * 0.6);
    const noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const nd = noise.getChannelData(0);
    for (let i = 0; i < len; i++) {
      nd[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = noise;
  }

  private async preloadSounds(): Promise<void> {
    const files = SHOTS.rifle.flatMap((take, i) => [take, SHOTS.pistol[i]]).concat('reload');
    await Promise.all(
      files.map(async (key) => {
        try {
          const res = await fetch(`/assets/audio/${key}.wav`);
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

  private computeSpatial(
    origin: Vec3Tuple,
    listener: SpatialAudioListener
  ): { dist: number; pan: number } {
    const dx = origin[0] - listener.x;
    const dy = origin[1] - listener.y;
    const dz = origin[2] - listener.z;
    const dist = Math.hypot(dx, dy, dz);
    const horiz = Math.hypot(dx, dz);
    let pan = 0;
    if (horiz > 0.05) {
      // Camera right vector in XZ plane for YXZ rotation order: (cos(yaw), -sin(yaw))
      const rightDot = dx * Math.cos(listener.yaw) - dz * Math.sin(listener.yaw);
      pan = Math.max(-1, Math.min(1, rightDot / horiz));
    }
    return { dist, pan };
  }

  /** One recorded take per shot. Keep its natural decay, including during bursts. */
  public playShot(isRifle: boolean, origin?: Vec3Tuple, listener?: SpatialAudioListener): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor || ctx.state !== 'running') return;

    let level = isRifle ? 1 : 0.71;
    let spatial: { dist: number; pan: number } | undefined;
    if (origin && listener) {
      const now = performance.now();
      if (now - this.lastRemoteShotAt < REMOTE_SHOT_COOLDOWN_MS) return;
      spatial = this.computeSpatial(origin, listener);
      if (spatial.dist > MAX_REMOTE_SHOT_DIST) return;
      this.lastRemoteShotAt = now;
      level *= 0.62 / (1 + Math.pow(spatial.dist / 10, 1.32));
    }

    // Choose a different take when possible, even while other clips decode.
    const weapon = isRifle ? 'rifle' : 'pistol';
    const takes = SHOTS[weapon];
    const last = this.lastTake[weapon];
    const offset = Math.random() < 0.5 ? 1 : -1;
    let index =
      last < 0
        ? Math.floor(Math.random() * takes.length)
        : (last + offset + takes.length) % takes.length;
    let clip = this.buffers.get(takes[index]);
    for (let i = 1; !clip && i < takes.length; i++) {
      index = (index + offset + takes.length) % takes.length;
      clip = this.buffers.get(takes[index]);
    }
    if (!clip) return;
    this.lastTake[weapon] = index;

    const source = ctx.createBufferSource();
    source.buffer = clip;
    source.playbackRate.value = 0.99 + Math.random() * 0.02;
    const gain = ctx.createGain();
    gain.gain.value = level;
    source.connect(gain);
    let output: AudioNode = gain;
    if (spatial) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = Math.max(950, 15000 * Math.exp(-spatial.dist / 22));
      filter.Q.value = 0.6;
      output = gain.connect(filter);
      if (ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = spatial.pan;
        output = filter.connect(panner);
      }
    }
    output.connect(this.compressor);
    source.start();
  }

  public playHitMarker(isHeadshot: boolean): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor || !this.noiseBuffer) return;
    const now = ctx.currentTime;

    // Crisp tactical click transient.
    const tick = ctx.createBufferSource();
    tick.buffer = this.noiseBuffer;
    const tickBP = ctx.createBiquadFilter();
    tickBP.type = 'bandpass';
    tickBP.frequency.value = isHeadshot ? 3800 : 2100;
    tickBP.Q.value = 3.2;
    const tickGain = ctx.createGain();
    tickGain.gain.setValueAtTime(isHeadshot ? 0.46 : 0.32, now);
    tickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.028);
    tick.connect(tickBP).connect(tickGain).connect(this.compressor);
    tick.start(now, Math.random() * 0.2, 0.032);

    // Subtle tonal confirmation.
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isHeadshot ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isHeadshot ? 1950 : 1050, now);
    osc.frequency.exponentialRampToValueAtTime(isHeadshot ? 2750 : 720, now + 0.048);
    gain.gain.setValueAtTime(isHeadshot ? 0.36 : 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.058);
    osc.connect(gain).connect(this.compressor);
    osc.start(now);
    osc.stop(now + 0.065);

    if (isHeadshot) {
      // Second crisp metallic dink for headshots.
      const dink = ctx.createOscillator();
      const dinkGain = ctx.createGain();
      dink.type = 'sine';
      dink.frequency.setValueAtTime(3250, now + 0.032);
      dink.frequency.exponentialRampToValueAtTime(2400, now + 0.11);
      dinkGain.gain.setValueAtTime(0.0001, now);
      dinkGain.gain.setValueAtTime(0.28, now + 0.032);
      dinkGain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);
      dink.connect(dinkGain).connect(this.compressor);
      dink.start(now + 0.032);
      dink.stop(now + 0.12);
    }
  }

  public playReload(reloadMs: number): void {
    this.stopReload();
    const ctx = this.ensureContext();
    const buffer = this.buffers.get('reload');
    if (!ctx || !this.compressor || !buffer) return;

    // reload.wav contains multiple takes. Fade out in the quiet gap after the first.
    const takeSeconds = Math.min(1.44, buffer.duration);
    const duration = reloadMs / 1000;
    const now = ctx.currentTime;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = takeSeconds / duration;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.72, now);
    gain.gain.setValueAtTime(0.72, now + duration - 0.04);
    gain.gain.linearRampToValueAtTime(0, now + duration);
    source.connect(gain).connect(this.compressor);
    this.reloadSource = source;
    source.onended = () => {
      if (this.reloadSource === source) this.reloadSource = null;
    };
    source.start(now, 0, takeSeconds);
  }

  public stopReload(): void {
    this.reloadSource?.stop();
    this.reloadSource = null;
  }

  /**
   * Low fleshy/armor thump + sharp bullet snap when taking damage,
   * panned toward the attacker when origin + listener are provided.
   */
  public playTakeDamage(isHeadshot = false, origin?: Vec3Tuple, listener?: SpatialAudioListener): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor || !this.noiseBuffer) return;
    const now = ctx.currentTime;

    let outNode: AudioNode = this.compressor;
    if (origin && listener && typeof ctx.createStereoPanner === 'function') {
      const { pan } = this.computeSpatial(origin, listener);
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan * 0.85;
      panner.connect(this.compressor);
      outNode = panner;
    }

    // 1. Low fleshy/plate impact thump.
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(isHeadshot ? 190 : 145, now);
    thump.frequency.exponentialRampToValueAtTime(38, now + 0.11);
    thumpGain.gain.setValueAtTime(isHeadshot ? 0.85 : 0.65, now);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    thump.connect(thumpGain).connect(outNode);
    thump.start(now);
    thump.stop(now + 0.13);

    // 2. Short muffled bullet-hit crunch.
    const crunch = ctx.createBufferSource();
    crunch.buffer = this.noiseBuffer;
    const crunchFilter = ctx.createBiquadFilter();
    crunchFilter.type = 'bandpass';
    crunchFilter.frequency.value = isHeadshot ? 1400 : 620;
    crunchFilter.Q.value = isHeadshot ? 1.8 : 1.1;
    const crunchGain = ctx.createGain();
    crunchGain.gain.setValueAtTime(isHeadshot ? 0.62 : 0.44, now);
    crunchGain.gain.exponentialRampToValueAtTime(0.001, now + (isHeadshot ? 0.08 : 0.065));
    crunch.connect(crunchFilter).connect(crunchGain).connect(outNode);
    crunch.start(now, Math.random() * 0.3, 0.09);

    // 3. Headshot armor/helmet ring when you get domed.
    if (isHeadshot) {
      const ring = ctx.createOscillator();
      const ringGain = ctx.createGain();
      ring.type = 'triangle';
      ring.frequency.setValueAtTime(2550, now);
      ring.frequency.exponentialRampToValueAtTime(1150, now + 0.13);
      ringGain.gain.setValueAtTime(0.32, now);
      ringGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
      ring.connect(ringGain).connect(outNode);
      ring.start(now);
      ring.stop(now + 0.15);
    }
  }

  public playRoundEnd(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.compressor) return;
    [440, 554.37, 659.25].forEach((freq, i) => {
      const now = ctx.currentTime + i * 0.1;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(gain).connect(this.compressor!);
      osc.start(now);
      osc.stop(now + 0.26);
    });
  }
}

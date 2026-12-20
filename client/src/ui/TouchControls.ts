export interface TouchInputState {
  moveX: number;
  moveZ: number;
  sprint: boolean;
  jump: boolean;
  crouch: boolean;
  ads: boolean;
  fire: boolean;
}

export interface TouchControlsCallbacks {
  onLookDelta: (dx: number, dy: number) => void;
  onFireStart: () => void;
  onFireEnd: () => void;
  onReload: () => void;
  onSwapWeapon: () => void;
  onPause: () => void;
  onSpectate: (dir: number) => void;
  onToggleFullscreen?: () => void;
}

const svgIcon = (body: string): string =>
  `<svg class="tc-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const ICONS = {
  pause: svgIcon('<path d="M8 5v14M16 5v14"/>'),
  fullscreen: svgIcon('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  swap: svgIcon('<path d="M4 8h15M15 4l4 4-4 4"/><path d="M20 16H5M9 12l-4 4 4 4"/>'),
  reload: svgIcon('<path d="M20 12a8 8 0 1 1-2.35-5.65"/><path d="M20 4v6h-6"/>'),
  crouch: svgIcon('<circle cx="15" cy="5" r="2" fill="currentColor"/><path d="m12 9-5 5 8 1 3 6M7 14l-3 6h7m1-11 4 2h5"/>'),
  aim: svgIcon('<circle cx="12" cy="12" r="6.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>'),
  jump: svgIcon('<circle cx="14" cy="4" r="1.7" fill="currentColor"/><path d="m5 10 5-2 5 2 5-7M12 9l-3 6-6 4m7-5 7-1 2 5"/>'),
  fire: svgIcon('<g transform="rotate(38 12 12)" fill="currentColor" stroke="none"><path d="M9 10V7q0-3 3-6 3 3 3 6v3zm-1 1h8v9H8zm0 10h8v2H8z"/><path d="M5 9h1v7H5zm13-4h1v9h-1z"/></g>')
};

export class TouchControls {
  public readonly state: TouchInputState = {
    moveX: 0,
    moveZ: 0,
    sprint: false,
    jump: false,
    crouch: false,
    ads: false,
    fire: false
  };

  private container: HTMLElement | null = null;
  private joyZone: HTMLElement | null = null;
  private joyBase: HTMLElement | null = null;
  private joyKnob: HTMLElement | null = null;
  private lookZone: HTMLElement | null = null;
  private combatGroup: HTMLElement | null = null;
  private specGroup: HTMLElement | null = null;
  private btnAds: HTMLElement | null = null;
  private btnCrouch: HTMLElement | null = null;

  private joyTouchId: number | null = null;
  private joyCenterX = 0;
  private joyCenterY = 0;

  private pointers = new Map<number, { target: HTMLElement; x: number; y: number }>();
  private travel = 32;
  private visible = false;
  private alive = true;
  private cleanupFns: Array<() => void> = [];

  constructor(private callbacks: TouchControlsCallbacks) {}

  public mount(parent: HTMLElement): void {
    this.unmount();

    const root = document.createElement('div');
    root.className = 'touch-controls';
    root.style.display = this.visible ? 'block' : 'none';
    root.innerHTML = `
      <button type="button" class="tc-btn tc-pause" id="tc-pause" aria-label="Pause">${ICONS.pause}</button>
      <button type="button" class="tc-btn tc-fullscreen" id="tc-fullscreen" aria-label="Fullscreen">${ICONS.fullscreen}</button>

      <div class="tc-look-zone" id="tc-look-zone"></div>

      <div class="tc-combat-group" id="tc-combat-group">
        <div class="tc-joy-zone" id="tc-joy-zone">
          <div class="tc-joy-base" id="tc-joy-base">
            <div class="tc-joy-knob" id="tc-joy-knob"></div>
          </div>
        </div>

        <button type="button" class="tc-btn tc-left-fire" aria-label="Fire with left hand">${ICONS.fire}</button>
        <div class="tc-actions">
          <button type="button" class="tc-btn tc-reload" id="tc-reload" aria-label="Reload">
            ${ICONS.reload}
          </button>
          <button type="button" class="tc-btn tc-swap" id="tc-swap" aria-label="Swap Weapon">
            ${ICONS.swap}
          </button>
          <button type="button" class="tc-btn tc-crouch" id="tc-crouch" aria-label="Crouch" aria-pressed="false">
            ${ICONS.crouch}
          </button>
          <button type="button" class="tc-btn tc-ads" id="tc-ads" aria-label="Aim Down Sights" aria-pressed="false">
            ${ICONS.aim}
          </button>
          <button type="button" class="tc-btn tc-jump" id="tc-jump" aria-label="Jump">
            ${ICONS.jump}
          </button>
          <button type="button" class="tc-btn tc-fire" id="tc-fire" aria-label="Fire">
            ${ICONS.fire}
          </button>
        </div>
      </div>

      <div class="tc-spec-group" id="tc-spec-group" style="display:none;">
        <button type="button" class="tc-btn tc-spec-btn" id="tc-spec-prev">‹ Prev</button>
        <button type="button" class="tc-btn tc-spec-btn" id="tc-spec-next">Next ›</button>
      </div>
    `;

    parent.appendChild(root);
    this.container = root;
    this.joyZone = root.querySelector('#tc-joy-zone');
    this.joyBase = root.querySelector('#tc-joy-base');
    this.joyKnob = root.querySelector('#tc-joy-knob');
    this.lookZone = root.querySelector('#tc-look-zone');
    this.combatGroup = root.querySelector('#tc-combat-group');
    this.specGroup = root.querySelector('#tc-spec-group');
    this.btnAds = root.querySelector('#tc-ads');
    this.btnCrouch = root.querySelector('#tc-crouch');

    if (!document.fullscreenEnabled) root.querySelector('#tc-fullscreen')?.remove();
    this.bindEvents();
    this.syncAliveUi();
  }

  public unmount(): void {
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
    this.container?.remove();
    this.container = null;
    this.reset();
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    if (this.container) {
      this.container.style.display = visible ? 'block' : 'none';
    }
    if (!visible) this.reset();
  }

  public setAlive(alive: boolean): void {
    if (this.alive === alive) return;
    this.alive = alive;
    if (!alive) this.reset();
    this.syncAliveUi();
  }

  private syncAliveUi(): void {
    if (this.combatGroup) this.combatGroup.style.display = this.alive ? 'block' : 'none';
    if (this.specGroup) this.specGroup.style.display = this.alive ? 'none' : 'flex';
  }

  public reset(): void {
    this.resetMovementAndFire();
    this.state.ads = false;
    this.state.crouch = false;
    this.btnAds?.classList.remove('active');
    this.btnCrouch?.classList.remove('active');
    this.btnAds?.setAttribute('aria-pressed', 'false');
    this.btnCrouch?.setAttribute('aria-pressed', 'false');
  }

  private resetMovementAndFire(): void {
    for (const { target } of this.pointers.values()) target.classList.remove('pressed');
    this.pointers.clear();
    this.joyTouchId = null;
    this.state.moveX = this.state.moveZ = 0;
    this.state.sprint = this.state.jump = false;
    if (this.state.fire) {
      this.state.fire = false;
      this.callbacks.onFireEnd();
    }
    this.resetBaseToDefault();
  }

  private placeBaseAt(x: number, y: number): void {
    if (!this.joyZone || !this.joyBase || !this.joyKnob) return;
    const rect = this.joyZone.getBoundingClientRect();
    const radius = this.joyBase.offsetWidth / 2;
    this.travel = Math.max(22, radius - this.joyKnob.offsetWidth / 2);
    // Keep input relative to the landing point, even at the screen edge.
    this.joyCenterX = x;
    this.joyCenterY = y;
    this.joyBase.style.left = (x - rect.left) + 'px';
    this.joyBase.style.top = (y - rect.top) + 'px';
    this.joyZone.classList.add('active');
  }

  private resetBaseToDefault(): void {
    this.joyZone?.classList.remove('active', 'sprinting');
    this.joyBase?.style.removeProperty('left');
    this.joyBase?.style.removeProperty('top');
    this.joyKnob?.style.removeProperty('transform');
  }

  private updateJoystick(clientX: number, clientY: number): void {
    const dx = clientX - this.joyCenterX;
    const dy = clientY - this.joyCenterY;
    const dist = Math.hypot(dx, dy);
    const maxR = this.travel;
    const clampedDist = Math.min(dist, maxR);
    const dirX = dist > 0.001 ? dx / dist : 0;
    const dirY = dist > 0.001 ? dy / dist : 0;
    const clampedX = dirX * clampedDist;
    const clampedY = dirY * clampedDist;

    if (this.joyKnob) {
      this.joyKnob.style.transform = `translate3d(${clampedX.toFixed(1)}px, ${clampedY.toFixed(1)}px, 0)`;
    }

    // Raw push 0..1, remove deadzone then apply a responsive curve so a
    // comfortable thumb movement already reaches walking/full speed.
    const raw = Math.min(1, dist / maxR);
    const deadzone = 0.1;
    const adjusted = raw <= deadzone ? 0 : (raw - deadzone) / (1 - deadzone);
    // Gentle response curve: precise strafing near centre, full speed at rim.
    const magnitude = Math.pow(adjusted, 0.82);

    this.state.moveX = dirX * magnitude;
    this.state.moveZ = dirY * magnitude;
    const sprinting = !this.state.ads && !this.state.crouch && raw > (this.state.sprint ? 0.72 : 0.94) && dirY < -0.55;
    this.state.sprint = sprinting;
    this.joyZone?.classList.toggle('sprinting', sprinting);
  }

  private bindEvents(): void {
    const root = this.container!;
    const isFire = (el: HTMLElement) => el.matches('.tc-fire, .tc-left-fire');
    const down = (e: PointerEvent) => {
      const target = (e.target as Element).closest<HTMLElement>('button, .tc-joy-zone, .tc-look-zone');
      if (!target || !this.visible || e.button !== 0) return;
      e.preventDefault();
      if ([...this.pointers.values()].some(p => p.target === target)) return;
      target.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { target, x: e.clientX, y: e.clientY });
      target.classList.add('pressed');
      if (target === this.joyZone) {
        this.joyTouchId = e.pointerId;
        this.placeBaseAt(e.clientX, e.clientY);
      } else if (isFire(target)) {
        this.state.fire = true;
        this.callbacks.onFireStart();
      } else if (target === this.btnAds || target === this.btnCrouch) {
        const key = target === this.btnAds ? 'ads' : 'crouch';
        this.state[key] = !this.state[key];
        target.classList.toggle('active', this.state[key]);
        target.setAttribute('aria-pressed', String(this.state[key]));
        const stick = this.pointers.get(this.joyTouchId ?? -1);
        if (stick) this.updateJoystick(stick.x, stick.y);
      } else if (target.id === 'tc-jump') {
        this.state.jump = true;
      } else if (target.id === 'tc-reload') this.callbacks.onReload();
      else if (target.id === 'tc-swap') this.callbacks.onSwapWeapon();
    };

    const move = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      if (e.pointerId === this.joyTouchId) this.updateJoystick(e.clientX, e.clientY);
      else if (p.target === this.lookZone || p.target === this.btnAds ||
               p.target.matches('.tc-fire, .tc-jump, .tc-crouch')) {
        this.callbacks.onLookDelta(e.clientX - p.x, e.clientY - p.y);
      }
      p.x = e.clientX;
      p.y = e.clientY;
    };

    const finish = (e: PointerEvent) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      this.pointers.delete(e.pointerId);
      p.target.classList.remove('pressed');
      if (e.pointerId === this.joyTouchId) {
        this.joyTouchId = null;
        this.state.moveX = this.state.moveZ = 0;
        this.state.sprint = false;
        this.resetBaseToDefault();
      }
      if (isFire(p.target) && ![...this.pointers.values()].some(other => isFire(other.target))) {
        this.state.fire = false;
        this.callbacks.onFireEnd();
      }
    };

    root.addEventListener('pointerdown', down);
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', finish);
    root.addEventListener('pointercancel', finish);
    root.addEventListener('lostpointercapture', finish);
    root.addEventListener('contextmenu', e => e.preventDefault());
    root.querySelector('#tc-pause')?.addEventListener('click', () => this.callbacks.onPause());
    root.querySelector('#tc-fullscreen')?.addEventListener('click', () => this.callbacks.onToggleFullscreen?.());
    root.querySelector('#tc-spec-prev')?.addEventListener('click', () => this.callbacks.onSpectate(-1));
    root.querySelector('#tc-spec-next')?.addEventListener('click', () => this.callbacks.onSpectate(1));
    const reset = () => this.reset();
    window.addEventListener('blur', reset);
    window.addEventListener('orientationchange', reset);
    document.addEventListener('visibilitychange', reset);
    this.cleanupFns.push(
      () => window.removeEventListener('blur', reset),
      () => window.removeEventListener('orientationchange', reset),
      () => document.removeEventListener('visibilitychange', reset)
    );
  }
}

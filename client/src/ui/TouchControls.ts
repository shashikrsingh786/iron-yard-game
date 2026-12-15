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

/**
 * Virtual dual-stick + action-button overlay for touch/mobile devices.
 * Supports multi-touch: simultaneous movement joystick, camera look drag,
 * and fire-while-aiming.
 */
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
  private btnFire: HTMLElement | null = null;

  private joyTouchId: number | null = null;
  private joyCenterX = 0;
  private joyCenterY = 0;

  private lookTouchId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;

  private fireTouchId: number | null = null;
  private fireLastX = 0;
  private fireLastY = 0;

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
      <button type="button" class="tc-btn tc-pause" id="tc-pause" aria-label="Pause">II</button>
      <button type="button" class="tc-btn tc-fullscreen" id="tc-fullscreen" aria-label="Fullscreen">⛶</button>

      <div class="tc-look-zone" id="tc-look-zone"></div>

      <div class="tc-combat-group" id="tc-combat-group">
        <div class="tc-joy-zone" id="tc-joy-zone">
          <div class="tc-joy-base" id="tc-joy-base">
            <div class="tc-joy-knob" id="tc-joy-knob"></div>
          </div>
        </div>

        <div class="tc-actions">
          <button type="button" class="tc-btn tc-swap" id="tc-swap" aria-label="Swap Weapon">
            <span class="tc-btn-icon">⇄</span><span class="tc-btn-label">SWAP</span>
          </button>
          <button type="button" class="tc-btn tc-reload" id="tc-reload" aria-label="Reload">
            <span class="tc-btn-icon">↻</span><span class="tc-btn-label">RELOAD</span>
          </button>
          <button type="button" class="tc-btn tc-ads" id="tc-ads" aria-label="Aim Down Sights">
            <span class="tc-btn-icon">⌖</span><span class="tc-btn-label">AIM</span>
          </button>
          <button type="button" class="tc-btn tc-crouch" id="tc-crouch" aria-label="Crouch">
            <span class="tc-btn-icon">⬇</span><span class="tc-btn-label">CROUCH</span>
          </button>
          <button type="button" class="tc-btn tc-jump" id="tc-jump" aria-label="Jump">
            <span class="tc-btn-icon">⬆</span><span class="tc-btn-label">JUMP</span>
          </button>
          <button type="button" class="tc-btn tc-fire" id="tc-fire" aria-label="Fire">
            <span class="tc-btn-icon">◎</span><span class="tc-btn-label">FIRE</span>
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
    this.btnFire = root.querySelector('#tc-fire');

    this.bindEvents();
    this.syncAliveUi();
    requestAnimationFrame(() => this.resetBaseToDefault(false));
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
    if (!alive) this.resetMovementAndFire();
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
  }

  private resetMovementAndFire(): void {
    this.joyTouchId = null;
    this.lookTouchId = null;
    this.fireTouchId = null;
    this.state.moveX = 0;
    this.state.moveZ = 0;
    this.state.sprint = false;
    this.state.jump = false;
    if (this.state.fire) {
      this.state.fire = false;
      this.callbacks.onFireEnd();
    }
    this.btnFire?.classList.remove('active');
    this.joyZone?.classList.remove('active');
    if (this.joyKnob) {
      this.joyKnob.style.transform = 'translate3d(0px, 0px, 0)';
    }
    this.resetBaseToDefault(true);
  }

  private baseRadius(): number {
    return (this.joyBase?.offsetWidth || 118) / 2;
  }

  /** Max distance the knob can travel while staying fully inside the base. */
  private maxKnobTravel(): number {
    const knobRadius = (this.joyKnob?.offsetWidth || 54) / 2;
    return Math.max(22, this.baseRadius() - knobRadius - 1);
  }

  private clampCenter(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.joyZone?.getBoundingClientRect();
    if (!rect) return { x: clientX, y: clientY };
    const r = this.baseRadius();
    return {
      x: Math.min(Math.max(clientX, rect.left + r), rect.right - r),
      y: Math.min(Math.max(clientY, rect.top + r), rect.bottom - r)
    };
  }

  private placeBaseAt(clientX: number, clientY: number): void {
    if (!this.joyZone || !this.joyBase) return;
    const rect = this.joyZone.getBoundingClientRect();
    const r = this.baseRadius();
    const { x, y } = this.clampCenter(clientX, clientY);
    this.joyCenterX = x;
    this.joyCenterY = y;
    this.joyBase.style.transition = 'none';
    this.joyBase.style.transform =
      'translate3d(' + (x - rect.left - r).toFixed(1) + 'px, ' + (y - rect.top - r).toFixed(1) + 'px, 0)';
  }

  private resetBaseToDefault(animated: boolean): void {
    if (!this.joyZone || !this.joyBase) return;
    const rect = this.joyZone.getBoundingClientRect();
    if (rect.width === 0) return;
    const r = this.baseRadius();
    const cx = rect.left + Math.min(r + 18, rect.width * 0.4);
    const cy = rect.bottom - (r + 20);
    this.joyCenterX = cx;
    this.joyCenterY = cy;
    this.joyBase.style.transition = animated ? 'transform 0.18s ease' : 'none';
    this.joyBase.style.transform =
      'translate3d(' + (cx - rect.left - r).toFixed(1) + 'px, ' + (cy - rect.top - r).toFixed(1) + 'px, 0)';
  }

  private updateJoystick(clientX: number, clientY: number): void {
    const dx = clientX - this.joyCenterX;
    const dy = clientY - this.joyCenterY;
    const dist = Math.hypot(dx, dy);
    const maxR = this.maxKnobTravel();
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
    const magnitude = Math.pow(adjusted, 0.65);

    this.state.moveX = dirX * magnitude;
    this.state.moveZ = dirY * magnitude;
    this.state.sprint = raw > 0.9 && dirY < -0.4;
  }

  private bindEvents(): void {
    const listen = (
      el: EventTarget | null,
      type: string,
      fn: EventListenerOrEventListenerObject,
      opts?: AddEventListenerOptions
    ) => {
      if (!el) return;
      el.addEventListener(type, fn, opts);
      this.cleanupFns.push(() => el.removeEventListener(type, fn, opts));
    };

    // Movement Joystick
    listen(
      this.joyZone,
      'touchstart',
      (ev) => {
        const e = ev as TouchEvent;
        e.preventDefault();
        if (this.joyTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch || !this.joyZone) return;
        const rect = this.joyZone.getBoundingClientRect();
        this.joyCenterX = rect.left + rect.width / 2;
        this.joyCenterY = rect.top + rect.height / 2;
        this.joyTouchId = touch.identifier;
        this.joyZone?.classList.add('active');
        this.placeBaseAt(touch.clientX, touch.clientY);
        this.updateJoystick(touch.clientX, touch.clientY);
      },
      { passive: false }
    );

    // Camera Look Zone
    listen(
      this.lookZone,
      'touchstart',
      (ev) => {
        const e = ev as TouchEvent;
        e.preventDefault();
        if (this.lookTouchId !== null) return;
        const touch = e.changedTouches[0];
        if (!touch) return;
        this.lookTouchId = touch.identifier;
        this.lookLastX = touch.clientX;
        this.lookLastY = touch.clientY;
      },
      { passive: false }
    );

    // Fire Button (also allows dragging while firing to track targets)
    listen(
      this.btnFire,
      'touchstart',
      (ev) => {
        const e = ev as TouchEvent;
        e.preventDefault();
        const touch = e.changedTouches[0];
        if (touch && this.fireTouchId === null) {
          this.fireTouchId = touch.identifier;
          this.fireLastX = touch.clientX;
          this.fireLastY = touch.clientY;
        }
        this.state.fire = true;
        this.btnFire?.classList.add('active');
        this.callbacks.onFireStart();
      },
      { passive: false }
    );

    const onViewportChange = () => {
      if (this.joyTouchId === null) this.resetBaseToDefault(false);
    };
    listen(window, 'resize', onViewportChange);
    listen(window, 'orientationchange', onViewportChange);

    // Global touchmove/touchend/touchcancel so dragging outside button/zone bounds stays smooth
    listen(
      window,
      'touchmove',
      (ev) => {
        if (!this.visible) return;
        const e = ev as TouchEvent;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (t.identifier === this.joyTouchId) {
            this.updateJoystick(t.clientX, t.clientY);
          } else if (t.identifier === this.lookTouchId) {
            const dx = t.clientX - this.lookLastX;
            const dy = t.clientY - this.lookLastY;
            this.lookLastX = t.clientX;
            this.lookLastY = t.clientY;
            this.callbacks.onLookDelta(dx, dy);
          } else if (t.identifier === this.fireTouchId) {
            const dx = t.clientX - this.fireLastX;
            const dy = t.clientY - this.fireLastY;
            this.fireLastX = t.clientX;
            this.fireLastY = t.clientY;
            this.callbacks.onLookDelta(dx, dy);
          }
        }
      },
      { passive: true }
    );

    const onTouchFinish = (ev: Event) => {
      const e = ev as TouchEvent;
      for (let i = 0; i < e.changedTouches.length; i++) {
        const t = e.changedTouches[i];
        if (t.identifier === this.joyTouchId) {
          this.joyTouchId = null;
          this.state.moveX = 0;
          this.state.moveZ = 0;
          this.state.sprint = false;
          this.joyZone?.classList.remove('active');
          if (this.joyKnob) {
            this.joyKnob.style.transform = 'translate3d(0px, 0px, 0)';
          }
          this.resetBaseToDefault(true);
        }
        if (t.identifier === this.lookTouchId) {
          this.lookTouchId = null;
        }
        if (t.identifier === this.fireTouchId) {
          this.fireTouchId = null;
          this.state.fire = false;
          this.btnFire?.classList.remove('active');
          this.callbacks.onFireEnd();
        }
      }
    };

    listen(window, 'touchend', onTouchFinish);
    listen(window, 'touchcancel', onTouchFinish);

    // Jump (momentary)
    const btnJump = this.container?.querySelector('#tc-jump') ?? null;
    listen(
      btnJump,
      'touchstart',
      (e) => {
        e.preventDefault();
        this.state.jump = true;
        btnJump?.classList.add('active');
      },
      { passive: false }
    );
    const endJump = (e: Event) => {
      e.preventDefault();
      this.state.jump = false;
      btnJump?.classList.remove('active');
    };
    listen(btnJump, 'touchend', endJump, { passive: false });
    listen(btnJump, 'touchcancel', endJump, { passive: false });

    // ADS (toggle)
    listen(
      this.btnAds,
      'touchstart',
      (e) => {
        e.preventDefault();
        this.state.ads = !this.state.ads;
        this.btnAds?.classList.toggle('active', this.state.ads);
      },
      { passive: false }
    );

    // Crouch (toggle)
    listen(
      this.btnCrouch,
      'touchstart',
      (e) => {
        e.preventDefault();
        this.state.crouch = !this.state.crouch;
        this.btnCrouch?.classList.toggle('active', this.state.crouch);
      },
      { passive: false }
    );

    // Reload, Swap, Pause, Spectate
    const bindTap = (selector: string, handler: () => void) => {
      const el = this.container?.querySelector(selector) ?? null;
      listen(
        el,
        'touchstart',
        (e) => {
          e.preventDefault();
          handler();
        },
        { passive: false }
      );
    };

    bindTap('#tc-reload', () => this.callbacks.onReload());
    bindTap('#tc-swap', () => this.callbacks.onSwapWeapon());
    bindTap('#tc-pause', () => this.callbacks.onPause());
    bindTap('#tc-fullscreen', () => this.callbacks.onToggleFullscreen?.());
    bindTap('#tc-spec-prev', () => this.callbacks.onSpectate(-1));
    bindTap('#tc-spec-next', () => this.callbacks.onSpectate(1));
  }
}

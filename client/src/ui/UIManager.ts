import {
  DEFAULT_MATCH_CONFIG,
  KILLFEED_DURATION_MS,
  KILLFEED_MAX_ITEMS,
  MAX_PLAYER_HP,
  TEAMS,
  WEAPONS,
  type IntermissionPayload,
  type KillFeedEvent,
  type MatchConfig,
  type MatchEndPayload,
  type RoomStatePayload,
  type TeamId,
  type TeamScores,
  type WeaponId
} from '@wobble/shared';
import { detectTouchDevice } from '../game/device.js';
import { buildInviteLink, copyTextToClipboard, extractRoomCode } from './invite.js';
import { TouchControls } from './TouchControls.js';

export type ScreenName = 'loading' | 'menu' | 'settings' | 'lobby' | 'hud' | 'intermission' | 'match_end';

export interface DamageArcData {
  /** Clockwise angle in degrees relative to camera forward (0 = front/top, 90 = right, 180 = behind). */
  angleDeg: number;
  /** 0..1 remaining opacity. */
  alpha: number;
  /** 0..1 normalized hit severity (scales thickness & arc span). */
  intensity: number;
  /** Brighter crimson flash with white core on headshot. */
  headshot: boolean;
}

export interface UIInitOptions {
  playerName?: string;
  inviteCode?: string | null;
  touchMode?: boolean;
}

export interface UIActions {
  onPlayPractice: (name: string) => void;
  onCreateRoom: (name: string) => Promise<void>;
  onJoinRoom: (code: string, name: string) => Promise<void>;
  onLeaveRoom: () => void;
  onToggleReady: (ready: boolean) => void;
  onUpdateConfig: (config: Partial<MatchConfig>) => void;
  onSwitchTeam: (team: TeamId) => void;
  onStartMatch: () => void;
  onRematch: () => void;
  onSettingsChanged: (sens: number, volume: number, muted: boolean) => void;
  onExitMatch: () => void;
  onTouchLook?: (dx: number, dy: number) => void;
  onTouchFireStart?: () => void;
  onTouchFireEnd?: () => void;
  onTouchReload?: () => void;
  onTouchSwapWeapon?: () => void;
  onTouchSpectate?: (dir: number) => void;
  onToggleFullscreen?: () => void;
}

interface KillFeedItem {
  id: string;
  html: string;
  expiresAt: number;
}

export class UIManager {
  private root: HTMLElement;
  private settingsFromMatch = false;
  private screen: ScreenName = 'menu';
  public playerName = 'Operator';
  public errorMsg = '';
  public roomState: RoomStatePayload | null = null;
  public localPlayerId: string | null = null;
  public intermission: IntermissionPayload | null = null;
  public matchEnd: MatchEndPayload | null = null;
  public paused = false;

  public sensitivity = 1.0;
  public volume = 0.55;
  public muted = false;
  public inviteCode: string | null = null;
  public touchMode = false;
  public readonly touchControls: TouchControls;

  private joinDraft = '';
  private killFeed: KillFeedItem[] = [];
  private lastFeedHtml = '';
  private lastRespawnHtml = '';
  private lastDmgArcsKey = '';
  private hitMarkerTimeout: number | null = null;
  private dmgTimeout: number | null = null;

  // Cached HUD element references and last-written values to avoid per-frame DOM queries/reflows.
  private hudEls: {
    sAlpha: Element | null;
    sBravo: Element | null;
    rkAlpha: Element | null;
    rkBravo: Element | null;
    round: Element | null;
    timer: Element | null;
    hpVal: Element | null;
    hpFill: HTMLElement | null;
    wepName: Element | null;
    ammoVal: Element | null;
    ammoWrap: HTMLElement | null;
    ammoReserve: Element | null;
    ammoStatus: HTMLElement | null;
    specEl: HTMLElement | null;
    lockEl: HTMLElement | null;
    feedEl: Element | null;
    dmgArcs: HTMLElement | null;
    crouchEl: HTMLElement | null;
    hitmarker: HTMLElement | null;
    damageVig: HTMLElement | null;
    tcReload: Element | null;
    chRoot: HTMLElement | null;
    chTop: HTMLElement | null;
    chBot: HTMLElement | null;
    chLeft: HTMLElement | null;
    chRight: HTMLElement | null;
  } | null = null;
  private hudCache = {
    sAlpha: '',
    sBravo: '',
    rkAlpha: '',
    rkBravo: '',
    round: '',
    timer: '',
    hp: -1,
    hpLow: false,
    wep: '',
    ammo: -1,
    reserve: -1,
    spread: -1,
    alive: true,
    onEnemy: false,
    ads: false,
    crouching: false,
    locked: false
  };

  constructor(
    rootEl: HTMLElement,
    private actions: UIActions,
    options: UIInitOptions = {}
  ) {
    this.root = rootEl;
    if (options.playerName) this.playerName = options.playerName;
    this.inviteCode = options.inviteCode ? extractRoomCode(options.inviteCode) : null;
    this.touchMode = options.touchMode ?? detectTouchDevice();
    document.body.classList.toggle('touch-mode', this.touchMode);
    this.touchControls = new TouchControls({
      onLookDelta: (dx, dy) => this.actions.onTouchLook?.(dx, dy),
      onFireStart: () => this.actions.onTouchFireStart?.(),
      onFireEnd: () => this.actions.onTouchFireEnd?.(),
      onReload: () => this.actions.onTouchReload?.(),
      onSwapWeapon: () => this.actions.onTouchSwapWeapon?.(),
      onPause: () => this.togglePause(),
      onSpectate: (dir) => this.actions.onTouchSpectate?.(dir),
      onToggleFullscreen: () => this.actions.onToggleFullscreen?.()
    });
    this.render();
  }

  public setTouchMode(isTouch: boolean): void {
    if (this.touchMode === isTouch) return;
    this.touchMode = isTouch;
    document.body.classList.toggle('touch-mode', isTouch);
    if (this.screen === 'hud') {
      this.touchControls.setVisible(this.touchMode && !this.paused);
    } else if (this.screen === 'settings') {
      this.render();
    }
  }

  private getTeamName(team: TeamId, cfg?: MatchConfig): string {
    const c = cfg ?? this.roomState?.config ?? DEFAULT_MATCH_CONFIG;
    return team === 'alpha' ? c.teamAName : c.teamBName;
  }

  private escapeAttr(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  public setScreen(screen: ScreenName): void {
    this.settingsFromMatch = screen === 'settings' && this.screen === 'hud';
    this.screen = screen;
    this.paused = false;
    this.errorMsg = '';
    if (screen === 'menu') this.joinDraft = '';
    this.render();
  }

  public setError(msg: string): void {
    this.errorMsg = msg;
    this.render();
  }

  public setRoomState(room: RoomStatePayload, localId: string | null): void {
    this.roomState = room;
    this.localPlayerId = localId;
    this.inviteCode = null;
    this.joinDraft = '';
    if (this.screen === 'hud' || this.screen === 'loading' || this.settingsFromMatch) return;
    if (this.screen !== 'intermission' && this.screen !== 'match_end') {
      this.screen = 'lobby';
    }
    this.render();
  }

  public showIntermission(payload: IntermissionPayload): void {
    this.intermission = payload;
    this.settingsFromMatch = false;
    this.screen = 'intermission';
    this.paused = false;
    this.render();
  }

  public updateIntermissionTick(sec: number): void {
    if (this.screen !== 'intermission' || !this.intermission) return;
    this.intermission.intermissionSeconds = sec;
    const el = this.root.querySelector('#intermission-timer');
    if (el) el.textContent = `${sec}s`;
  }

  public showMatchEnd(payload: MatchEndPayload): void {
    this.matchEnd = payload;
    this.settingsFromMatch = false;
    this.screen = 'match_end';
    this.paused = false;
    this.render();
  }

  public pushKillFeed(ev: KillFeedEvent): void {
    if (this.killFeed.some((k) => k.id === ev.id)) return;
    const kColor = TEAMS[ev.killerTeam].hex;
    const vColor = TEAMS[ev.victimTeam].hex;
    const hs = ev.headshot ? ' <span style="color:#ef4444;font-size:0.74rem;">[HEADSHOT]</span>' : '';
    const html = `<span style="margin-right:5px;">💀</span><span style="color:${kColor}">${ev.killerName}</span> <span style="color:#cbd5e1;font-weight:500;">killed</span> <span style="color:${vColor}">${ev.victimName}</span>${hs}`;

    this.killFeed.unshift({
      id: ev.id,
      html,
      expiresAt: Date.now() + KILLFEED_DURATION_MS
    });
    if (this.killFeed.length > KILLFEED_MAX_ITEMS) {
      this.killFeed.length = KILLFEED_MAX_ITEMS;
    }
    this.renderKillFeedDom();
  }

  public pushSystemFeed(text: string, team?: TeamId): void {
    const color = team ? TEAMS[team].hex : '#94a3b8';
    this.killFeed.unshift({
      id: `${Date.now()}-${Math.random()}`,
      html: `<span style="color:${color}">${text}</span>`,
      expiresAt: Date.now() + KILLFEED_DURATION_MS
    });
    if (this.killFeed.length > KILLFEED_MAX_ITEMS) {
      this.killFeed.length = KILLFEED_MAX_ITEMS;
    }
    this.renderKillFeedDom();
  }

  private renderKillFeedDom(): void {
    const feedEl = this.hudEls?.feedEl ?? this.root.querySelector('#hud-feed');
    if (!feedEl) return;
    const now = Date.now();
    this.killFeed = this.killFeed.filter((k) => k.expiresAt > now);
    const nextHtml = this.killFeed.map((k) => `<div class="kill-row">${k.html}</div>`).join('');
    if (nextHtml !== this.lastFeedHtml) {
      this.lastFeedHtml = nextHtml;
      feedEl.innerHTML = nextHtml;
    }
  }

  public triggerHitMarker(headshot: boolean): void {
    const el = this.hudEls?.hitmarker ?? (this.root.querySelector('#hud-hitmarker') as HTMLElement | null);
    if (!el) return;
    el.classList.toggle('headshot', headshot);
    el.classList.remove('show');
    // Restart scale pop animation only on hit event (rare, never per frame).
    void el.offsetWidth;
    el.classList.add('show');
    if (this.hitMarkerTimeout) window.clearTimeout(this.hitMarkerTimeout);
    this.hitMarkerTimeout = window.setTimeout(() => {
      el.classList.remove('show');
    }, headshot ? 150 : 105);
  }

  public triggerTakeDamage(): void {
    const el = this.hudEls?.damageVig ?? (this.root.querySelector('#hud-damage') as HTMLElement | null);
    if (!el) return;
    el.style.opacity = '1';
    if (this.dmgTimeout) window.clearTimeout(this.dmgTimeout);
    this.dmgTimeout = window.setTimeout(() => {
      el.style.opacity = '0';
    }, 240);
  }

  public togglePause(): void {
    if (this.screen !== 'hud') return;
    this.paused = !this.paused;
    this.render();
  }

  public updateHud(data: {
    hp: number;
    weapon: WeaponId;
    ammo: number;
    reserveAmmo: number;
    magSize: number;
    reloading: boolean;
    ads: boolean;
    aimingAtEnemy: boolean;
    spread: number;
    roundNumber: number;
    totalRounds: number;
    timeRemaining: number;
    scores: TeamScores;
    roundKills: TeamScores;
    lobbyId: string;
    alive: boolean;
    respawnRemainingSec: number;
    spectatingName: string | null;
    touchMode?: boolean;
    crouching?: boolean;
    damageArcs?: DamageArcData[];
  }): void {
    if (this.screen !== 'hud') return;
    if (typeof data.touchMode === 'boolean' && data.touchMode !== this.touchMode) {
      this.setTouchMode(data.touchMode);
    }
    this.touchControls.setAlive(data.alive);

    const els = this.hudEls;
    if (!els) return;
    const c = this.hudCache;

    const sA = String(data.scores.alpha);
    if (els.sAlpha && sA !== c.sAlpha) { c.sAlpha = sA; els.sAlpha.textContent = sA; }
    const sB = String(data.scores.bravo);
    if (els.sBravo && sB !== c.sBravo) { c.sBravo = sB; els.sBravo.textContent = sB; }
    const rkA = this.touchMode ? `${data.roundKills.alpha}K` : `${this.getTeamName('alpha')} (${data.roundKills.alpha}K)`;
    if (els.rkAlpha && rkA !== c.rkAlpha) { c.rkAlpha = rkA; els.rkAlpha.textContent = rkA; }
    const rkB = this.touchMode ? `${data.roundKills.bravo}K` : `(${data.roundKills.bravo}K) ${this.getTeamName('bravo')}`;
    if (els.rkBravo && rkB !== c.rkBravo) { c.rkBravo = rkB; els.rkBravo.textContent = rkB; }
    const rnd = `R${data.roundNumber}/${data.totalRounds}` + (this.touchMode ? '' : ` · ${data.lobbyId.toUpperCase()}`);
    if (els.round && rnd !== c.round) { c.round = rnd; els.round.textContent = rnd; }
    const m = Math.floor(data.timeRemaining / 60);
    const s = Math.floor(data.timeRemaining % 60);
    const tStr = `${m}:${s.toString().padStart(2, '0')}`;
    if (els.timer && tStr !== c.timer) { c.timer = tStr; els.timer.textContent = tStr; }

    if (data.hp !== c.hp) {
      c.hp = data.hp;
      if (els.hpVal) els.hpVal.textContent = `${data.hp}`;
      if (els.hpFill) {
        const pct = Math.max(0, Math.min(100, (data.hp / MAX_PLAYER_HP) * 100));
        els.hpFill.style.width = `${pct}%`;
        const isLow = pct <= 35;
        if (isLow !== c.hpLow) {
          c.hpLow = isLow;
          els.hpFill.style.background = isLow ? '#ef4444' : '#22c55e';
        }
      }
    }

    const wepText = WEAPONS[data.weapon].name + (this.touchMode ? '' : ' [1/2]');
    if (els.wepName && wepText !== c.wep) { c.wep = wepText; els.wepName.textContent = wepText; }

    if (data.ammo !== c.ammo || data.reserveAmmo !== c.reserve) {
      c.ammo = data.ammo;
      c.reserve = data.reserveAmmo;
      if (els.ammoVal) els.ammoVal.textContent = String(data.ammo);
      if (els.ammoReserve) els.ammoReserve.textContent = String(data.reserveAmmo);
      if (els.ammoWrap) {
        const low = data.ammo > 0 && data.ammo <= Math.max(3, Math.ceil(data.magSize * 0.2));
        if (this.touchMode && els.tcReload) {
          els.tcReload.classList.toggle('low', !data.reloading && (low || data.ammo === 0));
        }
        els.ammoWrap.classList.toggle('low', low);
        els.ammoWrap.classList.toggle('empty', data.ammo === 0);
      }
    }
    if (this.touchMode && els.tcReload) {
      els.tcReload.classList.toggle('reloading', data.reloading);
    }

    if (els.ammoStatus) {
      let status = '';
      if (data.reloading) status = 'RELOADING…';
      else if (data.ammo === 0 && data.reserveAmmo === 0) status = 'OUT OF AMMO';
      else if (data.ammo === 0) status = 'RELOAD';
      else if (data.ammo <= Math.max(3, Math.ceil(data.magSize * 0.2))) status = 'LOW AMMO';
      if (els.ammoStatus.textContent !== status) els.ammoStatus.textContent = status;
      els.ammoStatus.classList.toggle('danger', status === 'OUT OF AMMO' || status === 'LOW AMMO');
      els.ammoStatus.classList.toggle('reloading', data.reloading);
    }

    if (els.specEl) {
      if (data.alive !== c.alive) {
        els.specEl.style.display = !data.alive ? 'flex' : 'none';
      }
      if (!data.alive) {
        const secText = data.respawnRemainingSec > 0 ? `${data.respawnRemainingSec.toFixed(1)}s` : 'NOW';
        const nextHtml = `
          <div class="respawn-kicker">You're down</div>
          <div class="respawn-title">Re-awakening in</div>
          <div class="respawn-timer tabular">${secText}</div>
          <div class="respawn-sub">${
            data.spectatingName
              ? `Watching ${this.escapeAttr(data.spectatingName)} · ${this.touchMode ? 'Tap Prev/Next to switch' : 'Q/E to switch'}`
              : 'Hang tight — you will be back in the fight'
          }</div>
        `;
        if (nextHtml !== this.lastRespawnHtml) {
          this.lastRespawnHtml = nextHtml;
          els.specEl.innerHTML = nextHtml;
        }
      } else {
        this.lastRespawnHtml = '';
      }
    }

    const showLock = !this.touchMode && data.alive && !document.pointerLockElement;
    if (els.lockEl && showLock !== c.locked) {
      c.locked = showLock;
      els.lockEl.style.display = showLock ? 'block' : 'none';
    }

    this.renderKillFeedDom();
    this.renderDamageArcs(data.alive ? (data.damageArcs ?? []) : []);

    const isCrouched = Boolean(data.alive && data.crouching);
    if (els.crouchEl && isCrouched !== c.crouching) {
      c.crouching = isCrouched;
      els.crouchEl.classList.toggle('active', isCrouched);
    }

    if (els.chRoot) {
      if (data.alive !== c.alive) {
        c.alive = data.alive;
        els.chRoot.style.display = data.alive ? '' : 'none';
      }
      if (data.aimingAtEnemy !== c.onEnemy) {
        c.onEnemy = data.aimingAtEnemy;
        els.chRoot.classList.toggle('on-enemy', data.aimingAtEnemy);
      }
      if (data.ads !== c.ads) {
        c.ads = data.ads;
        els.chRoot.classList.toggle('ads', data.ads);
      }
    }
    if (els.chTop && els.chBot && els.chLeft && els.chRight) {
      const spread = this.touchMode ? data.spread * 0.72 : data.spread;
      const g = Math.max(3, Math.round((spread - (data.aimingAtEnemy ? 1.5 : 0)) * 2) / 2);
      if (g !== c.spread) {
        c.spread = g;
        els.chTop.style.transform = `translate3d(-50%, calc(-100% - ${g}px), 0)`;
        els.chBot.style.transform = `translate3d(-50%, ${g}px, 0)`;
        els.chLeft.style.transform = `translate3d(calc(-100% - ${g}px), -50%, 0)`;
        els.chRight.style.transform = `translate3d(${g}px, -50%, 0)`;
      }
    }
  }

  private renderDamageArcs(arcs: DamageArcData[]): void {
    const container = this.hudEls?.dmgArcs;
    if (!container) return;
    if (arcs.length === 0) {
      if (this.lastDmgArcsKey !== '') {
        this.lastDmgArcsKey = '';
        container.innerHTML = '';
      }
      return;
    }

    const key = arcs
      .map(
        (a) =>
          `${Math.round(a.angleDeg * 2)},${Math.round(a.alpha * 100)},${Math.round(a.intensity * 100)},${a.headshot ? 1 : 0}`
      )
      .join('|');
    if (key === this.lastDmgArcsKey) return;
    this.lastDmgArcsKey = key;

    const cx = 120;
    const cy = 120;
    const r = 90;

    container.innerHTML = arcs
      .map((a) => {
        const halfSpanDeg = 18 + a.intensity * 13;
        const rad = (halfSpanDeg * Math.PI) / 180;
        const x1 = cx - Math.sin(rad) * r;
        const y1 = cy - Math.cos(rad) * r;
        const x2 = cx + Math.sin(rad) * r;
        const y2 = cy - Math.cos(rad) * r;
        const outerR = r + 3 + a.intensity * 4.5;
        const innerR = r - (1.5 + a.intensity * 3);
        const ox1 = cx - Math.sin(rad) * outerR;
        const oy1 = cy - Math.cos(rad) * outerR;
        const ox2 = cx + Math.sin(rad) * outerR;
        const oy2 = cy - Math.cos(rad) * outerR;
        const midX = cx;
        const midOuterY = cy - outerR;
        const midInnerY = cy - innerR;
        // Tapered crescent arc pointing straight up (12 o'clock) before rotation.
        const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${((ox1 + midX) / 2).toFixed(1)} ${((oy1 + midOuterY) / 2 - 2).toFixed(1)} ${midX} ${midOuterY.toFixed(1)} Q ${((ox2 + midX) / 2).toFixed(1)} ${((oy2 + midOuterY) / 2 - 2).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)} Q ${((x2 + midX) / 2).toFixed(1)} ${((y2 + midInnerY) / 2 + 1).toFixed(1)} ${midX} ${midInnerY.toFixed(1)} Q ${((x1 + midX) / 2).toFixed(1)} ${((y1 + midInnerY) / 2 + 1).toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)} Z`;
        const fill = a.headshot ? '#ff1744' : '#ff2e38';
        const corePath = a.headshot
          ? `<path d="M ${(cx - Math.sin(rad * 0.65) * r).toFixed(1)} ${(cy - Math.cos(rad * 0.65) * r).toFixed(1)} A ${r} ${r} 0 0 1 ${(cx + Math.sin(rad * 0.65) * r).toFixed(1)} ${(cy - Math.cos(rad * 0.65) * r).toFixed(1)}" fill="none" stroke="rgba(255,245,245,0.9)" stroke-width="2" stroke-linecap="round" />`
          : '';
        return `<svg class="dmg-arc-layer${a.headshot ? ' headshot' : ''}" viewBox="0 0 240 240" style="transform:rotate(${a.angleDeg.toFixed(1)}deg);opacity:${a.alpha.toFixed(3)}">
          <path d="${d}" fill="${fill}" />
          ${corePath}
        </svg>`;
      })
      .join('');
  }

  public finishLoading(): void {
    if (this.screen === 'loading') this.setScreen('hud');
  }

  public render(): void {
    if (this.screen !== 'hud') {
      this.touchControls.unmount();
      this.hudEls = null;
    }
    if (this.screen === 'loading') {
      this.root.innerHTML = '<div class="backdrop match-loading" role="status">Loading Iron Yard…</div>';
      return;
    }

    if (this.screen === 'hud') {
      this.lastFeedHtml = '';
      this.lastDmgArcsKey = '';
      this.root.innerHTML = `
        <div class="damage-vignette" id="hud-damage"></div>
        <div class="dmg-arcs" id="hud-dmg-arcs" aria-hidden="true"></div>
        <div class="hud-top-bar tabular">
          <div class="score-block" style="color:${TEAMS.alpha.hex}">
            <span>${TEAMS.alpha.badge}</span>
            <span id="hud-score-alpha">0</span>
            <span class="alive-pips" id="hud-rk-alpha">${this.touchMode ? '0K' : this.escapeAttr(this.getTeamName('alpha')) + ' (0K)'}</span>
          </div>
          <div class="round-center">
            <div class="round-timer" id="hud-timer">5:00</div>
            <div class="round-sub" id="hud-round">R1/3 · LOBBY-1</div>
          </div>
          <div class="score-block" style="color:${TEAMS.bravo.hex}">
            <span class="alive-pips" id="hud-rk-bravo">${this.touchMode ? '0K' : '(0K) ' + this.escapeAttr(this.getTeamName('bravo'))}</span>
            <span id="hud-score-bravo">0</span>
            <span>${TEAMS.bravo.badge}</span>
          </div>
        </div>

        <div class="kill-feed" id="hud-feed"></div>
        <div class="respawn-panel" id="hud-respawn" style="display:none;"></div>

        <div class="crosshair" id="hud-crosshair">
          <div class="ch-dot"></div>
          <div class="ch-arm" id="ch-top" style="width:2px;height:8px;"></div>
          <div class="ch-arm" id="ch-bot" style="width:2px;height:8px;"></div>
          <div class="ch-arm" id="ch-left" style="width:8px;height:2px;"></div>
          <div class="ch-arm" id="ch-right" style="width:8px;height:2px;"></div>
        </div>
        <div class="hitmarker" id="hud-hitmarker">
          <span style="left:12px;top:0;width:2px;height:8px;"></span>
          <span style="left:12px;bottom:0;width:2px;height:8px;"></span>
          <span style="top:12px;left:0;width:8px;height:2px;"></span>
          <span style="top:12px;right:0;width:8px;height:2px;"></span>
        </div>

        <div class="lock-prompt" id="hud-lock-prompt">Click arena to lock mouse · WASD Move · Ctrl Crouch Toggle (works while firing) · LMB Fire · RMB ADS · R Reload · 1/2 Swap</div>

        <div class="hud-bottom-left tabular">
          <div class="crouch-indicator" id="hud-crouch-indicator" aria-live="polite" aria-label="Crouched stance">
            <svg class="crouch-icon" viewBox="0 0 32 32" aria-hidden="true">
              <circle cx="20.5" cy="7" r="3" fill="currentColor"/>
              <path d="M16.5 11.5 9.5 18l9.5 1.2L22 27" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M9.5 18 6 26.5h7.5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>
              <path d="M16.5 11.5 22 14.5h6" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="crouch-label">CROUCH</span>
          </div>
          <div class="label" style="margin-bottom:2px;">Health</div>
          <div class="hp-value" id="hud-hp">${MAX_PLAYER_HP}</div>
          <div class="hp-track"><div class="hp-fill" id="hud-hp-fill" style="width:100%"></div></div>
        </div>

        <div class="hud-bottom-right tabular">
          <div class="label" id="hud-weapon" style="margin-bottom:2px;">${WEAPONS.rifle.name} [1/2]</div>
          <div class="ammo-value" id="hud-ammo-wrap"><span id="hud-ammo">${WEAPONS.rifle.magSize}</span><span class="ammo-sep">/</span><span class="ammo-reserve" id="hud-ammo-reserve">${WEAPONS.rifle.reserveAmmo}</span></div>
          <div class="ammo-status" id="hud-ammo-status" aria-live="polite"></div>
        </div>

        ${
          this.paused
            ? `<div class="backdrop interactive">
                 <div class="shell" style="max-width:360px;">
                   <h2 class="brand-title" style="font-size:1.6rem;margin-bottom:14px;">Match Paused</h2>
                   <div class="stack">
                     <button class="btn btn-primary" id="btn-resume">Resume</button>
                     <button class="btn btn-secondary" id="btn-pause-settings">Controls & Audio</button>
                     <button class="btn btn-ghost" id="btn-exit-match">Leave Match</button>
                   </div>
                 </div>
               </div>`
            : ''
        }
      `;
      this.root.querySelector('#btn-resume')?.addEventListener('click', () => this.togglePause());
      this.root.querySelector('#btn-pause-settings')?.addEventListener('click', () => this.setScreen('settings'));
      this.root.querySelector('#btn-exit-match')?.addEventListener('click', () => this.actions.onExitMatch());
      this.touchControls.mount(this.root);
      this.touchControls.setVisible(this.touchMode && !this.paused);
      // Cache all HUD element references once per HUD render.
      this.hudEls = {
        sAlpha: this.root.querySelector('#hud-score-alpha'),
        sBravo: this.root.querySelector('#hud-score-bravo'),
        rkAlpha: this.root.querySelector('#hud-rk-alpha'),
        rkBravo: this.root.querySelector('#hud-rk-bravo'),
        round: this.root.querySelector('#hud-round'),
        timer: this.root.querySelector('#hud-timer'),
        hpVal: this.root.querySelector('#hud-hp'),
        hpFill: this.root.querySelector('#hud-hp-fill') as HTMLElement | null,
        wepName: this.root.querySelector('#hud-weapon'),
        ammoVal: this.root.querySelector('#hud-ammo'),
        ammoWrap: this.root.querySelector('#hud-ammo-wrap') as HTMLElement | null,
        ammoReserve: this.root.querySelector('#hud-ammo-reserve'),
        ammoStatus: this.root.querySelector('#hud-ammo-status') as HTMLElement | null,
        specEl: this.root.querySelector('#hud-respawn') as HTMLElement | null,
        lockEl: this.root.querySelector('#hud-lock-prompt') as HTMLElement | null,
        feedEl: this.root.querySelector('#hud-feed'),
        dmgArcs: this.root.querySelector('#hud-dmg-arcs') as HTMLElement | null,
        crouchEl: this.root.querySelector('#hud-crouch-indicator') as HTMLElement | null,
        hitmarker: this.root.querySelector('#hud-hitmarker') as HTMLElement | null,
        damageVig: this.root.querySelector('#hud-damage') as HTMLElement | null,
        tcReload: this.root.querySelector('#tc-reload'),
        chRoot: this.root.querySelector('#hud-crosshair') as HTMLElement | null,
        chTop: this.root.querySelector('#ch-top') as HTMLElement | null,
        chBot: this.root.querySelector('#ch-bot') as HTMLElement | null,
        chLeft: this.root.querySelector('#ch-left') as HTMLElement | null,
        chRight: this.root.querySelector('#ch-right') as HTMLElement | null
      };
      this.hudCache = {
        sAlpha: '',
        sBravo: '',
        rkAlpha: '',
        rkBravo: '',
        round: '',
        timer: '',
        hp: -1,
        hpLow: false,
        wep: '',
        ammo: -1,
        reserve: -1,
        spread: -1,
        alive: true,
        onEnemy: false,
        ads: false,
        crouching: false,
        locked: false
      };
      return;
    }

    if (this.screen === 'menu') {
      const inviteCode = this.inviteCode;
      const joinPanelOpen = Boolean(inviteCode || this.joinDraft);
      const codeValue = this.joinDraft || inviteCode || '';
      this.root.innerHTML = `
        <div class="backdrop interactive">
          <div class="shell">
            <h1 class="brand-title">IRON YARD</h1>
            <p class="brand-sub">Multi-Lobby Team Battle · Global Match & Leaderboards</p>
            ${
              inviteCode
                ? `<div class="invite-banner" role="status">
                     <span>You're invited to room <strong class="tabular">${inviteCode}</strong> — enter your callsign to join.</span>
                   </div>`
                : ''
            }
            ${this.errorMsg ? `<div class="alert-error" role="alert">${this.errorMsg}</div>` : ''}
            <label class="label" for="input-name">Callsign</label>
            <input class="input" id="input-name" maxlength="16" value="${this.escapeAttr(this.playerName)}" placeholder="Enter callsign" />
            <div class="stack">
              <button class="btn btn-primary" id="btn-practice">Play Bot Skirmish (10v10 Offline)</button>
              <div class="row">
                <button class="btn btn-secondary" id="btn-create">Create Match Room</button>
                <button class="btn btn-secondary" id="btn-toggle-join">Join Match</button>
              </div>
              <div id="join-panel" style="display:${joinPanelOpen ? 'block' : 'none'};">
                <div class="row">
                  <input class="input" id="input-code" maxlength="512" placeholder="ROOM CODE OR INVITE LINK" value="${this.escapeAttr(codeValue)}" autocomplete="off" spellcheck="false" style="margin-bottom:0;" />
                  <button class="btn btn-primary" id="btn-join-go" style="flex:0 0 110px;">Join</button>
                </div>
              </div>
              <button class="btn btn-ghost" id="btn-settings">Controls & Audio Settings</button>
            </div>
          </div>
        </div>
      `;
      const nameInput = this.root.querySelector('#input-name') as HTMLInputElement;
      const codeInput = this.root.querySelector('#input-code') as HTMLInputElement;
      const syncName = () => {
        this.playerName = nameInput.value.trim() || 'Operator';
      };
      const join = () => {
        syncName();
        this.joinDraft = codeInput.value.trim();
        const code = extractRoomCode(this.joinDraft);
        if (!code) {
          this.setError('Enter a room code or paste an invite link.');
          return;
        }
        void this.actions.onJoinRoom(code, this.playerName);
      };
      this.root.querySelector('#btn-practice')?.addEventListener('click', () => {
        syncName();
        this.actions.onPlayPractice(this.playerName);
      });
      this.root.querySelector('#btn-create')?.addEventListener('click', () => {
        syncName();
        void this.actions.onCreateRoom(this.playerName);
      });
      this.root.querySelector('#btn-toggle-join')?.addEventListener('click', () => {
        const p = this.root.querySelector('#join-panel') as HTMLElement | null;
        if (!p) return;
        p.style.display = p.style.display === 'none' ? 'block' : 'none';
        if (p.style.display === 'block') codeInput.focus();
      });
      this.root.querySelector('#btn-join-go')?.addEventListener('click', join);
      [nameInput, codeInput].forEach((el) =>
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') join();
        })
      );
      this.root.querySelector('#btn-settings')?.addEventListener('click', () => {
        syncName();
        this.setScreen('settings');
      });
      if (inviteCode) {
        nameInput.focus();
        nameInput.select();
      }
      return;
    }

    if (this.screen === 'settings') {
      this.root.innerHTML = `
        <div class="backdrop interactive">
          <div class="shell">
            <h2 class="brand-title" style="font-size:1.6rem;margin-bottom:16px;">Controls & Audio</h2>
            <label class="label">${this.touchMode ? 'Touch Look Sensitivity' : 'Mouse Sensitivity'}: <span class="tabular">${this.sensitivity.toFixed(2)}x</span></label>
            <input type="range" id="sens-slider" min="25" max="250" value="${Math.round(this.sensitivity * 100)}" style="width:100%;margin-bottom:16px;" />
            <label class="label">Master Volume: <span class="tabular">${Math.round(this.volume * 100)}%</span></label>
            <input type="range" id="vol-slider" min="0" max="100" value="${Math.round(this.volume * 100)}" style="width:100%;margin-bottom:16px;" />
            <div class="row" style="margin-bottom:18px;">
              <button class="btn ${this.muted ? 'btn-primary' : 'btn-secondary'}" id="btn-mute">${this.muted ? 'Unmute Audio' : 'Mute Audio'}</button>
            </div>
            <div style="font-size:0.82rem;color:var(--text-muted);margin-bottom:16px;line-height:1.5;">
              ${
                this.touchMode
                  ? 'Push forward to sprint · Drag the right fire button to track · Tap the scope to aim'
                  : 'WASD Move · Shift Sprint · Ctrl Crouch Toggle (works while firing) · Space Jump · LMB Fire · RMB Aim · R Reload · 1/2 Swap Weapon'
              }
            </div>
            <button class="btn btn-primary" id="btn-back" style="width:100%;">Done</button>
          </div>
        </div>
      `;
      const sensSlider = this.root.querySelector('#sens-slider') as HTMLInputElement;
      const volSlider = this.root.querySelector('#vol-slider') as HTMLInputElement;
      sensSlider.addEventListener('input', () => {
        this.sensitivity = Number(sensSlider.value) / 100;
        this.actions.onSettingsChanged(this.sensitivity, this.volume, this.muted);
      });
      volSlider.addEventListener('input', () => {
        this.volume = Number(volSlider.value) / 100;
        this.actions.onSettingsChanged(this.sensitivity, this.volume, this.muted);
      });
      this.root.querySelector('#btn-mute')?.addEventListener('click', () => {
        this.muted = !this.muted;
        this.actions.onSettingsChanged(this.sensitivity, this.volume, this.muted);
        this.render();
      });
      this.root.querySelector('#btn-back')?.addEventListener('click', () =>
        this.setScreen(this.settingsFromMatch ? 'hud' : this.roomState ? 'lobby' : 'menu')
      );
      return;
    }

    if (this.screen === 'lobby' && this.roomState) {
      const room = this.roomState;
      const isHost = room.hostId === this.localPlayerId;
      const me = room.players.find((p) => p.id === this.localPlayerId);

      // Dedicated clean countdown screen (never overlaps the lobby modal)
      if (room.phase === 'countdown') {
        const myTeamName = me ? this.getTeamName(me.team) : '';
        const myTeamColor = me ? TEAMS[me.team].hex : '#38bdf8';
        this.root.innerHTML = `
          <div class="backdrop interactive">
            <div class="shell" style="text-align:center;">
              <div class="label">Deploying To ${me?.lobbyId.toUpperCase() ?? 'LOBBY-1'}</div>
              <div style="font-weight:800;font-size:1.15rem;color:${myTeamColor};margin-bottom:14px;">
                ${me ? `${TEAMS[me.team].badge} ${myTeamName}` : ''}
              </div>
              <div class="countdown-round">Round ${room.roundNumber}</div>
              <div class="deploy-countdown">
                <span class="deploy-countdown-value tabular">${room.countdownSeconds}</span>
                <span class="deploy-countdown-unit">${room.countdownSeconds === 1 ? 'second' : 'seconds'}</span>
              </div>
              <p class="brand-sub" style="margin-bottom:0;">Get ready — match is locked</p>
            </div>
          </div>
        `;
        return;
      }

      const alphaPlayers = room.players.filter((p) => p.team === 'alpha');
      const bravoPlayers = room.players.filter((p) => p.team === 'bravo');
      const lobbiesNeeded = Math.max(1, Math.ceil(room.players.length / 10));
      const canStart = isHost && room.phase === 'lobby' && !room.locked;
      const canRematch = isHost && room.phase === 'match_end';

      const renderTeam = (team: TeamId, list: typeof alphaPlayers) => `
        <div class="team-col">
          <div class="team-col-header" style="color:${TEAMS[team].hex}">
            <span>${TEAMS[team].badge} ${this.getTeamName(team)} (${list.length})</span>
            ${me?.team !== team && !room.locked ? `<button class="btn btn-ghost" data-join-team="${team}" style="flex:0;padding:3px 10px;font-size:0.75rem;">Switch</button>` : ''}
          </div>
          ${list
            .map(
              (p) => `
              <div class="roster-row">
                <span>${p.isHost ? '★ ' : ''}${p.name}</span>
                <span class="status-pill ${p.ready ? 'ready' : ''}">${p.ready ? 'Ready' : 'Waiting'}</span>
              </div>`
            )
            .join('')}
        </div>
      `;

      this.root.innerHTML = `
        <div class="backdrop interactive">
          <div class="shell shell-wide">
            <div class="lobby-header">
              <div>
                <div class="label" style="margin-bottom:2px;">Match Room Code</div>
                <div class="row" style="gap:10px;">
                  <div class="code-badge tabular">${room.code}</div>
                  <button class="btn btn-secondary" id="btn-copy-invite" style="flex:0 0 auto;padding:6px 12px;font-size:0.78rem;">Copy Invite Link</button>
                </div>
                <div class="invite-hint">Share this link — it opens the room with the code already filled in.</div>
              </div>
              <div style="text-align:right;">
                <div class="label" style="margin-bottom:2px;">Dynamic Lobbies (Max 10/Lobby)</div>
                <div class="tabular" style="font-weight:700;">${room.players.length} Players · ${lobbiesNeeded} ${lobbiesNeeded === 1 ? 'Lobby' : 'Lobbies'}</div>
              </div>
            </div>
            ${this.errorMsg ? `<div class="alert-error">${this.errorMsg}</div>` : ''}
            <div class="config-grid">
              <div>
                <label class="label">Team A Name</label>
                <input class="input" id="cfg-teama" maxlength="18" value="${room.config.teamAName}" ${!isHost || room.locked ? 'disabled' : ''} style="margin-bottom:0;padding:8px 10px;" />
              </div>
              <div>
                <label class="label">Team B Name</label>
                <input class="input" id="cfg-teamb" maxlength="18" value="${room.config.teamBName}" ${!isHost || room.locked ? 'disabled' : ''} style="margin-bottom:0;padding:8px 10px;" />
              </div>
              <div>
                <label class="label">Rounds</label>
                <input class="input tabular" id="cfg-rounds" type="number" min="1" max="9" value="${room.config.totalRounds}" ${!isHost || room.locked ? 'disabled' : ''} style="margin-bottom:0;padding:8px 10px;" />
              </div>
              <div>
                <label class="label">Round Min</label>
                <input class="input tabular" id="cfg-duration" type="number" min="1" max="15" value="${room.config.roundDurationMin}" ${!isHost || room.locked ? 'disabled' : ''} style="margin-bottom:0;padding:8px 10px;" />
              </div>
            </div>
            <div class="teams-grid">
              ${renderTeam('alpha', alphaPlayers)}
              ${renderTeam('bravo', bravoPlayers)}
            </div>
            <div class="row">
              ${
                canStart
                  ? `<button class="btn btn-primary" id="btn-start" ${room.players.length < 2 ? 'disabled' : ''}>Start Global Match (${room.players.length} Players)</button>`
                  : canRematch
                    ? `<button class="btn btn-primary" id="btn-rematch-lobby">Play Again</button>`
                    : room.phase === 'intermission'
                      ? `<div style="flex:1;color:var(--text-muted);font-size:0.9rem;">Next round starts automatically…</div>`
                      : room.phase === 'match_end'
                        ? `<div style="flex:1;color:var(--text-muted);font-size:0.9rem;">Waiting for host…</div>`
                        : `<button class="btn ${me?.ready ? 'btn-secondary' : 'btn-primary'}" id="btn-ready">${me?.ready ? 'Unready' : 'Ready Up'}</button>`
              }
              <button class="btn btn-ghost" id="btn-leave">Leave Room</button>
            </div>
          </div>
        </div>
      `;

      if (isHost && !room.locked) {
        const sendCfg = () => {
          this.actions.onUpdateConfig({
            teamAName: (this.root.querySelector('#cfg-teama') as HTMLInputElement).value,
            teamBName: (this.root.querySelector('#cfg-teamb') as HTMLInputElement).value,
            totalRounds: Number((this.root.querySelector('#cfg-rounds') as HTMLInputElement).value),
            roundDurationMin: Number((this.root.querySelector('#cfg-duration') as HTMLInputElement).value)
          });
        };
        ['#cfg-teama', '#cfg-teamb', '#cfg-rounds', '#cfg-duration'].forEach((id) => {
          this.root.querySelector(id)?.addEventListener('change', sendCfg);
        });
      }

      this.root.querySelector('#btn-copy-invite')?.addEventListener('click', (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        const inviteLink = buildInviteLink(room.code);
        void copyTextToClipboard(inviteLink)
          .then(() => {
            btn.textContent = '✓ Link Copied!';
            window.setTimeout(() => {
              btn.textContent = 'Copy Invite Link';
            }, 1600);
          })
          .catch(() => {
            window.prompt('Copy this invite link:', inviteLink);
          });
      });
      this.root.querySelectorAll('[data-join-team]').forEach((el) =>
        el.addEventListener('click', () =>
          this.actions.onSwitchTeam(el.getAttribute('data-join-team') as TeamId)
        )
      );
      this.root.querySelector('#btn-start')?.addEventListener('click', () => this.actions.onStartMatch());
      this.root
        .querySelector('#btn-rematch-lobby')
        ?.addEventListener('click', () => this.actions.onRematch());
      this.root.querySelector('#btn-ready')?.addEventListener('click', () =>
        this.actions.onToggleReady(!(me?.ready ?? false))
      );
      this.root.querySelector('#btn-leave')?.addEventListener('click', () => this.actions.onLeaveRoom());
      return;
    }

    if (this.screen === 'intermission' && this.intermission) {
      const inter = this.intermission;
      const winLabel =
        inter.winnerTeam === 'draw'
          ? `ROUND ${inter.roundNumber} DRAW`
          : `${this.getTeamName(inter.winnerTeam, inter.config).toUpperCase()} WIN ROUND ${inter.roundNumber}!`;

      this.root.innerHTML = `
        <div class="backdrop interactive">
          <div class="shell shell-wide">
            <div class="lobby-header">
              <div>
                <h2 class="brand-title" style="font-size:1.85rem;">${winLabel}</h2>
                <div class="tabular" style="color:var(--text-muted);font-size:0.9rem;">
                  Round Kills: ${this.getTeamName('alpha', inter.config)} ${inter.roundKills.alpha} — ${inter.roundKills.bravo} ${this.getTeamName('bravo', inter.config)} ·
                  Match Rounds: ${inter.scores.alpha} — ${inter.scores.bravo}
                </div>
              </div>
              <div style="text-align:right;">
                <div class="label">Next Round In</div>
                <div class="code-badge tabular" id="intermission-timer">${inter.intermissionSeconds}s</div>
              </div>
            </div>
            <div class="label">Round ${inter.roundNumber} — Top 5 Assassins</div>
            <table class="scoreboard-table tabular">
              <thead>
                <tr><th>#</th><th>Player</th><th>Team</th><th>Kills</th><th>Deaths</th></tr>
              </thead>
              <tbody>
                ${inter.topAssassins
                  .map(
                    (a) => `
                    <tr>
                      <td>${a.rank}</td>
                      <td>${a.name}</td>
                      <td style="color:${TEAMS[a.team].hex};font-weight:700;">${TEAMS[a.team].badge} ${this.getTeamName(a.team, inter.config)}</td>
                      <td>${a.kills}</td>
                      <td>${a.deaths}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
      return;
    }

    if (this.screen === 'match_end' && this.matchEnd) {
      const m = this.matchEnd;
      const isHost = this.roomState?.hostId === this.localPlayerId;
      const teamA = this.getTeamName('alpha', m.config);
      const teamB = this.getTeamName('bravo', m.config);
      const title =
        m.winnerTeam === 'draw'
          ? 'MATCH DRAW'
          : `${this.getTeamName(m.winnerTeam, m.config).toUpperCase()} ARE CHAMPIONS!`;

      this.root.innerHTML = `
        <div class="backdrop interactive" style="overflow-y:auto;">
          <div class="shell shell-wide" style="max-height:92vh;overflow-y:auto;">
            <h2 class="brand-title" style="font-size:2.1rem;">${title}</h2>
            <p class="brand-sub tabular">Round Wins: ${teamA} ${m.scores.alpha} — ${m.scores.bravo} ${teamB}</p>

            <div class="summary-grid tabular">
              <div class="summary-stat"><div class="label">Rounds Played</div><strong>${m.totalRoundsPlayed}</strong></div>
              <div class="summary-stat"><div class="label">Match Duration</div><strong>${m.totalDurationSec}s</strong></div>
              <div class="summary-stat"><div class="label">Total Eliminations</div><strong>${m.totalEliminations} (${m.totalPlayers} Players)</strong></div>
            </div>

            <div class="label">Final Top 5 Assassins</div>
            <table class="scoreboard-table tabular">
              <thead><tr><th>#</th><th>Player</th><th>Team</th><th>Total Kills</th></tr></thead>
              <tbody>
                ${m.topAssassins
                  .map(
                    (a) => `
                    <tr>
                      <td>${a.rank}</td>
                      <td>${a.name}</td>
                      <td style="color:${TEAMS[a.team].hex};font-weight:700;">${TEAMS[a.team].badge} ${this.getTeamName(a.team, m.config)}</td>
                      <td>${a.kills}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>

            <div class="label">Complete Player Leaderboard</div>
            <table class="scoreboard-table tabular">
              <thead>
                <tr><th>#</th><th>Player</th><th>Team</th><th>Lobby</th><th>Kills</th><th>Deaths</th><th>K/D</th></tr>
              </thead>
              <tbody>
                ${m.leaderboard
                  .map(
                    (p) => `
                    <tr>
                      <td>${p.rank}</td>
                      <td>${p.name}</td>
                      <td style="color:${TEAMS[p.team].hex};font-weight:700;">${TEAMS[p.team].badge} ${this.getTeamName(p.team, m.config)}</td>
                      <td>${p.lobbyId}</td>
                      <td>${p.kills}</td>
                      <td>${p.deaths}</td>
                      <td>${p.kd}</td>
                    </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
            <div class="row">
              ${
                isHost
                  ? `<button class="btn btn-primary" id="btn-rematch">Play Again</button>`
                  : `<div style="flex:1;color:var(--text-muted);font-size:0.9rem;">Waiting for host...</div>`
              }
              <button class="btn btn-ghost" id="btn-menu-end">Main Menu</button>
            </div>
          </div>
        </div>
      `;
      this.root.querySelector('#btn-rematch')?.addEventListener('click', () => this.actions.onRematch());
      this.root.querySelector('#btn-menu-end')?.addEventListener('click', () => this.actions.onLeaveRoom());
    }
  }
}

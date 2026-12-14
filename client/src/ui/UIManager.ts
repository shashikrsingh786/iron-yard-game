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

export type ScreenName = 'menu' | 'settings' | 'lobby' | 'hud' | 'intermission' | 'match_end';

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
  private hitMarkerTimeout: number | null = null;
  private dmgTimeout: number | null = null;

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
    if (this.screen !== 'hud' && this.screen !== 'intermission' && this.screen !== 'match_end') {
      this.screen = 'lobby';
    }
    this.render();
  }

  public showIntermission(payload: IntermissionPayload): void {
    this.intermission = payload;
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
    const feedEl = this.root.querySelector('#hud-feed');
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
    const el = this.root.querySelector('#hud-hitmarker') as HTMLElement | null;
    if (!el) return;
    el.style.opacity = '1';
    el.querySelectorAll('span').forEach((s) => {
      (s as HTMLElement).style.background = headshot ? '#ef4444' : '#ffffff';
    });
    if (this.hitMarkerTimeout) window.clearTimeout(this.hitMarkerTimeout);
    this.hitMarkerTimeout = window.setTimeout(() => {
      el.style.opacity = '0';
    }, 110);
  }

  public triggerTakeDamage(): void {
    const el = this.root.querySelector('#hud-damage') as HTMLElement | null;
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
  }): void {
    if (this.screen !== 'hud') return;
    if (typeof data.touchMode === 'boolean' && data.touchMode !== this.touchMode) {
      this.setTouchMode(data.touchMode);
    }
    this.touchControls.setAlive(data.alive);

    const sAlpha = this.root.querySelector('#hud-score-alpha');
    const sBravo = this.root.querySelector('#hud-score-bravo');
    const rkAlpha = this.root.querySelector('#hud-rk-alpha');
    const rkBravo = this.root.querySelector('#hud-rk-bravo');
    const roundEl = this.root.querySelector('#hud-round');
    const timerEl = this.root.querySelector('#hud-timer');
    const hpVal = this.root.querySelector('#hud-hp');
    const hpFill = this.root.querySelector('#hud-hp-fill') as HTMLElement | null;
    const wepName = this.root.querySelector('#hud-weapon');
    const ammoVal = this.root.querySelector('#hud-ammo');
    const specEl = this.root.querySelector('#hud-respawn') as HTMLElement | null;
    const lockEl = this.root.querySelector('#hud-lock-prompt') as HTMLElement | null;

    if (sAlpha) sAlpha.textContent = String(data.scores.alpha);
    if (sBravo) sBravo.textContent = String(data.scores.bravo);
    if (rkAlpha) rkAlpha.textContent = `${this.getTeamName('alpha')} (${data.roundKills.alpha}K)`;
    if (rkBravo) rkBravo.textContent = `(${data.roundKills.bravo}K) ${this.getTeamName('bravo')}`;
    if (roundEl) roundEl.textContent = `R${data.roundNumber}/${data.totalRounds} · ${data.lobbyId.toUpperCase()}`;
    if (timerEl) {
      const m = Math.floor(data.timeRemaining / 60);
      const s = Math.floor(data.timeRemaining % 60);
      timerEl.textContent = `${m}:${s.toString().padStart(2, '0')}`;
    }
    if (hpVal) hpVal.textContent = `${data.hp}`;
    if (hpFill) {
      const pct = Math.max(0, Math.min(100, (data.hp / MAX_PLAYER_HP) * 100));
      hpFill.style.width = `${pct}%`;
      hpFill.style.background = pct > 35 ? '#22c55e' : '#ef4444';
    }
    if (wepName) wepName.textContent = `${WEAPONS[data.weapon].name} [1/2]`;
    if (ammoVal) {
      ammoVal.textContent = '∞ UNLIMITED';
    }
    if (specEl) {
      specEl.style.display = !data.alive ? 'flex' : 'none';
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
          specEl.innerHTML = nextHtml;
        }
      } else {
        this.lastRespawnHtml = '';
      }
    }
    if (lockEl) {
      lockEl.style.display =
        !this.touchMode && data.alive && !document.pointerLockElement ? 'block' : 'none';
    }

    // Expire old kill feed items after 2.5s
    this.renderKillFeedDom();

    const chRoot = this.root.querySelector('#hud-crosshair') as HTMLElement | null;
    if (chRoot) {
      chRoot.style.display = data.alive ? '' : 'none';
      chRoot.classList.toggle('on-enemy', data.aimingAtEnemy);
    }
    const top = this.root.querySelector('#ch-top') as HTMLElement | null;
    const bot = this.root.querySelector('#ch-bot') as HTMLElement | null;
    const left = this.root.querySelector('#ch-left') as HTMLElement | null;
    const right = this.root.querySelector('#ch-right') as HTMLElement | null;
    if (top && bot && left && right) {
      const g = data.aimingAtEnemy ? Math.max(3, data.spread - 2) : data.spread;
      top.style.transform = `translate(-50%, calc(-100% - ${g}px))`;
      bot.style.transform = `translate(-50%, ${g}px)`;
      left.style.transform = `translate(calc(-100% - ${g}px), -50%)`;
      right.style.transform = `translate(${g}px, -50%)`;
    }
  }

  public render(): void {
    if (this.screen !== 'hud') {
      this.touchControls.unmount();
    }

    if (this.screen === 'hud') {
      this.root.innerHTML = `
        <div class="damage-vignette" id="hud-damage"></div>
        <div class="hud-top-bar tabular">
          <div class="score-block" style="color:${TEAMS.alpha.hex}">
            <span>${TEAMS.alpha.badge}</span>
            <span id="hud-score-alpha">0</span>
            <span class="alive-pips" id="hud-rk-alpha">${this.getTeamName('alpha')} (0K)</span>
          </div>
          <div class="round-center">
            <div class="round-timer" id="hud-timer">5:00</div>
            <div class="round-sub" id="hud-round">R1/3 · LOBBY-1</div>
          </div>
          <div class="score-block" style="color:${TEAMS.bravo.hex}">
            <span class="alive-pips" id="hud-rk-bravo">(0K) ${this.getTeamName('bravo')}</span>
            <span id="hud-score-bravo">0</span>
            <span>${TEAMS.bravo.badge}</span>
          </div>
        </div>

        <div class="kill-feed" id="hud-feed"></div>
        <div class="respawn-panel" id="hud-respawn" style="display:none;"></div>

        <div class="crosshair" id="hud-crosshair">
          <div class="ch-arm" id="ch-top" style="width:2px;height:9px;left:50%;top:50%;"></div>
          <div class="ch-arm" id="ch-bot" style="width:2px;height:9px;left:50%;top:50%;"></div>
          <div class="ch-arm" id="ch-left" style="width:9px;height:2px;left:50%;top:50%;"></div>
          <div class="ch-arm" id="ch-right" style="width:9px;height:2px;left:50%;top:50%;"></div>
        </div>
        <div class="hitmarker" id="hud-hitmarker">
          <span style="position:absolute;left:10px;top:0;width:2px;height:6px;background:#fff;"></span>
          <span style="position:absolute;left:10px;bottom:0;width:2px;height:6px;background:#fff;"></span>
          <span style="position:absolute;top:10px;left:0;width:6px;height:2px;background:#fff;"></span>
          <span style="position:absolute;top:10px;right:0;width:6px;height:2px;background:#fff;"></span>
        </div>

        <div class="lock-prompt" id="hud-lock-prompt">Click arena to lock mouse · WASD Move · LMB Fire · RMB ADS · 1/2 Swap · Ctrl Crouch</div>

        <div class="hud-bottom-left tabular">
          <div class="label" style="margin-bottom:2px;">Health</div>
          <div class="hp-value" id="hud-hp">${MAX_PLAYER_HP}</div>
          <div class="hp-track"><div class="hp-fill" id="hud-hp-fill" style="width:100%"></div></div>
        </div>

        <div class="hud-bottom-right tabular">
          <div class="label" id="hud-weapon" style="margin-bottom:2px;">VX-14 Carbine [1/2]</div>
          <div class="ammo-value" id="hud-ammo">∞ UNLIMITED</div>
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
                  ? 'Left Stick Move (Push Edge to Sprint) · Drag Right to Aim · Buttons: Fire, Aim, Jump, Crouch, Reload & Swap'
                  : 'WASD Move · Shift Sprint · Ctrl Crouch · Space Jump · LMB Fire · RMB Aim · R Reload · 1/2 Swap Weapon'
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
        this.setScreen(this.roomState ? 'lobby' : 'menu')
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

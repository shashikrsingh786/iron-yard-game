import * as THREE from 'three';
import {
  WEAPONS,
  getPlayerEyeY,
  type IntermissionPayload,
  type KillFeedEvent,
  type LobbyPlayerInfo,
  type PlayerInputPacket,
  type ShotConfirmedEvent,
  type TeamScores,
  type WeaponId,
  type WorldSnapshot
} from '@wobble/shared';
import { MapBuilder } from '../arena/MapBuilder.js';
import type { NetworkClient } from '../network/NetworkClient.js';
import { FPSWeaponViewmodel } from '../player/FPSWeaponViewmodel.js';
import { PlayerEntity } from '../player/PlayerEntity.js';
import { AudioManager } from './AudioManager.js';
import { FPSCameraController } from './Camera.js';
import {
  detectTouchDevice,
  isConstrainedMobileDevice,
  MobileResolution,
  subscribeInputModeChange
} from './device.js';
import { playerHit } from './mapCollision.js';
import { LocalSandbox } from './LocalSandbox.js';
import { OnlinePredictor } from './OnlinePredictor.js';
import { WorldEnvironment } from './World.js';
import type { TouchInputState } from '../ui/TouchControls.js';
import type { DamageArcData } from '../ui/UIManager.js';

interface ActiveDamageHit {
  origin: [number, number, number];
  createdAt: number;
  damage: number;
  headshot: boolean;
}

const DAMAGE_ARC_DURATION_MS = 1150;
const DAMAGE_ARC_MAX_ITEMS = 6;

export interface GameHudCallbacks {
  onHudUpdate: (data: {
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
    touchMode: boolean;
    crouching?: boolean;
    damageArcs?: DamageArcData[];
  }) => void;
  onHitMarker: (headshot: boolean) => void;
  onTakeDamage: () => void;
  onKillFeed: (event: KillFeedEvent) => void;
  onRoundBanner: (payload: IntermissionPayload) => void;
  onPracticeCountdown: (seconds: number) => void;
  onPauseToggle: () => void;
  onInputModeChange?: (isTouch: boolean) => void;
}

export class GameEngine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private camCtrl: FPSCameraController;
  private worldEnv: WorldEnvironment;
  private map: MapBuilder;
  private viewmodel: FPSWeaponViewmodel;
  public readonly audio = new AudioManager();

  private entities = new Map<string, PlayerEntity>();
  private sandbox = new LocalSandbox();
  private predictor = new OnlinePredictor();
  private predictorReady = false;
  private predictorToken = 0;
  private mode: 'menu' | 'practice' | 'online' = 'menu';

  private keys = new Set<string>();
  private crouchToggled = false;
  private mouseFire = false;
  private mouseAds = false;
  private touchMode = detectTouchDevice();
  private touchInput: TouchInputState = {
    moveX: 0,
    moveZ: 0,
    sprint: false,
    jump: false,
    crouch: false,
    ads: false,
    fire: false
  };
  private weapon: WeaponId = 'rifle';
  private localPlayerId = 'local';
  private localLobbyId = 'lobby-1';
  private localAlive = true;
  private localRespawnSec = 0;
  private localHp = 150;
  private localAmmo = WEAPONS.rifle.magSize;
  private localReserveAmmo = WEAPONS.rifle.reserveAmmo;
  private localReloading = false;
  private reloadQueued = false;
  private localEye = new THREE.Vector3(-34, 1.62, 0);
  private serverEye = new THREE.Vector3(-34, 1.62, 0);
  private spectateIdx = 0;

  private readonly muzzle = new THREE.Vector3();
  private nextShotAt = 0;
  private bufferedUntil = 0;
  private lastShotAt = -Infinity;
  private shotBurstCount = 0;
  private inputSeq = 0;
  private lastInputSentAt = 0;
  private lastAimCheckAt = 0;
  private cachedAimingAtEnemy = false;
  private lastSnapshot: WorldSnapshot | null = null;
  private lastFrameTime = performance.now();
  private elapsedMenu = 0;
  private netClient: NetworkClient | null = null;
  private cleanupListeners: Array<() => void> = [];

  private readonly lowEndMobile = isConstrainedMobileDevice();
  private readonly mobileResolution = new MobileResolution(this.lowEndMobile);
  private renderPixelRatio = this.touchMode
    ? this.mobileResolution.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio)
    : Math.min(window.devicePixelRatio, 1.25);
  private frameMsAvg = 16.7;
  private lastQualityCheckAt = 0;
  private lastHudUpdateAt = 0;
  private damageHits: ActiveDamageHit[] = [];
  private lastConfirmedDamageAt = 0;
  private crosshairSpread = 9;
  private crosshairBloom = 0;
  private readonly tmpAimDir = new THREE.Vector3();

  constructor(
    private canvas: HTMLCanvasElement,
    private hud: GameHudCallbacks
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !this.touchMode,
      alpha: false,
      stencil: false,
      powerPreference: 'high-performance'
    });
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // Shadow maps are by far the biggest mobile GPU cost here; phone profile
    // uses clean direct lighting instead of a second geometry pass.
    this.renderer.shadowMap.enabled = !this.touchMode;
    if (!this.touchMode) this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.viewmodel = new FPSWeaponViewmodel(this.renderer);
    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.022, 350);
    this.camera.add(this.viewmodel.root);
    this.scene.add(this.camera);

    this.camCtrl = new FPSCameraController(this.camera);
    this.setupOutdoorLighting();
    this.worldEnv = new WorldEnvironment(this.scene);
    const anisotropy = this.lowEndMobile ? 1 : this.touchMode ? 2 : 4;
    this.map = new MapBuilder(
      this.scene,
      Math.min(anisotropy, this.renderer.capabilities.getMaxAnisotropy())
    );

    void this.viewmodel.prepare().catch((err) => console.warn('Rifle preload failed', err));

    this.bindEvents();
    this.loop();
  }

  private setupOutdoorLighting(): void {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffbeb, this.touchMode ? 1.75 : 1.6);
    sun.position.set(28, 42, -24);
    sun.castShadow = !this.touchMode;
    if (!this.touchMode) {
      const shadowSize = 1024;
      sun.shadow.mapSize.width = shadowSize;
      sun.shadow.mapSize.height = shadowSize;
      sun.shadow.camera.near = 5;
      sun.shadow.camera.far = 120;
      const d = 44;
      sun.shadow.camera.left = -d;
      sun.shadow.camera.right = d;
      sun.shadow.camera.top = d;
      sun.shadow.camera.bottom = -d;
      sun.shadow.bias = -0.0005;
    }
    this.scene.add(sun);
  }

  private bindEvents(): void {
    const onResize = () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      if (this.touchMode) {
        this.renderPixelRatio = this.mobileResolution.resize(
          window.innerWidth,
          window.innerHeight,
          window.devicePixelRatio,
          this.renderPixelRatio
        );
        this.renderer.setPixelRatio(this.renderPixelRatio);
      }
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && this.mode !== 'menu') {
        if (document.pointerLockElement === this.canvas) document.exitPointerLock();
        this.hud.onPauseToggle();
      }
      if (e.repeat) return;
      if (e.code === 'Digit1') this.switchWeapon('rifle');
      if (e.code === 'Digit2') this.switchWeapon('sidearm');
      if (e.code === 'KeyQ') {
        if (!this.localAlive) this.cycleSpectator(-1);
        else this.switchWeapon(this.weapon === 'rifle' ? 'sidearm' : 'rifle');
      }
      if (e.code === 'KeyE' && !this.localAlive) this.cycleSpectator(1);
      if (
        this.mode !== 'menu' &&
        (e.code === 'Space' || e.code === 'ControlLeft' || e.code === 'ControlRight')
      ) {
        e.preventDefault();
      }
      if (
        !e.repeat &&
        this.mode !== 'menu' &&
        !this.touchMode &&
        this.localAlive &&
        (e.code === 'ControlLeft' || e.code === 'ControlRight')
      ) {
        this.crouchToggled = !this.crouchToggled;
      }
      this.keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
    const onMouseDown = (e: MouseEvent) => {
      if (this.mode === 'menu' || this.touchMode) return;
      if (e.button === 0) {
        this.mouseFire = true;
        if (document.pointerLockElement === this.canvas) this.bufferedUntil = performance.now() + 85;
      }
      if (e.button === 2) this.mouseAds = true;
    };
    const onMouseUp = (e: MouseEvent) => {
      if (this.touchMode) return;
      if (e.button === 0) {
        this.mouseFire = false;
        this.shotBurstCount = 0;
      }
      if (e.button === 2) this.mouseAds = false;
    };
    const onContextMenu = (e: MouseEvent) => {
      if (this.mode !== 'menu') e.preventDefault();
    };
    const onFirstTouch = () => {
      this.audio.unlock();
      if (!this.touchMode) {
        this.setTouchMode(true);
      }
    };
    const onPointerDown = () => this.audio.unlock();
    // Releasing Ctrl/click outside the window (or alt-tabbing mid-crouch) must
    // not leave the player stuck crouched or firing.
    const clearHeldInputs = () => {
      this.bufferedUntil = 0;
      this.keys.clear();
      this.mouseFire = false;
      this.mouseAds = false;
      this.shotBurstCount = 0;
    };
    const onVisibilityChange = () => {
      if (document.hidden) clearHeldInputs();
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    document.addEventListener('fullscreenchange', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', clearHeldInputs);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('touchstart', onFirstTouch, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    this.canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    this.canvas.addEventListener('contextmenu', onContextMenu);
    const detachCam = this.camCtrl.attachPointerLock(
      this.canvas,
      () => this.mode !== 'menu' && this.localAlive,
      () => this.touchMode
    );
    const unsubInputMode = subscribeInputModeChange((isTouch) => this.setTouchMode(isTouch));

    this.cleanupListeners.push(
      () => window.removeEventListener('resize', onResize),
      () => window.removeEventListener('orientationchange', onResize),
      () => document.removeEventListener('fullscreenchange', onResize),
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('blur', clearHeldInputs),
      () => document.removeEventListener('visibilitychange', onVisibilityChange),
      () => window.removeEventListener('touchstart', onFirstTouch),
      () => window.removeEventListener('pointerdown', onPointerDown),
      () => this.canvas.removeEventListener('mousedown', onMouseDown),
      () => window.removeEventListener('mouseup', onMouseUp),
      () => this.canvas.removeEventListener('contextmenu', onContextMenu),
      detachCam,
      unsubInputMode
    );
  }

  private setTouchMode(isTouch: boolean): void {
    if (this.touchMode === isTouch) return;
    this.touchMode = isTouch;
    this.renderPixelRatio = isTouch
      ? this.mobileResolution.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio)
      : Math.min(window.devicePixelRatio, 1.25);
    this.renderer.setPixelRatio(this.renderPixelRatio);
    if (isTouch && document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
    this.hud.onInputModeChange?.(isTouch);
  }

  public isTouchMode(): boolean {
    return this.touchMode;
  }

  public setTouchInputState(state: TouchInputState): void {
    this.touchInput = state;
  }

  public toggleFullscreen(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    this.enterImmersiveMode();
  }

  /** Best-effort immersive fullscreen + landscape lock (Android Chrome).
   *  Silently no-ops where unsupported (e.g. iPhone Safari). */
  public enterImmersiveMode(): void {
    if (!this.touchMode) return;
    const root = document.documentElement as HTMLElement & {
      requestFullscreen?: (options?: unknown) => Promise<void>;
    };
    const lockLandscape = () => {
      try {
        const orientation = screen.orientation as ScreenOrientation & {
          lock?: (value: string) => Promise<void>;
        };
        void orientation.lock?.('landscape')?.catch(() => {});
      } catch {
        // Orientation lock unsupported — landscape CSS still applies.
      }
    };
    if (!document.fullscreenElement && root.requestFullscreen) {
      try {
        Promise.resolve(root.requestFullscreen({ navigationUI: 'hide' }))
          .then(lockLandscape)
          .catch(() => {
            try {
              Promise.resolve(root.requestFullscreen?.())
                .then(lockLandscape)
                .catch(() => {});
            } catch {
              // ignore
            }
          });
      } catch {
        // ignore unsupported browsers
      }
    } else {
      lockLandscape();
    }
  }

  public applyTouchLook(dx: number, dy: number): void {
    if (this.mode === 'menu' || !this.localAlive) return;
    // Normalize a swipe by the short edge so rotation feels similar on tablets.
    const edge = Math.min(window.innerHeight, window.innerWidth);
    const sensitivity = 2.1 / THREE.MathUtils.clamp(edge, 320, 560);
    this.camCtrl.applyLookDelta(dx, dy * 0.86, sensitivity * (this.isAdsActive() ? 0.58 : 1));
  }

  public triggerTouchFireStart(): void {
    if (this.mode === 'menu') return;
    this.audio.unlock();
    this.bufferedUntil = performance.now() + 85;
  }

  public triggerTouchFireEnd(): void {
    this.shotBurstCount = 0;
  }

  public queueReload(): void {
    this.reloadQueued = true;
  }

  public swapWeapon(): void {
    this.switchWeapon(this.weapon === 'rifle' ? 'sidearm' : 'rifle');
  }

  private isAdsActive(): boolean {
    return this.mouseAds || (this.touchMode && this.touchInput.ads);
  }

  private switchWeapon(w: WeaponId): void {
    if (this.mode === 'menu' || !this.localAlive || this.weapon === w) return;
    this.bufferedUntil = this.shotBurstCount = 0;
    this.audio.stopReload();
    this.localReloading = false;
    this.weapon = w;
    this.viewmodel.setWeapon(w);
  }

  public attachNetwork(net: NetworkClient): void {
    this.netClient = net;
  }

  public setSensitivity(sens: number): void {
    this.camCtrl.sensitivity = sens;
  }

  public async prepareArena(): Promise<void> {
    this.audio.unlock();
    await Promise.all([this.map.ensureReady(), this.viewmodel.prepare()]);
  }

  private practiceName = 'You';

  public async startPractice(name: string): Promise<void> {
    this.enterImmersiveMode();
    this.practiceName = name;
    const [players] = await Promise.all([this.sandbox.init(name), this.prepareArena()]);
    this.spawnPractice(players);
  }

  private spawnPractice(players: LobbyPlayerInfo[]): void {
    this.clearEntities();
    this.localPlayerId = 'local';
    this.localAlive = true;
    this.localHp = 150;
    this.localAmmo = WEAPONS.rifle.magSize;
    this.localReserveAmmo = WEAPONS.rifle.reserveAmmo;
    this.localReloading = false;
    this.reloadQueued = false;
    this.weapon = 'rifle';
    this.crouchToggled = false;
    this.nextShotAt = this.bufferedUntil = this.shotBurstCount = 0;
    this.viewmodel.setWeapon('rifle');
    this.camCtrl.resetEyeSmoothing();
    this.lastSnapshot = null;
    this.predictorToken += 1;
    this.predictorReady = false;
    this.predictor.reset();
    for (const p of players) {
      if (p.id === this.localPlayerId) continue;
      const ent = new PlayerEntity(p.id, p.name, p.team);
      // Practice produces a snapshot every render frame, so no buffer is needed.
      ent.interpolationDelayMs = 0;
      this.scene.add(ent.model.root);
      this.entities.set(p.id, ent);
    }
    this.camCtrl.yaw = -Math.PI / 2;
    this.camCtrl.pitch = 0;
    this.mode = 'practice';
  }

  public startOnlineRound(localId: string, lobbyId: string, lobbyPlayers: LobbyPlayerInfo[]): void {
    this.clearEntities();
    this.localPlayerId = localId;
    this.localLobbyId = lobbyId;
    this.localAlive = true;
    this.localRespawnSec = 0;
    this.localHp = 150;
    this.localAmmo = WEAPONS.rifle.magSize;
    this.localReserveAmmo = WEAPONS.rifle.reserveAmmo;
    this.localReloading = false;
    this.reloadQueued = false;
    this.weapon = 'rifle';
    this.crouchToggled = false;
    this.nextShotAt = this.bufferedUntil = this.shotBurstCount = 0;
    this.viewmodel.setWeapon('rifle');
    this.camCtrl.resetEyeSmoothing();
    this.lastSnapshot = null;

    const me = lobbyPlayers.find((p) => p.id === localId);
    if (me) {
      this.localEye.set(me.team === 'bravo' ? 0 : 0, 5.0, me.team === 'bravo' ? -16 : 16);
      this.serverEye.copy(this.localEye);
    }
    this.camCtrl.yaw = me?.team === 'bravo' ? Math.PI : 0;
    this.camCtrl.pitch = 0;

    // Only spawn 3D entities for players in the SAME technical lobby
    for (const p of lobbyPlayers) {
      if (p.id === localId || p.lobbyId !== lobbyId) continue;
      const ent = new PlayerEntity(p.id, p.name, p.team);
      this.scene.add(ent.model.root);
      this.entities.set(p.id, ent);
    }
    this.predictor.reset();
    this.mode = 'online';
    this.enterImmersiveMode();

    this.predictorReady = false;
    const token = ++this.predictorToken;
    void this.preparePredictor(token);
  }

  private async preparePredictor(token: number): Promise<void> {
    try {
      await this.predictor.init();
      if (token !== this.predictorToken || this.mode !== 'online') return;

      const localSnapshot = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);
      const crouch = localSnapshot?.crouch ?? false;
      const eye = localSnapshot
        ? {
            x: localSnapshot.x,
            y: getPlayerEyeY(localSnapshot.y, crouch),
            z: localSnapshot.z
          }
        : this.serverEye;

      if (this.lastSnapshot) this.predictor.syncPlayers(this.lastSnapshot.players, this.localPlayerId);
      this.predictor.snapToEye(eye.x, eye.y, eye.z, crouch);
      this.localEye.copy(eye);
      this.predictorReady = true;
    } catch (err) {
      console.warn('Movement prediction unavailable; falling back to server-driven camera.', err);
      this.predictorReady = false;
    }
  }

  public returnToMenu(): void {
    this.mode = 'menu';
    this.crouchToggled = false;
    this.viewmodel.root.visible = false;
    this.clearEntities();
    this.lastSnapshot = null;
    this.predictorToken += 1;
    this.predictorReady = false;
    this.predictor.reset();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  public applySnapshot(snap: WorldSnapshot): void {
    const first = !this.lastSnapshot;
    this.lastSnapshot = snap;
    if (this.predictorReady) this.predictor.syncPlayers(snap.players, this.localPlayerId);
    const receivedAt = performance.now();
    for (const ps of snap.players) {
      if (ps.id === this.localPlayerId) {
        if (ps.hp < this.localHp) {
          // Only trigger fallback thump if handleShotConfirmed didn't already fire directional feedback.
          if (performance.now() - this.lastConfirmedDamageAt > 180) {
            this.audio.playTakeDamage(false);
          }
          this.hud.onTakeDamage();
        }
        const wasAlive = this.localAlive;
        if (!wasAlive && ps.alive) {
          this.damageHits = [];
          this.crouchToggled = false;
        }
        this.localHp = ps.hp;
        this.localAmmo = ps.ammo;
        this.localReserveAmmo = ps.reserveAmmo;
        const reloading = ps.alive && ps.reloading && ps.weapon === this.weapon;
        if (reloading !== this.localReloading) {
          if (reloading) this.audio.playReload(WEAPONS[ps.weapon].reloadMs);
          else this.audio.stopReload();
          this.localReloading = reloading;
        }
        this.localAlive = ps.alive;
        this.localRespawnSec = ps.respawnRemainingSec;
        const eyeY = getPlayerEyeY(ps.y, ps.crouch);
        this.serverEye.set(ps.x, eyeY, ps.z);
        if (first || (!wasAlive && ps.alive)) {
          this.camCtrl.resetEyeSmoothing();
          this.localEye.copy(this.serverEye);
          if (this.predictorReady) {
            this.predictor.snapToEye(ps.x, eyeY, ps.z, ps.crouch);
          }
        } else if (this.predictorReady && ps.alive) {
          this.predictor.reconcile(ps);
        }
        continue;
      }
      const ent = this.entities.get(ps.id);
      if (ent) ent.applySnapshot(ps, receivedAt);
    }
  }

  private getListenerState() {
    return {
      x: this.localEye.x,
      y: this.localEye.y,
      z: this.localEye.z,
      yaw: this.camCtrl.yaw
    };
  }

  private getRelativeAngleRad(origin: [number, number, number]): number {
    const dx = origin[0] - this.localEye.x;
    const dz = origin[2] - this.localEye.z;
    // Camera forward = (-sin(yaw), -cos(yaw)), right = (cos(yaw), -sin(yaw))
    const sinY = Math.sin(this.camCtrl.yaw);
    const cosY = Math.cos(this.camCtrl.yaw);
    const forwardDot = -dx * sinY - dz * cosY;
    const rightDot = dx * cosY - dz * sinY;
    return Math.atan2(rightDot, forwardDot);
  }

  private recordDamageHit(origin: [number, number, number], damage: number, headshot: boolean): void {
    const now = performance.now();
    const angle = this.getRelativeAngleRad(origin);
    // Merge rapid hits coming from the same direction into one pulsing, thicker arc.
    for (let i = this.damageHits.length - 1; i >= 0; i--) {
      const existing = this.damageHits[i];
      if (now - existing.createdAt > DAMAGE_ARC_DURATION_MS) continue;
      let diff = Math.abs(angle - this.getRelativeAngleRad(existing.origin));
      if (diff > Math.PI) diff = 2 * Math.PI - diff;
      if (diff < 0.32) {
        existing.origin = origin;
        existing.createdAt = now;
        existing.damage = Math.min(90, existing.damage * 0.55 + damage);
        existing.headshot = existing.headshot || headshot;
        return;
      }
    }
    this.damageHits.push({ origin, createdAt: now, damage, headshot });
    if (this.damageHits.length > DAMAGE_ARC_MAX_ITEMS) {
      this.damageHits.shift();
    }
  }

  private computeDamageArcs(now: number): DamageArcData[] {
    if (this.damageHits.length === 0) return [];
    const out: DamageArcData[] = [];
    for (let i = this.damageHits.length - 1; i >= 0; i--) {
      const hit = this.damageHits[i];
      const age = now - hit.createdAt;
      if (age >= DAMAGE_ARC_DURATION_MS) {
        this.damageHits.splice(i, 1);
        continue;
      }
      const t = age / DAMAGE_ARC_DURATION_MS;
      // Hold strong for the first 30% so direction reads instantly, then ease out cleanly.
      const alpha = t < 0.3 ? 1 : Math.pow(1 - (t - 0.3) / 0.7, 1.5);
      const intensity = Math.max(0.15, Math.min(1, hit.damage / 45 + (hit.headshot ? 0.35 : 0)));
      const angleDeg = (this.getRelativeAngleRad(hit.origin) * 180) / Math.PI;
      out.push({ angleDeg, alpha, intensity, headshot: hit.headshot });
    }
    return out;
  }

  public handleShotConfirmed(shot: ShotConfirmedEvent): void {
    const listener = this.getListenerState();
    if (shot.shooterId !== this.localPlayerId) {
      this.audio.playShot(shot.weapon === 'rifle', shot.origin, listener);
    }
    const remote = this.entities.get(shot.shooterId);
    remote?.triggerFire();
    const from = this.muzzle;
    if (shot.shooterId === this.localPlayerId && this.localAlive) this.viewmodel.getMuzzle(from);
    else if (remote?.model.root.visible && remote.weapon === shot.weapon)
      remote.model.grip.muzzle.getWorldPosition(from);
    else from.fromArray(shot.origin);
    this.map.spawnTracer(
      [from.x, from.y, from.z],
      shot.hitPoint,
      shot.hitPlayerId ? 0xf87171 : 0xfef08a
    );
    this.worldEnv.spawnImpact(
      shot.hitPoint[0],
      shot.hitPoint[1],
      shot.hitPoint[2],
      shot.hitPlayerId ? 0xef4444 : 0xd1d5db,
      shot.hitPlayerId ? 8 : 5
    );

    if (shot.hitPlayerId) {
      const targetEnt = this.entities.get(shot.hitPlayerId);
      targetEnt?.triggerHitFlash();
    }

    if (shot.shooterId === this.localPlayerId && shot.hitPlayerId) {
      const isHead = shot.hitZone === 'head';
      this.audio.playHitMarker(isHead);
      this.hud.onHitMarker(isHead);
    } else if (shot.hitPlayerId === this.localPlayerId && shot.shooterId !== this.localPlayerId) {
      const isHead = shot.hitZone === 'head';
      const dmg = shot.damage ?? 22;
      this.lastConfirmedDamageAt = performance.now();
      this.recordDamageHit(shot.origin, dmg, isHead);
      this.audio.playTakeDamage(isHead, shot.origin, listener);
      this.hud.onTakeDamage();

      // Subtle directional screen-punch away from attacker.
      const rel = this.getRelativeAngleRad(shot.origin);
      const sev = Math.min(1.4, dmg / 26 + (isHead ? 0.4 : 0));
      const sinR = Math.sin(rel);
      const cosR = Math.cos(rel);
      this.camCtrl.addDamagePunch(
        (isHead ? 0.022 : 0.011) * sev - cosR * 0.008 * sev,
        -sinR * 0.016 * sev,
        -sinR * 0.024 * sev
      );
    }

    if (this.mode === 'practice' && shot.eliminated && shot.victimName && shot.killerName) {
      this.hud.onKillFeed({
        id: `${Date.now()}-${Math.random()}`,
        killerId: shot.shooterId,
        killerName: shot.killerName,
        killerTeam: shot.shooterTeam,
        victimId: shot.victimId ?? '',
        victimName: shot.victimName,
        victimTeam: shot.shooterTeam === 'alpha' ? 'bravo' : 'alpha',
        headshot: shot.hitZone === 'head',
        timestamp: Date.now()
      });
    }
  }

  private isCrouching(): boolean {
    return this.touchMode ? this.touchInput.crouch : this.crouchToggled;
  }

  private updateTrigger(now: number, speed: number, equipped?: WeaponId): void {
    const cfg = WEAPONS[this.weapon];
    const held = this.mouseFire || (this.touchMode && this.touchInput.fire);
    if (!(held && cfg.automatic) && now > this.bufferedUntil) return;
    if (!this.localAlive) return;
    if (!this.touchMode && document.pointerLockElement !== this.canvas) return;
    if (this.localReloading || equipped !== this.weapon) return;
    if (this.localAmmo <= 0) {
      // Empty magazine: start a reload instead of firing ghost bullets.
      if (this.localReserveAmmo > 0) this.reloadQueued = true;
      return;
    }
    // Preserve cadence across render rates without firing a backlog after stalls.
    if (now < this.nextShotAt || now - this.lastShotAt < cfg.fireIntervalMs * 0.91) return;
    const interval = cfg.fireIntervalMs;
    const late =
      cfg.automatic && this.shotBurstCount && now - this.lastShotAt < interval * 1.5
        ? Math.min(interval * 0.18, now - this.nextShotAt)
        : 0;
    this.nextShotAt = now + interval - late;
    this.bufferedUntil = 0;
    this.lastShotAt = now;
    this.shotBurstCount += 1;

    const ads = this.isAdsActive();
    const sprinting = speed > 6.4 && !ads && !this.isCrouching();
    // Toggle crouch keeps the weapon tighter while moving, even when firing.
    const crouching = this.isCrouching();
    const stanceSpread = crouching && !sprinting ? 0.72 : 1;
    const spread = (sprinting ? cfg.sprintSpread : ads ? cfg.adsSpread : cfg.hipSpread) * stanceSpread;

    // Uniform disc in camera space keeps the cone symmetric at every view angle.
    const radius = Math.sqrt(Math.random()) * spread * 0.5;
    const angle = Math.random() * 2 * Math.PI;
    const dir = this.tmpAimDir
      .set(Math.cos(angle) * radius, Math.sin(angle) * radius, -1)
      .normalize()
      .applyQuaternion(this.camera.quaternion);

    const mult = ads ? cfg.adsRecoilMult : 1.0;
    const yawDir = Math.sin(this.shotBurstCount * 0.7) * cfg.recoilYawMax * mult;
    this.camCtrl.addRecoil(cfg.recoilPitch * mult, yawDir);
    this.crosshairBloom = Math.min(
      18,
      this.crosshairBloom + (this.weapon === 'rifle' ? 4.2 : 5.5) * (ads ? 0.45 : 1)
    );
    this.viewmodel.triggerFire();
    this.audio.playShot(this.weapon === 'rifle');

    if (this.mode === 'practice') {
      const ev = this.sandbox.shoot(
        'local',
        this.weapon,
        this.camera.position.x,
        this.camera.position.y,
        this.camera.position.z,
        dir.x,
        dir.y,
        dir.z
      );
      if (ev) this.handleShotConfirmed(ev);
    } else if (this.mode === 'online' && this.netClient) {
      this.netClient.sendShoot({
        seq: this.inputSeq,
        weapon: this.weapon,
        originX: this.camera.position.x,
        originY: this.camera.position.y,
        originZ: this.camera.position.z,
        dirX: dir.x,
        dirY: dir.y,
        dirZ: dir.z
      });
    }
  }

  private readInput(): PlayerInputPacket {
    let moveX = 0;
    let moveZ = 0;
    if (this.keys.has('KeyA')) moveX -= 1;
    if (this.keys.has('KeyD')) moveX += 1;
    if (this.keys.has('KeyW')) moveZ -= 1;
    if (this.keys.has('KeyS')) moveZ += 1;
    if (this.touchMode) {
      moveX = THREE.MathUtils.clamp(moveX + this.touchInput.moveX, -1, 1);
      moveZ = THREE.MathUtils.clamp(moveZ + this.touchInput.moveZ, -1, 1);
    }

    const ads = this.isAdsActive();

    return {
      seq: ++this.inputSeq,
      moveX,
      moveZ,
      yaw: this.camCtrl.yaw,
      pitch: this.camCtrl.pitch,
      jump: this.keys.has('Space') || (this.touchMode && this.touchInput.jump),
      sprint:
        (this.keys.has('ShiftLeft') ||
          this.keys.has('ShiftRight') ||
          (this.touchMode && this.touchInput.sprint)) &&
        !ads,
      crouch: this.isCrouching(),
      ads,
      weapon: this.weapon,
      reload: this.reloadQueued || this.keys.has('KeyR')
    };
  }

  public cycleSpectator(dir: number): void {
    const alive = Array.from(this.entities.values()).filter((e) => e.alive);
    if (alive.length === 0) return;
    this.spectateIdx = (this.spectateIdx + dir + alive.length) % alive.length;
  }

  private checkAimAtEnemy(): boolean {
    const dir = this.tmpAimDir.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const origin = this.camera.position;
    const team = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId)?.team;
    const collision = this.mode === 'practice' ? this.sandbox : this.predictor;
    if (!team || (this.mode === 'online' && !this.predictorReady)) return false;
    for (const ent of this.entities.values()) {
      if (!ent.alive || !ent.model.root.visible || ent.team === team) continue;
      const p = ent.model.root.position;
      const hit = playerHit(origin, dir, p.x, p.y, p.z, ent.crouch, WEAPONS[this.weapon].range);
      if (hit && collision.canSee(origin, dir, hit.distance)) return true;
    }
    return false;
  }

  private clearEntities(): void {
    this.audio.stopReload();
    for (const ent of this.entities.values()) {
      this.scene.remove(ent.model.root);
      ent.model.dispose();
    }
    this.entities.clear();
    this.damageHits = [];
  }

  private updateAdaptiveQuality(frameMs: number, now: number): void {
    // Ignore background-tab throttling and giant stalls (tab switch etc.).
    if (document.hidden || frameMs > 160) return;
    let next = this.renderPixelRatio;
    if (this.touchMode) {
      const fighting = now - this.lastShotAt < 550 || now - this.lastConfirmedDamageAt < 650;
      next = this.mobileResolution.sample(frameMs, next, fighting);
    } else {
      this.frameMsAvg += (Math.min(frameMs, 100) - this.frameMsAvg) * 0.05;
      if (now - this.lastQualityCheckAt < 2000) return;
      this.lastQualityCheckAt = now;
      if (this.frameMsAvg > 19.5) next = Math.max(0.75, next - 0.15);
      else if (this.frameMsAvg < 17.2) next = Math.min(window.devicePixelRatio, 1.25, next + 0.1);
    }
    if (Math.abs(next - this.renderPixelRatio) < 0.005) return;

    this.renderPixelRatio = next;
    this.renderer.setPixelRatio(next);
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    const now = performance.now();
    const frameMs = now - this.lastFrameTime;
    const dt = Math.min(0.05, Math.max(0.001, frameMs / 1000));
    this.lastFrameTime = now;
    this.updateAdaptiveQuality(frameMs, now);
    this.elapsedMenu += dt;

    if (this.mode === 'practice') {
      const input = this.readInput();
      this.reloadQueued = false;
      this.touchInput.jump = false;
      const snap = this.sandbox.step(
        input,
        dt,
        (ev) => this.handleShotConfirmed(ev),
        (roundEnd) => {
          this.audio.playRoundEnd();
          this.hud.onRoundBanner(roundEnd);
          const token = this.predictorToken;
          let remaining = roundEnd.intermissionSeconds;
          const timer = window.setInterval(() => {
            if (this.mode !== 'practice' || this.predictorToken !== token) {
              window.clearInterval(timer);
              return;
            }
            if (--remaining === 0) {
              window.clearInterval(timer);
              this.spawnPractice(this.sandbox.startRound(this.practiceName));
            }
            this.hud.onPracticeCountdown(remaining);
          }, 1000);
        }
      );
      this.applySnapshot(snap);
      const eye = this.sandbox.getLocalEye();
      this.localEye.set(eye.x, eye.y, eye.z);
    } else if (this.mode === 'online' && this.netClient && this.localAlive) {
      const input = this.readInput();
      if (this.predictorReady) {
        const predicted = this.predictor.step(input, dt, now);
        if (predicted) this.localEye.set(predicted.x, predicted.y, predicted.z);
      }
      if (now - this.lastInputSentAt >= 16) {
        this.lastInputSentAt = now;
        this.netClient.sendInput(input);
        this.touchInput.jump = false;
        this.reloadQueued = false;
      }
    }

    this.worldEnv.beginShadows();
    for (const ent of this.entities.values()) {
      const distant = ent.model.root.position.distanceToSquared(this.localEye) > 18 * 18;
      ent.update(dt, this.touchMode && distant);
      if (this.touchMode && ent.grounded && ent.alive && ent.model.root.visible) {
        this.worldEnv.addShadow(ent.model.root.position, ent.crouch);
      }
    }
    this.map.update(dt);
    this.worldEnv.update(dt);

    if (this.mode === 'menu') {
      this.viewmodel.root.visible = false;
      this.camCtrl.updateMenuOrbit(this.elapsedMenu);
    } else {
      this.viewmodel.root.visible = this.localAlive;
      const ads = this.isAdsActive();
      let spectatingName: string | null = null;
      let moveSpeed = 0;
      if (this.localAlive) {
        if (this.mode === 'online' && !this.predictorReady) {
          this.localEye.lerp(this.serverEye, 1 - Math.exp(-24 * dt));
        }
        const localSnap = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);
        moveSpeed = localSnap ? Math.hypot(localSnap.vx, localSnap.vz) : 0;
        this.camCtrl.updateFPS(
          this.localEye.x,
          this.localEye.y,
          this.localEye.z,
          ads && !this.localReloading,
          dt
        );
        this.updateTrigger(now, moveSpeed, localSnap?.weapon);
        this.viewmodel.update(
          dt,
          moveSpeed,
          ads,
          this.localReloading,
          this.camCtrl.yaw,
          this.camCtrl.pitch,
          localSnap?.vy ?? 0
        );
      } else {
        const alive = Array.from(this.entities.values()).filter((e) => e.alive);
        if (alive.length > 0) {
          const target = alive[this.spectateIdx % alive.length];
          spectatingName = target.name;
          this.camCtrl.updateSpectate(target.model.root.position, dt);
        }
      }

      const snap = this.lastSnapshot;
      const cfg = WEAPONS[this.weapon];
      const sprinting = moveSpeed > 6.4 && !ads && !this.isCrouching();
      const crouching = this.isCrouching();
      if (this.localAlive && now - this.lastAimCheckAt >= 30) {
        this.lastAimCheckAt = now;
        this.cachedAimingAtEnemy = this.checkAimAtEnemy();
      } else if (!this.localAlive) {
        this.cachedAimingAtEnemy = false;
      }
      const aimingAtEnemy = this.cachedAimingAtEnemy;
      // Smooth dynamic crosshair spread responding to stance, movement, ADS, and firing bloom.
      this.crosshairBloom *= Math.exp(-13 * dt);
      const baseSpread = ads ? 3.5 : sprinting ? 17 : crouching ? 6 : 8.5;
      const moveBonus = ads ? 0 : Math.min(7, moveSpeed * 0.65);
      const targetSpread = baseSpread + moveBonus + this.crosshairBloom;
      this.crosshairSpread += (targetSpread - this.crosshairSpread) * (1 - Math.exp(-18 * dt));

      // DOM/HUD work is throttled on phones; WebGL keeps rendering every frame.
      if (now - this.lastHudUpdateAt >= (this.touchMode ? 30 : 15)) {
        this.lastHudUpdateAt = now;
        this.hud.onHudUpdate({
          hp: this.localHp,
          weapon: this.weapon,
          ammo: this.localAmmo,
          reserveAmmo: this.localReserveAmmo,
          magSize: cfg.magSize,
          reloading: this.localReloading,
          ads,
          aimingAtEnemy,
          spread: this.crosshairSpread,
          roundNumber: snap?.roundNumber ?? 1,
          totalRounds: snap?.totalRounds ?? 3,
          timeRemaining: snap?.roundTimeRemainingSec ?? 300,
          scores: snap?.scores ?? { alpha: 0, bravo: 0 },
          roundKills: snap?.roundKills ?? { alpha: 0, bravo: 0 },
          lobbyId: this.localLobbyId,
          alive: this.localAlive,
          respawnRemainingSec: this.localRespawnSec,
          spectatingName,
          touchMode: this.touchMode,
          crouching: this.localAlive && crouching,
          damageArcs: this.localAlive ? this.computeDamageArcs(now) : []
        });
      }
    }

    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    this.cleanupListeners.forEach((fn) => fn());
    this.clearEntities();
    this.renderer.dispose();
  }
}

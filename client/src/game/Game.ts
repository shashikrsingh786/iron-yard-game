import * as THREE from 'three';
import {
  CROUCH_EYE_HEIGHT,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_STANDING_HALF_HEIGHT,
  STANDING_EYE_HEIGHT,
  WEAPONS,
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
import { detectTouchDevice, subscribeInputModeChange } from './device.js';
import { LocalSandbox } from './LocalSandbox.js';
import { OnlinePredictor } from './OnlinePredictor.js';
import { WorldEnvironment } from './World.js';
import type { TouchInputState } from '../ui/TouchControls.js';

export interface GameHudCallbacks {
  onHudUpdate: (data: {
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
    touchMode: boolean;
  }) => void;
  onHitMarker: (headshot: boolean) => void;
  onTakeDamage: () => void;
  onKillFeed: (event: KillFeedEvent) => void;
  onRoundBanner: (payload: IntermissionPayload) => void;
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
  private viewmodel = new FPSWeaponViewmodel();
  public readonly audio = new AudioManager();

  private entities = new Map<string, PlayerEntity>();
  private sandbox = new LocalSandbox();
  private predictor = new OnlinePredictor();
  private predictorReady = false;
  private predictorToken = 0;
  private mode: 'menu' | 'practice' | 'online' = 'menu';

  private keys = new Set<string>();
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
  private localAmmo = 30;
  private localReloading = false;
  private reloadQueued = false;
  private localEye = new THREE.Vector3(-34, 1.62, 0);
  private serverEye = new THREE.Vector3(-34, 1.62, 0);
  private spectateIdx = 0;

  private lastShotAt = 0;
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

  private renderPixelRatio = Math.min(
    window.devicePixelRatio,
    detectTouchDevice() ? 1.0 : 1.25
  );
  private frameMsAvg = 16.7;
  private lastQualityCheckAt = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private hud: GameHudCallbacks
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.08, 350);
    this.camera.add(this.viewmodel.root);
    this.scene.add(this.camera);

    this.camCtrl = new FPSCameraController(this.camera);
    this.setupOutdoorLighting();
    this.worldEnv = new WorldEnvironment(this.scene);
    this.map = new MapBuilder(this.scene);

    this.bindEvents();
    this.loop();
  }

  private setupOutdoorLighting(): void {
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x475569, 0.95);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfffbeb, 1.6);
    sun.position.set(28, 42, -24);
    sun.castShadow = true;
    const shadowSize = detectTouchDevice() ? 512 : 1024;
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
    this.scene.add(sun);
  }

  private bindEvents(): void {
    const onResize = () => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape' && this.mode !== 'menu') {
        if (document.pointerLockElement === this.canvas) document.exitPointerLock();
        this.hud.onPauseToggle();
      }
      if (e.code === 'Digit1') this.switchWeapon('rifle');
      if (e.code === 'Digit2') this.switchWeapon('sidearm');
      if (e.code === 'KeyQ') {
        if (!this.localAlive) this.cycleSpectator(-1);
        else this.switchWeapon(this.weapon === 'rifle' ? 'sidearm' : 'rifle');
      }
      if (e.code === 'KeyE' && !this.localAlive) this.cycleSpectator(1);
      this.keys.add(e.code);
    };
    const onKeyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
    const onMouseDown = (e: MouseEvent) => {
      if (this.mode === 'menu' || this.touchMode) return;
      if (e.button === 0) {
        this.mouseFire = true;
        if (!WEAPONS[this.weapon].automatic) this.tryShoot();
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

    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    document.addEventListener('fullscreenchange', onResize);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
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
      } catch {}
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
            } catch {}
          });
      } catch {}
    } else {
      lockLandscape();
    }
  }

  public applyTouchLook(dx: number, dy: number): void {
    if (this.mode === 'menu' || !this.localAlive) return;
    // Slightly higher base sensitivity for touch drag compared to raw mouse movement
    const adsScale = this.isAdsActive() ? 0.65 : 1.0;
    this.camCtrl.applyLookDelta(dx, dy, 0.0042 * adsScale);
  }

  public triggerTouchFireStart(): void {
    if (this.mode === 'menu') return;
    this.audio.unlock();
    if (!WEAPONS[this.weapon].automatic) {
      this.tryShoot();
    }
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
    if (this.weapon === w) return;
    this.weapon = w;
    this.viewmodel.setWeapon(w);
  }

  public attachNetwork(net: NetworkClient): void {
    this.netClient = net;
  }

  public setSensitivity(sens: number): void {
    this.camCtrl.sensitivity = sens;
  }

  public async startPractice(name: string): Promise<void> {
    this.enterImmersiveMode();
    this.clearEntities();
    this.localPlayerId = 'local';
    this.localAlive = true;
    this.localHp = 150;
    this.weapon = 'rifle';
    this.viewmodel.setWeapon('rifle');
    this.camCtrl.resetEyeSmoothing();
    this.lastSnapshot = null;
    this.predictorToken += 1;
    this.predictorReady = false;
    this.predictor.reset();
    const players = await this.sandbox.init(name);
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
    this.weapon = 'rifle';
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
            y:
              localSnapshot.y -
              (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS) +
              (crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT),
            z: localSnapshot.z
          }
        : this.serverEye;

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
    this.viewmodel.root.visible = false;
    this.clearEntities();
    this.lastSnapshot = null;
    this.predictorToken += 1;
    this.predictorReady = false;
    this.predictor.reset();
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  public applySnapshot(snap: WorldSnapshot): void {
    this.lastSnapshot = snap;
    const receivedAt = performance.now();
    for (const ps of snap.players) {
      if (ps.id === this.localPlayerId) {
        if (ps.hp < this.localHp) {
          this.audio.playTakeDamage();
          this.hud.onTakeDamage();
        }
        const wasAlive = this.localAlive;
        this.localHp = ps.hp;
        this.localAmmo = ps.ammo;
        this.localReloading = ps.reloading;
        this.localAlive = ps.alive;
        this.localRespawnSec = ps.respawnRemainingSec;
        const feetY = ps.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);
        const eyeY = feetY + (ps.crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT);
        this.serverEye.set(ps.x, eyeY, ps.z);
        if (this.predictorReady) {
          if (!wasAlive && ps.alive) {
            // Respawn teleports the player; snap immediately.
            this.predictor.snapToEye(this.serverEye.x, this.serverEye.y, this.serverEye.z, ps.crouch);
            this.localEye.copy(this.serverEye);
          } else {
            this.predictor.reconcile(this.serverEye, ps.crouch);
          }
        } else if (this.localEye.distanceToSquared(this.serverEye) > 9) {
          this.localEye.copy(this.serverEye);
        }
        continue;
      }
      const ent = this.entities.get(ps.id);
      if (ent) ent.applySnapshot(ps, receivedAt);
    }
  }

  public handleShotConfirmed(shot: ShotConfirmedEvent): void {
    if (shot.shooterId !== this.localPlayerId) {
      this.audio.playShot(shot.weapon === 'rifle');
    }
    this.map.spawnTracer(shot.origin, shot.hitPoint, shot.hitPlayerId ? 0xf87171 : 0xfef08a);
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

  private tryShoot(): void {
    if (!this.localAlive) return;
    if (!this.touchMode && document.pointerLockElement !== this.canvas) return;
    const now = performance.now();
    const cfg = WEAPONS[this.weapon];
    if (now - this.lastShotAt < cfg.fireIntervalMs) return;
    this.lastShotAt = now;
    this.shotBurstCount += 1;

    const ads = this.isAdsActive();
    const sprinting = (this.keys.has('ShiftLeft') || this.touchInput.sprint) && !ads;
    const spread = sprinting ? cfg.sprintSpread : ads ? cfg.adsSpread : cfg.hipSpread;

    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    dir.x += (Math.random() - 0.5) * spread;
    dir.y += (Math.random() - 0.5) * spread;
    dir.z += (Math.random() - 0.5) * spread;
    dir.normalize();

    const mult = ads ? cfg.adsRecoilMult : 1.0;
    const yawDir = Math.sin(this.shotBurstCount * 0.7) * cfg.recoilYawMax * mult;
    this.camCtrl.addRecoil(cfg.recoilPitch * mult, yawDir);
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
      crouch:
        this.keys.has('ControlLeft') ||
        this.keys.has('ControlRight') ||
        (this.touchMode && this.touchInput.crouch),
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

  private checkOnlineAimAtEnemy(): boolean {
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const ox = this.camera.position.x;
    const oy = this.camera.position.y;
    const oz = this.camera.position.z;
    const localEnt = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);
    const myTeam = localEnt?.team ?? 'alpha';

    for (const ent of this.entities.values()) {
      if (!ent.alive || ent.team === myTeam) continue;
      const p = ent.model.root.position;
      const dx = p.x - ox;
      const dy = p.y + 1.0 - oy;
      const dz = p.z - oz;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > 90 || dist < 0.5) continue;
      const proj = dx * dir.x + dy * dir.y + dz * dir.z;
      if (proj <= 0) continue;
      const perpSq = dist * dist - proj * proj;
      if (perpSq < 0.42 * 0.42) return true;
    }
    return false;
  }

  private clearEntities(): void {
    for (const ent of this.entities.values()) this.scene.remove(ent.model.root);
    this.entities.clear();
  }

  private updateAdaptiveQuality(frameMs: number, now: number): void {
    // Ignore background-tab throttling and one-off stalls; they are not a
    // signal about the real render cost.
    if (document.hidden || frameMs > 200) return;
    this.frameMsAvg += (Math.min(frameMs, 100) - this.frameMsAvg) * 0.05;
    if (now - this.lastQualityCheckAt < 2000) return;
    this.lastQualityCheckAt = now;

    const maxRatio = Math.min(
      window.devicePixelRatio,
      this.touchMode ? 1.15 : 1.25
    );
    let next = this.renderPixelRatio;
    if (this.frameMsAvg > 19.5 && next > 0.75) {
      next = Math.max(0.75, next - 0.15);
    } else if (this.frameMsAvg < 17.2 && next < maxRatio) {
      next = Math.min(maxRatio, next + 0.1);
    }
    if (Math.abs(next - this.renderPixelRatio) < 0.01) return;

    this.renderPixelRatio = next;
    this.renderer.setPixelRatio(next);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    const now = performance.now();
    const frameMs = now - this.lastFrameTime;
    const dt = Math.min(0.05, frameMs / 1000);
    this.lastFrameTime = now;
    this.updateAdaptiveQuality(frameMs, now);
    this.elapsedMenu += dt;

    const firingAuto = this.mouseFire || (this.touchMode && this.touchInput.fire);
    if (this.mode !== 'menu' && firingAuto && WEAPONS[this.weapon].automatic) {
      this.tryShoot();
    }

    if (this.mode === 'practice') {
      const input = this.readInput();
      this.reloadQueued = false;
      const snap = this.sandbox.step(
        input,
        dt,
        (ev) => this.handleShotConfirmed(ev),
        (roundEnd) => {
          this.audio.playRoundEnd();
          this.hud.onRoundBanner(roundEnd);
          setTimeout(() => {
            if (this.mode === 'practice') {
              const lobby = this.sandbox.startRound('You');
              this.startPractice('You').then(() => {
                // keep round counter from sandbox
                void lobby;
              });
            }
          }, 3000);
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
        this.reloadQueued = false;
      }
    }

    for (const ent of this.entities.values()) ent.update(dt);
    this.map.update(dt);
    this.worldEnv.update(dt);

    if (this.mode === 'menu') {
      this.viewmodel.root.visible = false;
      this.camCtrl.updateMenuOrbit(this.elapsedMenu);
    } else {
      this.viewmodel.root.visible = this.localAlive;
      const ads = this.isAdsActive();
      let spectatingName: string | null = null;
      if (this.localAlive) {
        if (this.mode === 'online' && !this.predictorReady) {
          this.localEye.lerp(this.serverEye, 1 - Math.exp(-24 * dt));
        }
        const localSnap = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);
        const speed = localSnap ? Math.hypot(localSnap.vx, localSnap.vz) : 0;
        this.camCtrl.updateFPS(this.localEye.x, this.localEye.y, this.localEye.z, ads, dt);
        this.viewmodel.update(dt, speed, ads, this.localReloading);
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
      const sprinting = (this.keys.has('ShiftLeft') || (this.touchMode && this.touchInput.sprint)) && !ads;
      if (this.localAlive && now - this.lastAimCheckAt >= 66) {
        this.lastAimCheckAt = now;
        if (this.mode === 'practice') {
          const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
          this.cachedAimingAtEnemy = this.sandbox.isAimingAtEnemy(
            this.camera.position.x,
            this.camera.position.y,
            this.camera.position.z,
            dir.x,
            dir.y,
            dir.z
          );
        } else if (this.mode === 'online') {
          this.cachedAimingAtEnemy = this.checkOnlineAimAtEnemy();
        }
      } else if (!this.localAlive) {
        this.cachedAimingAtEnemy = false;
      }
      const aimingAtEnemy = this.cachedAimingAtEnemy;
      this.hud.onHudUpdate({
        hp: this.localHp,
        weapon: this.weapon,
        ammo: this.localAmmo,
        magSize: cfg.magSize,
        reloading: this.localReloading,
        ads,
        aimingAtEnemy,
        spread: sprinting ? 22 : ads ? 4 : 11,
        roundNumber: snap?.roundNumber ?? 1,
        totalRounds: snap?.totalRounds ?? 3,
        timeRemaining: snap?.roundTimeRemainingSec ?? 300,
        scores: snap?.scores ?? { alpha: 0, bravo: 0 },
        roundKills: snap?.roundKills ?? { alpha: 0, bravo: 0 },
        lobbyId: this.localLobbyId,
        alive: this.localAlive,
        respawnRemainingSec: this.localRespawnSec,
        spectatingName,
        touchMode: this.touchMode
      });
    }

    this.renderer.render(this.scene, this.camera);
  };

  public dispose(): void {
    this.cleanupListeners.forEach((fn) => fn());
    this.renderer.dispose();
  }
}

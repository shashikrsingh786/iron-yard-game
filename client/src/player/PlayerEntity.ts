import * as THREE from 'three';
import { getPlayerFeetY, type PlayerSnapshot, type TeamId, type WeaponId } from '@wobble/shared';
import { AnimationController } from './AnimationController.js';
import { CharacterModel } from './CharacterModel.js';

interface Sample {
  time: number;
  state: PlayerSnapshot;
}

/** Buffer two network ticks. Practice consumes the current frame directly. */
export class PlayerEntity {
  readonly model: CharacterModel;
  readonly anim = new AnimationController();
  speed = 0;
  crouch = false;
  weapon: WeaponId = 'rifle';
  alive = true;
  hp = 150;
  interpolationDelayMs = 70;

  private samples: Sample[] = [];
  private vx = 0;
  private vz = 0;
  private vy = 0;
  private pitch = 0;
  private sprint = false;
  private ads = false;
  private reloading = false;
  private animationAccumulator = 0;
  private forcePose = true;

  constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly team: TeamId
  ) {
    this.model = new CharacterModel(team, name);
    this.model.root.visible = false;
  }

  applySnapshot(s: PlayerSnapshot, receivedAt = performance.now()): void {
    const teleport = this.alive !== s.alive || this.model.root.visible !== s.connected;
    this.alive = s.alive;
    this.hp = s.hp;
    this.model.root.visible = s.connected;
    if (teleport) {
      this.samples.length = 0;
      this.forcePose = true;
    }
    if (!this.interpolationDelayMs || teleport) this.interpolate(s, s, 0, 0);
    if (this.interpolationDelayMs) {
      this.samples.push({ time: receivedAt, state: s });
      if (this.samples.length > 12) this.samples.shift();
    }
  }

  get grounded(): boolean {
    return this.vy >= -2.85 && this.vy <= 0.5;
  }

  triggerHitFlash(): void {
    this.anim.hit();
  }

  triggerFire(): void {
    this.anim.fire();
    this.forcePose = true;
  }

  private interpolate(a: PlayerSnapshot, b: PlayerSnapshot, t: number, ahead: number): void {
    const mix = THREE.MathUtils.lerp;
    const state = t < 0.5 ? a : b;
    if (state.weapon !== this.weapon) {
      this.weapon = state.weapon;
      this.model.setWeapon(this.weapon);
      this.anim.switchWeapon();
      this.forcePose = true;
    }
    this.vx = mix(a.vx, b.vx, t);
    this.vz = mix(a.vz, b.vz, t);
    this.vy = mix(a.vy, b.vy, t);
    this.speed = Math.hypot(this.vx, this.vz);
    this.pitch = mix(a.pitch, b.pitch, t);
    this.crouch = state.crouch;
    this.ads = state.ads;
    this.sprint = state.sprint;
    this.reloading = state.reloading;
    this.model.root.position.set(
      mix(a.x, b.x, t) + this.vx * ahead,
      mix(getPlayerFeetY(a.y, a.crouch), getPlayerFeetY(b.y, b.crouch), t),
      mix(a.z, b.z, t) + this.vz * ahead
    );
    const delta = b.yaw - a.yaw;
    this.model.root.rotation.y = a.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * t;
  }

  update(dt: number, throttleAnimation = false): void {
    if (!this.model.root.visible) return;
    if (this.samples.length) {
      const time = performance.now() - this.interpolationDelayMs;
      while (this.samples.length > 1 && this.samples[1].time <= time) this.samples.shift();
      const a = this.samples[0],
        b = this.samples[1];
      const t = b ? THREE.MathUtils.clamp((time - a.time) / Math.max(1, b.time - a.time), 0, 1) : 0;
      const ahead = b || !this.alive ? 0 : THREE.MathUtils.clamp((time - a.time) / 1000, 0, 0.08);
      this.interpolate(a.state, b?.state ?? a.state, t, ahead);
    }
    this.animationAccumulator += dt;
    if (throttleAnimation && !this.forcePose && this.animationAccumulator < 0.032) return;
    this.anim.update(this.model, this.animationAccumulator, {
      vx: this.vx,
      vy: this.vy,
      vz: this.vz,
      pitch: this.pitch,
      crouch: this.crouch,
      sprint: this.sprint,
      ads: this.ads,
      reloading: this.reloading,
      weapon: this.weapon,
      alive: this.alive
    });
    this.forcePose = false;
    this.animationAccumulator = 0;
  }
}

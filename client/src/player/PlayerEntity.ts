import * as THREE from 'three';
import {
  PLAYER_CAPSULE_RADIUS,
  PLAYER_STANDING_HALF_HEIGHT,
  type PlayerSnapshot,
  type TeamId,
  type WeaponId
} from '@wobble/shared';
import { AnimationController } from './AnimationController.js';
import { CharacterModel } from './CharacterModel.js';

interface SnapshotSample {
  receivedAt: number;
  pos: THREE.Vector3;
  vx: number;
  vz: number;
  yaw: number;
  pitch: number;
  speed: number;
  crouch: boolean;
  alive: boolean;
}

const INTERP_DELAY_MS = 70;
const MAX_EXTRAPOLATION_SEC = 0.1;

function lerpAngle(a: number, b: number, t: number): number {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Remote player rendering uses a small snapshot buffer and interpolates
 * between the two packets surrounding `now - INTERP_DELAY_MS`. That removes
 * the stutter/rubber-banding you get when simply chasing the newest packet.
 */
export class PlayerEntity {
  public readonly model: CharacterModel;
  public readonly anim = new AnimationController();
  public speed = 0;
  public crouch = false;
  public weapon: WeaponId = 'rifle';
  public alive = true;
  public hp = 150;
  public interpolationDelayMs = INTERP_DELAY_MS;

  private samples: SnapshotSample[] = [];
  private hasSample = false;
  private hitFlashTimer = 0;

  constructor(
    public readonly id: string,
    public readonly name: string,
    public readonly team: TeamId
  ) {
    this.model = new CharacterModel(team, name);
    this.model.root.visible = false;
  }

  public applySnapshot(s: PlayerSnapshot, receivedAt = performance.now()): void {
    const feetY = s.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);

    this.samples.push({
      receivedAt,
      pos: new THREE.Vector3(s.x, feetY, s.z),
      vx: s.vx,
      vz: s.vz,
      yaw: s.yaw,
      pitch: s.pitch,
      speed: Math.hypot(s.vx, s.vz),
      crouch: s.crouch,
      alive: s.alive
    });
    if (this.samples.length > 30) this.samples.shift();

    // Non-positional state can switch immediately.
    this.alive = s.alive;
    this.hp = s.hp;
    this.model.root.visible = s.connected;

    if (s.weapon !== this.weapon) {
      this.weapon = s.weapon;
      this.model.setWeapon(s.weapon);
    }

    // The very first packet should place the model immediately, not slide it
    // in from the world origin.
    if (!this.hasSample) {
      this.hasSample = true;
      this.model.root.position.copy(this.samples[0].pos);
      this.model.root.rotation.y = s.yaw;
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.12;
  }

  public update(dt: number): void {
    if (this.hasSample) {
      this.renderInterpolated(performance.now());
    }

    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer = Math.max(0, this.hitFlashTimer - dt);
      const s = 1 + (this.hitFlashTimer / 0.12) * 0.08;
      this.model.root.scale.set(s, 1, s);
    } else {
      this.model.root.scale.set(1, 1, 1);
    }
    this.anim.update(this.model, dt, this.speed, this.crouch, 0, this.alive);
  }

  private renderInterpolated(now: number): void {
    const renderTime = now - this.interpolationDelayMs;
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];

    let x: number;
    let y: number;
    let z: number;
    let yaw: number;
    let speed: number;
    let crouch: boolean;

    if (renderTime <= first.receivedAt) {
      x = first.pos.x;
      y = first.pos.y;
      z = first.pos.z;
      yaw = first.yaw;
      speed = first.speed;
      crouch = first.crouch;
    } else if (renderTime >= last.receivedAt) {
      // A packet is late: keep moving on the last known velocity for a very
      // short window, then hold the last position instead of snapping.
      const ahead = Math.min(MAX_EXTRAPOLATION_SEC, (renderTime - last.receivedAt) / 1000);
      x = last.pos.x + last.vx * ahead;
      y = last.pos.y;
      z = last.pos.z + last.vz * ahead;
      yaw = last.yaw;
      speed = last.speed;
      crouch = last.crouch;
    } else {
      let i = 0;
      while (i < this.samples.length - 2 && this.samples[i + 1].receivedAt < renderTime) i++;
      const a = this.samples[i];
      const b = this.samples[i + 1];
      const span = Math.max(1, b.receivedAt - a.receivedAt);
      const t = Math.min(1, Math.max(0, (renderTime - a.receivedAt) / span));
      x = a.pos.x + (b.pos.x - a.pos.x) * t;
      y = a.pos.y + (b.pos.y - a.pos.y) * t;
      z = a.pos.z + (b.pos.z - a.pos.z) * t;
      yaw = lerpAngle(a.yaw, b.yaw, t);
      speed = a.speed + (b.speed - a.speed) * t;
      crouch = t < 0.5 ? a.crouch : b.crouch;
    }

    this.speed = speed;
    this.crouch = crouch;
    this.model.root.position.set(x, y, z);
    this.model.root.rotation.y = yaw;
  }
}

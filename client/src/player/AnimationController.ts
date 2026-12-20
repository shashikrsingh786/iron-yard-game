import * as THREE from 'three';
import type { WeaponId } from '@wobble/shared';
import type { CharacterModel } from './CharacterModel.js';
import { aimSleeve } from './WeaponGrip.js';

export interface Motion {
  vx: number;
  vy: number;
  vz: number;
  pitch: number;
  crouch: boolean;
  ads: boolean;
  sprint: boolean;
  reloading: boolean;
  alive: boolean;
  weapon: WeaponId;
}

const start = new THREE.Vector3(),
  end = new THREE.Vector3(),
  pole = new THREE.Vector3();
const axis = new THREE.Vector3(),
  hinge = new THREE.Vector3(),
  down = new THREE.Vector3(0, -1, 0);
const flip = new THREE.Quaternion(0, 0, 1, 0);
const sides = [-1, 1] as const;
const damp = THREE.MathUtils.damp;

// Equal-length two-bone IK. Project the bend direction onto the plane
// perpendicular to the reach, then solve the elbow/knee by Pythagoras.
function bend(upper: THREE.Bone, lower: THREE.Bone, length: number, leg = false): void {
  axis.subVectors(end, start);
  const distance = axis.length();
  axis.normalize();
  // Let the shoulder roll forward as the support arm reaches out. Preserve
  // a small elbow bend even at full extension and steep aim angles.
  const half = leg ? distance * 0.5 : Math.min(distance * 0.5, length - 0.002);
  if (!leg) start.addScaledVector(axis, distance - 2 * half);
  pole.addScaledVector(axis, -pole.dot(axis)).normalize();
  hinge
    .lerpVectors(start, end, 0.5)
    .addScaledVector(pole, Math.sqrt(Math.max(0, length * length - half * half)));
  if (!leg) {
    aimSleeve(upper, start, hinge);
    aimSleeve(lower, hinge, end);
    return;
  }
  // Keep the knee pad facing forward through the vertical leg pose.
  aimLeg(upper, start, hinge);
  aimLeg(lower, hinge, end);
}

function aimLeg(node: THREE.Bone, a: THREE.Vector3, b: THREE.Vector3): void {
  node.position.copy(a);
  axis.subVectors(b, a);
  node.scale.y = axis.length();
  node.quaternion.setFromUnitVectors(down, axis.normalize()).multiply(flip);
}

export class AnimationController {
  private phase = 0;
  private time = 0;
  private strideX = 0;
  private strideZ = 0;
  private crouch = 0;
  private run = 0;
  private ads = 0;
  private air = 0;
  private kick = 0;
  private flinch = 0;
  private fall = 0;
  private flash = 0;
  private raise = 0;
  private swap = 0;

  fire(): void {
    this.kick = 1;
    this.raise = 1;
    this.flash = 0.055;
  }

  hit(): void {
    this.flinch = 1;
  }
  switchWeapon(): void {
    this.swap = 1;
  }

  update(model: CharacterModel, dt: number, m: Motion): void {
    const { bones: b, gun, grip } = model;
    const yaw = model.root.rotation.y;
    const cos = Math.cos(yaw),
      sin = Math.sin(yaw);
    const speed = Math.hypot(m.vx, m.vz);
    const weight = Math.min(1, speed / 3) / Math.max(0.01, speed);
    this.strideX = damp(this.strideX, (m.vx * cos - m.vz * sin) * weight, 16, dt);
    this.strideZ = damp(this.strideZ, (m.vz * cos + m.vx * sin) * weight, 16, dt);
    this.time += dt;
    this.phase = (this.phase + dt * Math.min(16, speed * 2.32)) % (2 * Math.PI);
    this.crouch = damp(this.crouch, +m.crouch, 18, dt);
    this.air = damp(this.air, m.vy > 0.5 || m.vy < -2.85 ? 1 : 0, 15, dt);
    this.ads = damp(this.ads, m.ads && !m.reloading ? 1 : 0, 17, dt);
    this.run = damp(this.run, m.sprint && !m.ads && !m.crouch && speed > 5.8 ? 1 : 0, 12, dt);
    this.fall = m.alive ? 0 : Math.min(1, this.fall + dt * 2.7);
    const fall = THREE.MathUtils.smoothstep(this.fall, 0, 1);
    model.body.rotation.x = fall * 1.54;
    model.body.position.y = fall * 0.14;
    model.flash.visible = m.alive && this.flash > 0;
    this.flash -= dt;
    this.swap *= Math.exp(-14 * dt);
    grip.pose(m.weapon, m.reloading, dt);

    const step = Math.sin(this.phase),
      swing = Math.cos(this.phase);
    const stride = Math.hypot(this.strideX, this.strideZ) * (1 - this.air);
    const bob = 0.006 * Math.sin(this.time * 2.8) - stride * (0.018 + 0.028 * this.run) * swing * swing;
    const hipY = 0.886 - this.crouch * 0.49 + bob - 0.067 * this.air;
    const hipZ = 0.118 * this.crouch + 0.073 * this.run;
    const lean = -0.04 - 0.15 * this.run - 0.22 * this.crouch + this.flinch * 0.18;
    b.pelvis.position.set(0.022 * step * stride, hipY, hipZ);
    b.pelvis.rotation.y = step * stride * 0.19;
    b.vest.position.copy(b.pelvis.position);
    b.vest.rotation.set(lean, -0.19 + step * stride * 0.063, this.strideX * -0.07);
    b.helmet.position.set(0, 0.71, -0.015).applyQuaternion(b.vest.quaternion).add(b.vest.position);
    b.helmet.rotation.set(m.pitch * 0.68 - 0.14 * this.run, this.ads * 0.05, -0.07 * this.ads);
    b.helmet.position.x += this.ads * 0.036;
    model.setLabelHeight(b.helmet.position.y + 0.36, m.alive);

    // Rotate about the butt plate rather than swinging the stock through the shoulder.
    const rifle = m.weapon === 'rifle';
    const reload = grip.reload;
    const carry = this.run * (1 - this.raise);
    this.raise = damp(this.raise, 0, this.raise > 0.85 ? 1 : 8, dt);
    const pitch = THREE.MathUtils.clamp(m.pitch, -1.22, 1.22);
    gun.rotation.set(
      pitch + this.kick * 0.061 - carry * 0.32 - this.swap * 0.4 + reload * 0.23,
      0.04 * (1 - this.ads) + carry * 0.32 + reload * 0.18,
      -0.05 + reload * 0.61 + step * stride * 0.035,
      'YXZ'
    );
    gun.position.set(0, -0.04, rifle ? -0.445 : -0.42).applyQuaternion(gun.quaternion);
    gun.position.x += 0.155 - 0.098 * this.ads + 0.017 * step * stride;
    gun.position.y +=
      hipY +
      0.49 +
      (rifle ? 0.108 : 0.18) * this.ads -
      0.071 * carry -
      0.052 * this.crouch -
      0.124 * reload -
      0.047 * this.swap;
    gun.position.z += hipZ + 0.49 * Math.sin(lean) - 0.054 + this.kick * 0.043;

    for (const side of sides) {
      const left = side < 0;
      start
        .set(side * 0.211, 0.458, 0)
        .applyQuaternion(b.vest.quaternion)
        .add(b.vest.position);
      grip.getWrist(left, end);
      pole.set(side * 0.74, -1, 0.46);
      bend(left ? b.leftSleeve : b.rightSleeve, left ? b.leftCuff : b.rightCuff, 0.315);

      const reach = (0.32 + 0.079 * this.run - 0.14 * this.crouch) * (1 - this.air);
      const lift = Math.max(0, side * swing) * stride;
      // Side steps widen the stance. Keep both boots on their own side
      // of the hips and alternate the forward offset as the feet pass.
      const lateral = step * this.strideX;
      const width = 0.146 + 0.085 * this.crouch + lateral * (lateral > 0 ? reach * 0.66 : 0.076);
      const foot = left ? b.leftBoot : b.rightBoot;
      start
        .set(side * 0.099, 0, 0)
        .applyQuaternion(b.pelvis.quaternion)
        .add(b.pelvis.position);
      end.set(
        side * width,
        0.09 + lift * (0.123 + 0.128 * this.run) + this.air * (left ? 0.206 : 0.063),
        side * (0.072 + step * this.strideZ * reach - 0.045 * lateral) + side * this.air * 0.21
      );
      foot.position.copy(end);
      foot.rotation.set(-lift * 0.34 - 0.32 * this.air, -side * 0.115, 0);
      pole.set(side * (0.17 + 0.47 * this.crouch), 0, -1);
      bend(left ? b.leftThigh : b.rightThigh, left ? b.leftShin : b.rightShin, 0.419, true);
    }
    this.kick *= Math.exp(-21 * dt);
    this.flinch *= Math.exp(-16 * dt);
  }
}

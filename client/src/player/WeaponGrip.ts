import * as THREE from 'three';
import { WEAPONS, type WeaponId } from '@wobble/shared';
import { fabric, gloveGeometry } from './OperatorGeometry.js';

const supportTurn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -1.17, 1.15, 'YXZ'));
const gripTurn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.28);
const magazineShape = new THREE.BoxGeometry(0.027, 0.107, 0.037);
const magazineFinish = new THREE.MeshStandardMaterial({
  color: 0x353941,
  roughness: 0.48,
  metalness: 0.63
});
const trigger = new THREE.Vector3(0.033, -0.024, 0.053);
const support = new THREE.Vector3(-0.049, -0.013, 0.044);

/** Grip coordinates measured on the centred 90 cm rifle and the K9.
 * The gun owns the hands. Both views solve the sleeves back from its wrists. */
export class WeaponGrip {
  readonly left = new THREE.Mesh(gloveGeometry(true), fabric);
  readonly right = new THREE.Mesh(gloveGeometry(false), fabric);
  readonly muzzle = new THREE.Object3D();
  private rifleMagazine?: THREE.Object3D;
  private readonly pistolMagazine = new THREE.Mesh(magazineShape, magazineFinish);
  private elapsed = 0;
  private release = 0;
  reload = 0;

  constructor(private gun: THREE.Object3D) {
    this.pistolMagazine.rotation.x = -0.28;
    gun.add(this.left, this.right, this.muzzle, this.pistolMagazine);
  }

  bindRifle(rifle: THREE.Group): void {
    this.rifleMagazine = rifle.getObjectByName('magazine');
  }

  pose(weapon: WeaponId, reloading: boolean, dt: number): void {
    const rifle = weapon === 'rifle';
    this.elapsed = reloading ? this.elapsed + dt : 0;
    const t = Math.min(1, (this.elapsed * 1000) / WEAPONS[weapon].reloadMs);
    const reach = THREE.MathUtils.smoothstep(t, 0.06, 0.29) - THREE.MathUtils.smoothstep(t, 0.7, 0.97);
    this.release += (reach - this.release) * (1 - Math.exp(-32 * dt));
    this.reload += ((reloading ? 1 : 0) - this.reload) * (1 - Math.exp(-16 * dt));
    const r = this.release;
    const pull = THREE.MathUtils.smoothstep(t, 0.31, 0.46) - THREE.MathUtils.smoothstep(t, 0.53, 0.69);
    this.pistolMagazine.visible = !rifle;
    this.pistolMagazine.position.set(0, -0.092 - pull * 0.125, 0.021 + pull * 0.036);
    if (this.rifleMagazine) this.rifleMagazine.position.set(-pull * 0.047, -pull * 0.178, 0);
    this.muzzle.position.set(0, rifle ? 0.0485 : 0.001, rifle ? -0.458 : -0.239);
    this.right.position.set(0, rifle ? -0.024 : -0.076, rifle ? 0.192 : 0.014);
    this.right.quaternion.copy(gripTurn);
    if (rifle) {
      this.left.position.set(
        -0.007 - 0.041 * r - pull * 0.047,
        0.013 - r * 0.095 - pull * 0.178,
        -0.115 + 0.135 * r
      );
      this.left.quaternion.copy(supportTurn).slerp(gripTurn, r);
    } else {
      this.left.position.set(
        -0.019 - 0.006 * r,
        -0.089 - 0.055 * r - pull * 0.125,
        -0.005 + 0.031 * r + pull * 0.036
      );
      this.left.quaternion.copy(gripTurn);
    }
  }

  /** Return a wrist in the gun parent's space without updating the scene graph. */
  getWrist(left: boolean, out: THREE.Vector3): THREE.Vector3 {
    const hand = left ? this.left : this.right;
    return out
      .copy(left ? support : trigger)
      .applyQuaternion(hand.quaternion)
      .add(hand.position)
      .applyQuaternion(this.gun.quaternion)
      .add(this.gun.position);
  }
}

const up = new THREE.Vector3(0, 1, 0);
const direction = new THREE.Vector3();

export function aimSleeve(node: THREE.Object3D, start: THREE.Vector3, end: THREE.Vector3): void {
  node.position.copy(start);
  direction.subVectors(end, start);
  node.scale.y = direction.length();
  node.quaternion.setFromUnitVectors(up, direction.normalize());
}

import * as THREE from 'three';
import { TEAMS, type TeamId, type WeaponId } from '@wobble/shared';
import { modelCache } from '../assets/ModelCache.js';
import { fabric, joints, operatorGeometry, pistolGeometry, type Joint } from './OperatorGeometry.js';
import { WeaponGrip } from './WeaponGrip.js';

const flashShape = new THREE.OctahedronGeometry(0.047);
const flashMaterial = new THREE.MeshBasicMaterial({ color: 0xffda77, toneMapped: false });

export class CharacterModel {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  readonly bones = {} as Record<Joint, THREE.Bone>;
  readonly gun = new THREE.Group();
  readonly grip = new WeaponGrip(this.gun);
  readonly flash = new THREE.Mesh(flashShape, flashMaterial);
  readonly skin: THREE.SkinnedMesh;
  private readonly rifle = new THREE.Group();
  private readonly pistol = new THREE.Mesh(pistolGeometry(), fabric);
  private nameSprite: THREE.Sprite | null = null;
  private disposed = false;

  constructor(team: TeamId, playerName?: string) {
    this.root.add(this.body);
    this.skin = new THREE.SkinnedMesh(operatorGeometry(team), fabric);
    const bones = joints.map((name) => {
      const bone = new THREE.Bone();
      bone.name = name;
      this.bones[name] = bone;
      this.skin.add(bone);
      return bone;
    });
    this.skin.bind(new THREE.Skeleton(bones));
    this.skin.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.85, 0), 1.23);
    this.skin.castShadow = true;
    this.body.add(this.skin, this.gun);
    this.gun.add(this.rifle, this.pistol);
    this.grip.muzzle.add(this.flash);
    this.flash.scale.set(0.8, 0.8, 2.3);
    this.flash.visible = false;
    this.setWeapon('rifle');
    void modelCache
      .loadRifle()
      .then((rifle) => {
        if (this.disposed) return;
        this.rifle.add(rifle.clone());
        this.grip.bindRifle(this.rifle);
      })
      .catch(() => {
        /* Match entry handles the shared load failure. */
      });
    if (playerName) this.setNameTag(playerName, TEAMS[team].badge, TEAMS[team].hex);
  }

  setWeapon(weapon: WeaponId): void {
    this.rifle.visible = weapon === 'rifle';
    this.pistol.visible = !this.rifle.visible;
    this.grip.pose(weapon, false, 0);
  }

  setLabelHeight(y: number, alive: boolean): void {
    if (!this.nameSprite) return;
    this.nameSprite.position.y = y;
    this.nameSprite.visible = alive;
  }

  dispose(): void {
    this.disposed = true;
    this.nameSprite?.material.map?.dispose();
    this.nameSprite?.material.dispose();
    this.skin.skeleton.dispose();
  }

  private setNameTag(name: string, badge: string, colorHex: string): void {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 56;
    const ctx = canvas.getContext('2d')!;
    ctx.font = '700 24px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.9)';
    const label = `${badge} ${name.slice(0, 12)}`;
    ctx.strokeText(label, 128, 28);
    ctx.fillStyle = colorHex;
    ctx.fillText(label, 128, 28);

    const tex = new THREE.CanvasTexture(canvas);
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    this.nameSprite = new THREE.Sprite(mat);
    this.nameSprite.scale.set(1.6, 0.36, 1);
    this.nameSprite.position.set(0, 2.08, 0);
    this.root.add(this.nameSprite);
  }
}

import * as THREE from 'three';
import type { WeaponId } from '@wobble/shared';
import { modelCache } from '../assets/ModelCache.js';

export class FPSWeaponViewmodel {
  public readonly root = new THREE.Group();
  private gunRig = new THREE.Group();
  private rifleGroup = new THREE.Group();
  private sidearmGroup = new THREE.Group();
  private handsGroup = new THREE.Group();
  private muzzleFlash: THREE.Mesh;

  private recoilOffsetZ = 0;
  private recoilRotX = 0;
  private flashTimer = 0;
  private bobTime = 0;
  private adsBlend = 0;

  constructor() {
    this.buildFPSHands();
    this.muzzleFlash = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.055, 0),
      new THREE.MeshBasicMaterial({ color: 0xfef08a })
    );
    this.muzzleFlash.visible = false;

    this.gunRig.add(this.rifleGroup, this.sidearmGroup, this.handsGroup, this.muzzleFlash);
    this.root.add(this.gunRig);

    void this.loadWeaponModels();
    this.setWeapon('rifle');
  }

  private buildFPSHands(): void {
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.8 });
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65 });

    // Right forearm & gloved hand gripping pistol grip
    const rArm = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.044, 0.34, 10), sleeveMat);
    rArm.rotation.set(Math.PI / 2.25, 0, -0.18);
    rArm.position.set(0.04, -0.1, 0.22);

    const rHand = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.065, 0.085), gloveMat);
    rHand.position.set(0.0, -0.055, 0.07);

    // Left forearm & gloved hand supporting handguard
    const lArm = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.042, 0.36, 10), sleeveMat);
    lArm.rotation.set(Math.PI / 2.35, 0, 0.52);
    lArm.position.set(-0.14, -0.1, 0.04);

    const lHand = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.08), gloveMat);
    lHand.position.set(-0.015, -0.035, -0.11);

    this.handsGroup.add(rArm, rHand, lArm, lHand);
  }

  private async loadWeaponModels(): Promise<void> {
    try {
      const [rifleGltf, sidearmGltf] = await Promise.all([
        modelCache.loadRifle(),
        modelCache.loadSidearm()
      ]);

      // Kenney weapon GLBs point along +Z; rotate PI so barrel points straight ahead (-Z)
      this.mountNormalized(rifleGltf.scene, this.rifleGroup, 0.62, Math.PI);
      this.mountNormalized(sidearmGltf.scene, this.sidearmGroup, 0.28, Math.PI);
    } catch {
      const fallback = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.08, 0.45),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.7, roughness: 0.35 })
      );
      this.rifleGroup.add(fallback);
    }
  }

  private mountNormalized(
    src: THREE.Object3D,
    targetGroup: THREE.Group,
    targetLength: number,
    yawOffset: number
  ): void {
    const model = src.clone(true);
    const box = new THREE.Box3().setFromObject(model);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const scale = targetLength / maxDim;

    model.position.sub(center);
    const wrapper = new THREE.Group();
    wrapper.add(model);
    wrapper.scale.setScalar(scale);
    wrapper.rotation.y = yawOffset;

    wrapper.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const m = obj as THREE.Mesh;
        m.castShadow = false;
        m.receiveShadow = false;
      }
    });

    targetGroup.clear();
    targetGroup.add(wrapper);
  }

  public setWeapon(weapon: WeaponId): void {
    this.rifleGroup.visible = weapon === 'rifle';
    this.sidearmGroup.visible = weapon === 'sidearm';
    this.muzzleFlash.position.set(0, 0.025, weapon === 'rifle' ? -0.36 : -0.18);
  }

  public triggerFire(): void {
    this.recoilOffsetZ = 0.055;
    this.recoilRotX = 0.08;
    this.flashTimer = 0.045;
  }

  public update(dt: number, speed: number, ads: boolean, reloading: boolean): void {
    this.adsBlend += ((ads ? 1 : 0) - this.adsBlend) * Math.min(1, 16 * dt);
    this.recoilOffsetZ *= Math.exp(-18 * dt);
    this.recoilRotX *= Math.exp(-16 * dt);

    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      this.muzzleFlash.visible = true;
      this.muzzleFlash.rotation.z += dt * 40;
    } else {
      this.muzzleFlash.visible = false;
    }

    if (speed > 0.5) {
      this.bobTime += dt * (speed > 6.5 ? 11 : 7.5);
    } else {
      this.bobTime += dt * 1.8; // subtle idle breathing
    }

    const moveFactor = speed > 0.5 ? Math.min(1, speed / 5.5) : 0.15;
    const bobScale = (1 - this.adsBlend * 0.8) * moveFactor;
    const bobX = Math.cos(this.bobTime) * 0.008 * bobScale;
    const bobY = Math.abs(Math.sin(this.bobTime)) * 0.008 * bobScale;

    const hipX = 0.24;
    const hipY = -0.21;
    const hipZ = -0.44;

    const adsX = 0.0;
    const adsY = -0.13;
    const adsZ = -0.34;

    const reloadDrop = reloading ? -0.14 : 0;
    const reloadTilt = reloading ? -0.55 : 0;

    this.root.position.set(
      THREE.MathUtils.lerp(hipX, adsX, this.adsBlend) + bobX,
      THREE.MathUtils.lerp(hipY, adsY, this.adsBlend) - bobY + reloadDrop,
      THREE.MathUtils.lerp(hipZ, adsZ, this.adsBlend) + this.recoilOffsetZ
    );
    // Slight inward cant in hip-fire for natural 3D perspective, centered in ADS
    const hipYaw = THREE.MathUtils.lerp(0.05, 0, this.adsBlend);
    this.root.rotation.set(this.recoilRotX + reloadTilt, hipYaw, reloading ? 0.3 : 0);
  }
}

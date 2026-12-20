import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { WeaponId } from '@wobble/shared';
import { fabric, forearmGeometry } from './OperatorGeometry.js';
import { WeaponGrip, aimSleeve } from './WeaponGrip.js';
import { modelCache } from '../assets/ModelCache.js';

interface WeaponPose {
  hipX: number;
  hipY: number;
  hipZ: number;
  hipYaw: number;
  adsX: number;
  adsY: number;
  adsZ: number;
  adsYaw: number;
}

// Real-world proportions: the carbine is ~0.9 m long, the sidearm ~0.3 m.
// Hip pose sits the weapon low-right with the barrel converging on the
// crosshair; ADS pulls the receiver up in front of the eye.
const POSES: Record<WeaponId, WeaponPose> = {
  rifle: {
    hipX: 0.235,
    hipY: -0.204,
    hipZ: -0.56,
    hipYaw: 0.165,
    adsX: 0.0,
    adsY: -0.124,
    adsZ: -0.51,
    adsYaw: 0.0
  },
  sidearm: {
    hipX: 0.177,
    hipY: -0.148,
    hipZ: -0.46,
    hipYaw: 0.075,
    adsX: 0.0,
    adsY: -0.0285,
    adsZ: -0.36,
    adsYaw: 0.0
  }
};

export class FPSWeaponViewmodel {
  public readonly root = new THREE.Group();
  private gunRig = new THREE.Group();
  private rifleGroup = new THREE.Group();
  private sidearmGroup = new THREE.Group();
  private muzzleFlash = new THREE.Group();
  private flashLight = new THREE.PointLight(0xffc56e, 0, 2.2, 2);
  private envMap: THREE.Texture | null = null;
  private maxAnisotropy = 4;
  private readonly grip = new WeaponGrip(this.gunRig);
  private readonly supportArm = new THREE.Mesh(forearmGeometry(), fabric);
  private readonly triggerArm = new THREE.Mesh(forearmGeometry(), fabric);
  private readonly leftElbow = new THREE.Vector3(-0.215, -0.44, -0.06);
  private readonly rightElbow = new THREE.Vector3(0.36, -0.43, -0.04);
  private readonly wrist = new THREE.Vector3();
  private swap = 0;
  private moveBlend = 0;
  private swayX = 0;
  private swayY = 0;
  private previousYaw = 0;
  private previousPitch = 0;
  private lift = 0;
  private fireAge = 1;

  private currentWeapon: WeaponId = 'rifle';
  private recoilOffsetZ = 0;
  private recoilRotX = 0;
  private flashTimer = 0;
  private bobTime = 0;
  private adsBlend = 0;
  private sprintBlend = 0;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.maxAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    this.envMap = this.createEnvironmentMap();
    this.buildMuzzleFlash();

    this.gunRig.add(this.rifleGroup, this.sidearmGroup, this.muzzleFlash, this.flashLight);
    this.root.add(this.gunRig, this.supportArm, this.triggerArm);
    // Compress depth about the camera to avoid cutting through nearby cover.
    this.root.scale.setScalar(0.27);

    this.buildProceduralPistol();
    this.setWeapon('rifle');
  }

  /**
   * Image-based lighting is what makes PBR gun metal read as metal instead of
   * flat black. A small studio environment gives the blued steel and wood
   * furniture soft highlights without changing the arena's own lighting.
   */
  private createEnvironmentMap(): THREE.Texture | null {
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const room = new RoomEnvironment();
      const target = pmrem.fromScene(room, 0.035);
      (room as unknown as { dispose?: () => void }).dispose?.();
      pmrem.dispose();
      return target.texture;
    } catch (err) {
      console.warn('Viewmodel environment lighting unavailable', err);
      return null;
    }
  }

  private buildMuzzleFlash(): void {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const glow = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    glow.addColorStop(0, 'rgba(255,255,244,1)');
    glow.addColorStop(0.18, 'rgba(255,232,158,0.95)');
    glow.addColorStop(0.45, 'rgba(255,156,54,0.42)');
    glow.addColorStop(1, 'rgba(255,110,20,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 128, 128);

    // Hot irregular tongues of flame radiating from the muzzle.
    ctx.globalCompositeOperation = 'lighter';
    const rays = [
      { angle: 0.4, len: 62, width: 3.2 },
      { angle: 1.85, len: 46, width: 2.4 },
      { angle: 3.0, len: 54, width: 2.8 },
      { angle: 4.45, len: 40, width: 2.2 },
      { angle: 5.5, len: 48, width: 2.6 }
    ];
    for (const ray of rays) {
      ctx.save();
      ctx.translate(64, 64);
      ctx.rotate(ray.angle);
      const grad = ctx.createLinearGradient(0, 0, ray.len, 0);
      grad.addColorStop(0, 'rgba(255,255,235,1)');
      grad.addColorStop(0.5, 'rgba(255,214,120,0.9)');
      grad.addColorStop(1, 'rgba(255,130,40,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, -ray.width);
      ctx.lineTo(ray.len, 0);
      ctx.lineTo(0, ray.width);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const outer = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        color: 0xffe2a8,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        toneMapped: false
      })
    );
    outer.scale.setScalar(0.24);
    const core = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
        toneMapped: false
      })
    );
    core.scale.setScalar(0.1);
    this.muzzleFlash.add(outer, core);
    this.muzzleFlash.visible = false;
    this.muzzleFlash.renderOrder = 20;
  }

  public async prepare(): Promise<void> {
    const source = await modelCache.loadRifle();
    if (this.rifleGroup.children.length) return;
    const rifle = source.clone();
    rifle.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material as THREE.MeshStandardMaterial;
      mat.envMap = this.envMap;
      mat.envMapIntensity = mat.name === 'Wood' ? 0.19 : 0.5;
      mat.roughness = Math.max(0.08, mat.roughness);
      for (const tex of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap]) {
        if (tex) tex.anisotropy = this.maxAnisotropy;
      }
      mat.needsUpdate = true;
      obj.frustumCulled = false;
    });
    this.grip.bindRifle(rifle);
    this.rifleGroup.add(rifle);
  }

  /** Detailed, fully three-dimensional PBR sidearm (local bore axis along -Z). */
  private buildProceduralPistol(): void {
    const gun = new THREE.Group();
    const material = (
      params: THREE.MeshStandardMaterialParameters,
      envIntensity: number
    ): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial(params);
      if (this.envMap) {
        mat.envMap = this.envMap;
        mat.envMapIntensity = envIntensity;
      }
      return mat;
    };

    const slideMat = material({ color: 0x252b34, metalness: 0.82, roughness: 0.3 }, 0.82);
    const frameMat = material({ color: 0x15181d, metalness: 0.08, roughness: 0.64 }, 0.3);
    const panelMat = material({ color: 0x1d2128, metalness: 0.04, roughness: 0.82 }, 0.16);
    const bumpMat = material({ color: 0x2e3540, metalness: 0.08, roughness: 0.74 }, 0.22);
    const grooveMat = material({ color: 0x090b0e, metalness: 0.4, roughness: 0.58 }, 0.2);
    const steelMat = material({ color: 0x56606d, metalness: 0.9, roughness: 0.25 }, 0.95);
    const darkSteelMat = material({ color: 0x191d24, metalness: 0.86, roughness: 0.36 }, 0.65);
    const sightMat = material({ color: 0x111419, metalness: 0.32, roughness: 0.6 }, 0.35);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xb9ffb4, toneMapped: false });

    const box = (
      parent: THREE.Object3D,
      w: number,
      h: number,
      d: number,
      r: number,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number
    ): THREE.Mesh => {
      const radius = Math.min(r, Math.min(w, h, d) * 0.45);
      const mesh = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, radius), mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 5;
      parent.add(mesh);
      return mesh;
    };

    const sphere = (
      parent: THREE.Object3D,
      radius: number,
      mat: THREE.Material,
      x: number,
      y: number,
      z: number
    ): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 10, 8), mat);
      mesh.position.set(x, y, z);
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      parent.add(mesh);
      return mesh;
    };

    // Forged slide with a darker rear end-plate and bevelled sights.
    box(gun, 0.031, 0.036, 0.242, 0.0048, slideMat, 0, 0.002, -0.102);
    box(gun, 0.026, 0.028, 0.004, 0.002, darkSteelMat, 0, 0.001, 0.0195);

    // Rear and front cocking serrations on both flanks plus the top rib.
    for (const side of [-1, 1]) {
      for (let i = 0; i < 7; i++) {
        box(gun, 0.0013, 0.025, 0.003, 0.0005, grooveMat, side * 0.01545, 0.003, 0.001 - i * 0.0061);
      }
      for (let i = 0; i < 5; i++) {
        box(gun, 0.0013, 0.022, 0.0026, 0.0005, grooveMat, side * 0.01545, 0.004, -0.176 - i * 0.0058);
      }
    }
    for (let i = 0; i < 7; i++) {
      box(gun, 0.021, 0.0011, 0.003, 0.0005, grooveMat, 0, 0.0203, 0.001 - i * 0.0061);
    }

    // Ejection port cut-out and bright barrel hood on the right side.
    box(gun, 0.011, 0.0012, 0.034, 0.0006, grooveMat, 0.0068, 0.0201, -0.048);
    box(gun, 0.0058, 0.0014, 0.022, 0.0006, steelMat, 0.0075, 0.0203, -0.053);

    // Front sight post and tritium dot.
    box(gun, 0.0085, 0.003, 0.018, 0.001, sightMat, 0, 0.0218, -0.207);
    box(gun, 0.0045, 0.009, 0.007, 0.0013, sightMat, 0, 0.0268, -0.21);
    sphere(gun, 0.0015, dotMat, 0, 0.0288, -0.2062);

    // Rear notch: two posts with a clear gap so ADS lines up the front dot.
    box(gun, 0.022, 0.003, 0.017, 0.001, sightMat, 0, 0.0218, 0.007);
    for (const side of [-1, 1]) {
      box(gun, 0.0072, 0.009, 0.008, 0.0014, sightMat, side * 0.0074, 0.0268, 0.007);
      sphere(gun, 0.0015, dotMat, side * 0.0074, 0.0288, 0.0111);
    }

    // Polymer frame, dust cover and beavertail.
    box(gun, 0.03, 0.023, 0.225, 0.005, frameMat, 0, -0.022, -0.099);
    box(gun, 0.03, 0.024, 0.032, 0.007, frameMat, 0, -0.015, 0.012);
    for (let i = 0; i < 3; i++) {
      box(gun, 0.022, 0.0014, 0.004, 0.0005, grooveMat, 0, -0.0334, -0.168 + i * 0.008);
    }

    // Trigger guard, trigger blade, slide stop and magazine release.
    const guardGeo = new THREE.TorusGeometry(0.017, 0.0028, 8, 28);
    guardGeo.scale(1.45, 1, 1);
    const guard = new THREE.Mesh(guardGeo, frameMat);
    guard.rotation.y = Math.PI / 2;
    guard.position.set(0, -0.041, -0.052);
    guard.frustumCulled = false;
    gun.add(guard);

    const trigger = new THREE.Mesh(new THREE.CapsuleGeometry(0.0028, 0.021, 4, 10), steelMat);
    trigger.position.set(0, -0.043, -0.043);
    trigger.rotation.x = -0.2;
    trigger.frustumCulled = false;
    gun.add(trigger);

    for (const side of [-1, 1]) {
      box(gun, 0.0018, 0.0048, 0.036, 0.0007, steelMat, side * 0.0153, -0.007, -0.03);
      const magButton = new THREE.Mesh(new THREE.CylinderGeometry(0.0036, 0.0036, 0.0024, 14), steelMat);
      magButton.rotation.z = Math.PI / 2;
      magButton.position.set(side * 0.0152, -0.027, -0.02);
      gun.add(magButton);
      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.002, 12), steelMat);
      pin.rotation.z = Math.PI / 2;
      pin.position.set(side * 0.0151, -0.012, -0.058);
      gun.add(pin);
    }

    // Raked polymer grip with stippled side panels, screws and magazine base.
    const grip = new THREE.Group();
    grip.position.set(0, -0.073, 0.014);
    grip.rotation.x = -0.28;
    gun.add(grip);

    box(grip, 0.034, 0.13, 0.05, 0.008, frameMat, 0, 0, 0);
    for (const side of [-1, 1]) {
      box(grip, 0.003, 0.098, 0.038, 0.0013, panelMat, side * 0.0173, -0.004, 0.001);
      const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0032, 0.0016, 14), steelMat);
      screw.rotation.z = Math.PI / 2;
      screw.position.set(side * 0.0189, 0.028, -0.001);
      grip.add(screw);
    }
    const stipple = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0012, 6, 4), bumpMat, 100);
    const dummy = new THREE.Object3D();
    let dotIndex = 0;
    for (const side of [-1, 1]) {
      for (let row = 0; row < 10; row++) {
        for (let col = 0; col < 5; col++) {
          dummy.position.set(side * 0.0184, -0.043 + row * 0.0086, -0.014 + col * 0.007);
          dummy.updateMatrix();
          stipple.setMatrixAt(dotIndex++, dummy.matrix);
        }
      }
    }
    stipple.frustumCulled = false;
    stipple.renderOrder = 6;
    grip.add(stipple);

    // Exposed barrel crown and dark recessed bore ring at the muzzle.
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.0108, 0.0108, 0.008, 22), darkSteelMat);
    crown.rotation.x = Math.PI / 2;
    crown.position.set(0, 0.001, -0.2225);
    gun.add(crown);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.0074, 0.0074, 0.014, 20), steelMat);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.001, -0.228);
    gun.add(barrel);

    // Batch the static pistol details (serrations, pins, sights) by finish.
    gun.updateMatrixWorld(true);
    const batches = new Map<THREE.Material, THREE.BufferGeometry[]>();
    gun.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj === stipple) return;
      const list = batches.get(obj.material) ?? [];
      const geo = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry;
      list.push(geo.applyMatrix4(obj.matrixWorld));
      batches.set(obj.material, list);
    });
    gun.attach(stipple);
    gun.clear();
    gun.add(stipple);
    for (const [mat, parts] of batches) {
      const geometry = mergeGeometries(parts);
      if (!geometry) throw new Error('Incompatible pistol geometry');
      gun.add(new THREE.Mesh(geometry, mat));
    }
    gun.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
      }
    });

    this.sidearmGroup.clear();
    this.sidearmGroup.add(gun);
  }

  public getMuzzle(out: THREE.Vector3): THREE.Vector3 {
    return this.grip.muzzle.getWorldPosition(out);
  }

  public setWeapon(weapon: WeaponId): void {
    this.swap = weapon === this.currentWeapon ? 0 : 1;
    this.flashTimer = this.recoilOffsetZ = this.recoilRotX = 0;
    this.currentWeapon = weapon;
    this.rifleGroup.visible = weapon === 'rifle';
    this.sidearmGroup.visible = weapon === 'sidearm';
    this.grip.pose(weapon, false, 0);
    this.muzzleFlash.position.copy(this.grip.muzzle.position);
    this.flashLight.position.copy(this.grip.muzzle.position);
  }

  public triggerFire(): void {
    this.fireAge = 0;
    const impulse = (this.currentWeapon === 'rifle' ? 1 : 1.28) * (1 - 0.52 * this.adsBlend);
    this.recoilOffsetZ = 0.041 * impulse;
    this.recoilRotX = 0.068 * impulse;
    this.flashTimer = 0.05;
    this.muzzleFlash.rotation.z = Math.random() * Math.PI * 2;
    const randomScale = 0.9 + Math.random() * 0.3;
    this.muzzleFlash.scale.setScalar(randomScale);
  }

  public update(
    dt: number,
    speed: number,
    ads: boolean,
    reloading: boolean,
    yaw: number,
    pitch: number,
    vy: number
  ): void {
    const damp = THREE.MathUtils.damp;
    this.grip.pose(this.currentWeapon, reloading, dt);
    this.adsBlend = damp(this.adsBlend, ads && !reloading ? 1 : 0, 19, dt);
    this.moveBlend = damp(this.moveBlend, Math.min(1, speed / 5.8), 12, dt);
    this.swap *= Math.exp(-14 * dt);
    this.recoilOffsetZ *= Math.exp(-20 * dt);
    this.recoilRotX *= Math.exp(-17 * dt);
    this.fireAge += dt;
    const sprinting = speed > 6.4 && !reloading && !ads && this.fireAge > 0.19;
    this.sprintBlend = damp(this.sprintBlend, sprinting ? 1 : 0, 14, dt);

    const limit = THREE.MathUtils.clamp;
    this.swayX = damp(this.swayX, limit((yaw - this.previousYaw) / dt, -4, 4) * 0.005, 13, dt);
    this.swayY = damp(this.swayY, limit((pitch - this.previousPitch) / dt, -3, 3) * 0.005, 13, dt);
    this.previousYaw = yaw;
    this.previousPitch = pitch;
    this.lift = damp(this.lift, limit(-vy * 0.004, -0.025, 0.026), 14, dt);

    if (this.flashTimer > 0) {
      this.flashTimer -= dt;
      this.muzzleFlash.visible = true;
      this.muzzleFlash.rotation.z += dt * 32;
      this.flashLight.intensity = Math.max(0, this.flashTimer / 0.05) * 0.38;
    } else {
      this.muzzleFlash.visible = false;
      this.flashLight.intensity = 0;
    }

    this.bobTime += dt * (1.9 + this.moveBlend * 6.6 + this.sprintBlend * 3.5);
    const steady = 1 - this.adsBlend * 0.93;
    const amplitude = (0.0017 + 0.006 * this.moveBlend) * steady;
    const bobX = Math.cos(this.bobTime) * amplitude;
    const bobY = Math.sin(2 * this.bobTime) * amplitude * 0.64;
    const pose = POSES[this.currentWeapon];
    const mix = THREE.MathUtils.lerp;
    const reload = this.grip.reload;
    this.gunRig.position.set(
      mix(pose.hipX, pose.adsX, this.adsBlend) + bobX + this.swayX * steady - 0.045 * reload,
      mix(pose.hipY, pose.adsY, this.adsBlend) +
        bobY +
        (this.lift - this.swayY) * steady -
        0.035 * reload -
        0.044 * this.sprintBlend -
        0.092 * this.swap,
      mix(pose.hipZ, pose.adsZ, this.adsBlend) + this.recoilOffsetZ - 0.025 * reload
    );
    this.gunRig.rotation.set(
      this.recoilRotX + 0.21 * reload - 0.14 * this.sprintBlend - 0.33 * this.swap,
      mix(pose.hipYaw, pose.adsYaw, this.adsBlend) + 0.21 * this.sprintBlend + 0.16 * reload,
      0.54 * reload - 0.035 * steady + this.swayX * steady - 0.18 * this.sprintBlend,
      'YXZ'
    );
    aimSleeve(this.supportArm, this.leftElbow, this.grip.getWrist(true, this.wrist));
    aimSleeve(this.triggerArm, this.rightElbow, this.grip.getWrist(false, this.wrist));
  }
}

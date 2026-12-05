import * as THREE from 'three';
import { TEAMS, type TeamId, type WeaponId } from '@wobble/shared';
import { modelCache } from '../assets/ModelCache.js';

export class CharacterModel {
  public readonly root = new THREE.Group();
  public mixer: THREE.AnimationMixer | null = null;
  public actions: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
  } = {};
  public activeAction: THREE.AnimationAction | null = null;

  public rightHandBone: THREE.Object3D | null = null;
  public rightArmBone: THREE.Object3D | null = null;
  public leftArmBone: THREE.Object3D | null = null;

  private soldierMesh: THREE.Object3D | null = null;
  private fallbackGroup = new THREE.Group();
  private nameSprite: THREE.Sprite | null = null;
  private weaponProp: THREE.Object3D | null = null;

  constructor(team: TeamId, playerName?: string) {
    const teamCfg = TEAMS[team];
    this.buildFallbackSilhouette(teamCfg.hex);
    this.root.add(this.fallbackGroup);

    if (playerName) {
      this.setNameTag(playerName, teamCfg.badge, teamCfg.hex);
    }

    void this.loadTeamCharacter(team, teamCfg.hex);
  }

  private buildFallbackSilhouette(colorHex: string): void {
    const mat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.7 });
    const accent = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.5 });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.9, 6, 12), mat);
    body.position.y = 0.85;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), accent);
    head.position.y = 1.62;
    this.fallbackGroup.add(body, head);
  }

  private async loadTeamCharacter(team: TeamId, teamHex: string): Promise<void> {
    try {
      const gltf = await modelCache.loadSoldier();
      const model = modelCache.cloneSkinned(gltf.scene);
      model.scale.setScalar(1.0);
      model.rotation.y = 0;

      model.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          m.castShadow = true;
          m.receiveShadow = true;
          // Give Foundry (Bravo) a distinct dark Spec-Ops Charcoal/Crimson tactical uniform
          if (team === 'bravo' && m.material) {
            const cloned = (m.material as THREE.MeshStandardMaterial).clone();
            cloned.color.multiply(new THREE.Color(0x553028));
            m.material = cloned;
          }
        }
        const n = obj.name.toLowerCase();
        if (n.includes('righthand') && !this.rightHandBone) this.rightHandBone = obj;
        if (n.includes('rightarm') && !n.includes('fore') && !this.rightArmBone) this.rightArmBone = obj;
        if (n.includes('leftarm') && !n.includes('fore') && !this.leftArmBone) this.leftArmBone = obj;
      });

      const tagMesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.26, 0.08, 0.28),
        new THREE.MeshStandardMaterial({ color: teamHex, roughness: 0.4 })
      );
      tagMesh.position.set(0, 1.32, 0);
      model.add(tagMesh);

      this.mixer = new THREE.AnimationMixer(model);
      for (const clip of gltf.animations) {
        const lower = clip.name.toLowerCase();
        if (lower === 'idle' || lower.includes('idle')) this.actions.idle = this.mixer.clipAction(clip);
        else if (lower === 'walk' || lower.includes('walk')) this.actions.walk = this.mixer.clipAction(clip);
        else if (lower === 'run' || lower.includes('run')) this.actions.run = this.mixer.clipAction(clip);
      }

      if (this.actions.idle) {
        this.actions.idle.play();
        this.activeAction = this.actions.idle;
      }

      this.fallbackGroup.visible = false;
      this.soldierMesh = model;
      this.root.add(model);
      this.setWeapon('rifle');
    } catch {
      // Keep fallback silhouette if asset fails to load
    }
  }

  private static sharedRifleGeo = new THREE.BoxGeometry(6, 10, 68);
  private static sharedPistolGeo = new THREE.BoxGeometry(4, 7, 28);
  private static sharedGunMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.6 });

  public setWeapon(weapon: WeaponId): void {
    if (!this.soldierMesh) return;
    if (this.weaponProp) {
      this.weaponProp.parent?.remove(this.weaponProp);
      this.weaponProp = null;
    }

    // Use lightweight shared low-poly tactical prop on 3rd-person soldiers so 10-20 soldiers run at 60 FPS
    const geo = weapon === 'rifle' ? CharacterModel.sharedRifleGeo : CharacterModel.sharedPistolGeo;
    const gun = new THREE.Mesh(geo, CharacterModel.sharedGunMat);
    if (this.rightHandBone) {
      gun.position.set(0, 10, 18);
      gun.rotation.set(Math.PI / 2, Math.PI, -Math.PI / 2);
      this.rightHandBone.add(gun);
    } else {
      gun.scale.setScalar(0.01);
      gun.position.set(0.18, 1.18, -0.35);
      this.root.add(gun);
    }
    this.weaponProp = gun;
  }

  public setNameTag(name: string, badge: string, colorHex: string): void {
    if (this.nameSprite) this.root.remove(this.nameSprite);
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
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
    this.nameSprite = new THREE.Sprite(mat);
    this.nameSprite.scale.set(1.6, 0.36, 1);
    this.nameSprite.position.set(0, 2.08, 0);
    this.root.add(this.nameSprite);
  }
}

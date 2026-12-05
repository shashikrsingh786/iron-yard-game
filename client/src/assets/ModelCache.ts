import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

const loader = new GLTFLoader();

class ModelCache {
  private soldierPromise: Promise<GLTF> | null = null;
  private riflePromise: Promise<GLTF> | null = null;
  private sidearmPromise: Promise<GLTF> | null = null;

  public loadSoldier(): Promise<GLTF> {
    if (!this.soldierPromise) {
      this.soldierPromise = loader.loadAsync('/assets/models/Soldier.glb');
    }
    return this.soldierPromise;
  }

  public loadRifle(): Promise<GLTF> {
    if (!this.riflePromise) {
      this.riflePromise = loader.loadAsync('/assets/models/Rifle.glb');
    }
    return this.riflePromise;
  }

  public loadSidearm(): Promise<GLTF> {
    if (!this.sidearmPromise) {
      this.sidearmPromise = loader.loadAsync('/assets/models/Sidearm.glb');
    }
    return this.sidearmPromise;
  }

  public cloneSkinned(scene: THREE.Object3D): THREE.Object3D {
    return SkeletonUtils.clone(scene);
  }
}

export const modelCache = new ModelCache();

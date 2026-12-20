import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const loader = new GLTFLoader();

// Bake the source hierarchy once. Both views use metres, with the barrel
// pointing down -Z. Batch by finish, keeping the moving magazine separate.
async function buildRifle(): Promise<THREE.Group> {
  const { scene } = await loader.loadAsync('/assets/models/Rifle.glb');
  const box = new THREE.Box3().setFromObject(scene);
  const scale = 0.9 / box.getSize(new THREE.Vector3()).z;
  scene.position.sub(box.getCenter(new THREE.Vector3()));
  const frame = new THREE.Group();
  frame.add(scene);
  frame.rotation.y = Math.PI;
  frame.scale.setScalar(scale);
  frame.updateMatrixWorld(true);
  const rifle = new THREE.Group();
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  frame.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geometry = obj.geometry.clone().applyMatrix4(obj.matrixWorld);
    if (obj.name === 'Mag_Big_Metal_0') {
      const magazine = new THREE.Mesh(geometry, obj.material);
      magazine.name = 'magazine';
      rifle.add(magazine);
      return;
    }
    const geometries = parts.get(obj.material) ?? [];
    geometries.push(geometry);
    parts.set(obj.material, geometries);
  });
  for (const [material, geometries] of parts) {
    const merged = mergeGeometries(geometries);
    if (!merged) throw new Error('Incompatible rifle geometry');
    rifle.add(new THREE.Mesh(merged, material));
  }
  return rifle;
}

let pending: Promise<THREE.Group> | undefined;

export const modelCache = {
  loadRifle(): Promise<THREE.Group> {
    return (pending ??= buildRifle().catch((err) => {
      pending = undefined;
      throw err;
    }));
  }
};

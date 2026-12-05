import * as THREE from 'three';

export function setupLighting(scene: THREE.Scene): { sun: THREE.DirectionalLight } {
  // Bright sky/ground bounce for cheerful party-game look
  const hemi = new THREE.HemisphereLight(0xdff5ff, 0x8ecae6, 1.05);
  hemi.position.set(0, 40, 0);
  scene.add(hemi);

  // Main warm sun with soft shadows
  const sun = new THREE.DirectionalLight(0xfff6e5, 1.45);
  sun.position.set(22, 34, 18);
  sun.castShadow = true;
  sun.shadow.mapSize.width = 2048;
  sun.shadow.mapSize.height = 2048;
  sun.shadow.camera.near = 5;
  sun.shadow.camera.far = 95;
  const d = 28;
  sun.shadow.camera.left = -d;
  sun.shadow.camera.right = d;
  sun.shadow.camera.top = d;
  sun.shadow.camera.bottom = -d;
  sun.shadow.bias = -0.0005;
  sun.shadow.radius = 3;
  scene.add(sun);

  // Subtle cool rim light from opposite side for character pop
  const rim = new THREE.DirectionalLight(0x74c0fc, 0.45);
  rim.position.set(-20, 14, -22);
  scene.add(rim);

  return { sun };
}

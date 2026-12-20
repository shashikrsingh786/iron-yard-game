import * as THREE from 'three';

const MAX_DEBRIS = 90;

export class WorldEnvironment {
  private readonly debris = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.058, 0.031, 0.042),
    new THREE.MeshBasicMaterial(),
    MAX_DEBRIS
  );
  private readonly particles = Array.from({ length: MAX_DEBRIS }, () => ({
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    color: new THREE.Color(),
    life: 0,
    maxLife: 0,
    size: 0
  }));
  private readonly transform = new THREE.Object3D();
  private cursor = 0;

  private shadows?: THREE.InstancedMesh;

  // A single draw for the soft contact patches on mobile, without a shadow pass.
  beginShadows(): void {
    if (this.shadows) this.shadows.count = 0;
  }

  addShadow(feet: THREE.Vector3, crouching: boolean): void {
    if (!this.shadows) {
      const size = 32;
      const pixels = new Uint8Array(size * size * 4);
      for (let i = 0; i < size * size; i++) {
        const x = (((i % size) + 0.5) / size) * 2 - 1;
        const y = ((Math.floor(i / size) + 0.5) / size) * 2 - 1;
        pixels[i * 4 + 3] = Math.round(124 * Math.max(0, 1 - x * x - y * y) ** 2);
      }
      const texture = new THREE.DataTexture(pixels, size, size);
      texture.magFilter = texture.minFilter = THREE.LinearFilter;
      texture.needsUpdate = true;
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1
      });
      const plane = new THREE.PlaneGeometry(1.2, 0.86).rotateX(-Math.PI / 2);
      this.shadows = new THREE.InstancedMesh(plane, material, 20);
      this.shadows.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.shadows.frustumCulled = false;
      this.shadows.count = 0;
      this.scene.add(this.shadows);
    }
    const shadows = this.shadows;
    if (shadows.count >= shadows.instanceMatrix.count) return;
    this.transform.rotation.set(0, 0, 0);
    this.transform.position.copy(feet);
    this.transform.position.y += 0.012;
    this.transform.scale.setScalar(crouching ? 1.16 : 1);
    this.transform.updateMatrix();
    shadows.setMatrixAt(shadows.count++, this.transform.matrix);
  }

  constructor(private scene: THREE.Scene) {
    this.createSky();
    this.createDistantIndustrialHorizon();
    this.debris.count = 0;
    this.debris.visible = false;
    this.debris.frustumCulled = false;
    this.debris.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.scene.add(this.debris);
  }

  private createSky(): void {
    this.scene.fog = new THREE.FogExp2(0xcbd5e1, 0.0075);
    const skyGeo = new THREE.SphereGeometry(220, 20, 14);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x4776a8) },
        horizonColor: { value: new THREE.Color(0xcbd5e1) }
      },
      vertexShader: `
        varying vec3 vWorldPosition;
        void main() {
          vec4 worldPosition = modelMatrix * vec4(position, 1.0);
          vWorldPosition = worldPosition.xyz;
          gl_Position = projectionMatrix * viewMatrix * worldPosition;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        varying vec3 vWorldPosition;
        void main() {
          vec3 viewDir = normalize(vWorldPosition - cameraPosition);
          float h = max(viewDir.y, 0.0);
          float sun = max(dot(viewDir, normalize(vec3(28.0,42.0,-24.0))), 0.0);
          vec3 sky = mix(horizonColor, topColor, pow(h, 0.55));
          sky += vec3(1.0, 0.86, 0.66) * (0.38*pow(sun,18.0) + 1.6*smoothstep(0.99976,0.9999,sun));
          gl_FragColor = vec4(sky, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    sky.renderOrder = 100;
    this.scene.add(sky);
  }

  private createDistantIndustrialHorizon(): void {
    // Grounded outer terrain + distant factory silhouettes outside the perimeter wall
    const outerGround = new THREE.Mesh(
      new THREE.PlaneGeometry(360, 360),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.95 })
    );
    outerGround.rotation.x = -Math.PI / 2;
    outerGround.position.y = -0.55;
    this.scene.add(outerGround);

    const silMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.9 });
    const silhouettes: Array<[number, number, number, number, number]> = [
      [-65, -50, 18, 14, 16],
      [68, -52, 22, 18, 14],
      [-70, 48, 20, 12, 18],
      [66, 50, 16, 20, 14],
      [0, -72, 26, 15, 12]
    ];
    for (const [x, z, w, h, d] of silhouettes) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), silMat);
      m.position.set(x, h / 2 - 0.5, z);
      this.scene.add(m);
    }
  }

  public spawnImpact(x: number, y: number, z: number, colorHex: number, count = 6): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.cursor];
      this.cursor = (this.cursor + 1) % MAX_DEBRIS;
      p.position.set(x, y, z);
      p.velocity.set((Math.random() - 0.5) * 5, Math.random() * 4 + 1, (Math.random() - 0.5) * 5);
      p.color.setHex(colorHex).multiplyScalar(0.66 + Math.random() * 0.5);
      p.life = p.maxLife = 0.22 + Math.random() * 0.18;
      p.size = 0.7 + Math.random() * 0.8;
    }
    this.debris.visible = true;
  }

  public update(dt: number): void {
    if (this.shadows) {
      this.shadows.visible = this.shadows.count > 0;
      if (this.shadows.visible) this.shadows.instanceMatrix.needsUpdate = true;
    }
    if (!this.debris.visible) return;
    let count = 0;
    for (const p of this.particles) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      p.velocity.y -= 14 * dt;
      p.position.addScaledVector(p.velocity, dt);
      this.transform.position.copy(p.position);
      this.transform.rotation.set(p.life * 14, p.velocity.x, p.life * 21);
      this.transform.scale.setScalar((p.size * p.life) / p.maxLife);
      this.transform.updateMatrix();
      this.debris.setMatrixAt(count, this.transform.matrix);
      this.debris.setColorAt(count++, p.color);
    }
    this.debris.count = count;
    this.debris.visible = count > 0;
    this.debris.instanceMatrix.needsUpdate = true;
    if (this.debris.instanceColor) this.debris.instanceColor.needsUpdate = true;
  }
}

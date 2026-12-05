import * as THREE from 'three';

interface Particle {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale0: number;
}

export class WorldEnvironment {
  private particles: Particle[] = [];
  private particlePool: THREE.Mesh[] = [];
  private particleGeo = new THREE.BoxGeometry(0.08, 0.08, 0.08);

  constructor(private scene: THREE.Scene) {
    this.createSky();
    this.createDistantIndustrialHorizon();
    this.initParticlePool();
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
          float h = clamp(normalize(vWorldPosition).y, 0.0, 1.0);
          gl_FragColor = vec4(mix(horizonColor, topColor, pow(h, 0.65)), 1.0);
        }
      `
    });
    this.scene.add(new THREE.Mesh(skyGeo, skyMat));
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

  private initParticlePool(): void {
    for (let i = 0; i < 90; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 1 });
      const mesh = new THREE.Mesh(this.particleGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.particlePool.push(mesh);
    }
  }

  public spawnImpact(x: number, y: number, z: number, colorHex: number, count = 6): void {
    for (let i = 0; i < count; i++) {
      const mesh = this.particlePool.pop();
      if (!mesh) break;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.color.setHex(colorHex);
      mat.opacity = 1;
      mesh.position.set(x, y, z);
      const scale0 = 0.7 + Math.random() * 0.8;
      mesh.scale.setScalar(scale0);
      mesh.visible = true;

      this.particles.push({
        mesh,
        vx: (Math.random() - 0.5) * 5,
        vy: Math.random() * 4 + 1,
        vz: (Math.random() - 0.5) * 5,
        life: 0,
        maxLife: 0.22 + Math.random() * 0.18,
        scale0
      });
    }
  }

  public update(dt: number): void {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.mesh.visible = false;
        this.particlePool.push(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 14 * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      const t = 1 - p.life / p.maxLife;
      p.mesh.scale.setScalar(p.scale0 * t);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = t;
    }
  }
}

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { FOUNDRY_TARGET_SIZE } from '@wobble/shared';
import { loadFoundryBuffer } from '../game/mapCollision.js';

const TRACER_POOL_SIZE = 40;
const TRACER_LIFE_SEC = 0.075;

export class MapBuilder {
  private readonly positions = new THREE.BufferAttribute(new Float32Array(TRACER_POOL_SIZE * 6), 3);
  private readonly colors = new THREE.BufferAttribute(new Float32Array(TRACER_POOL_SIZE * 8), 4);
  private readonly life = new Float32Array(TRACER_POOL_SIZE);
  private readonly color = new THREE.Color();
  private readonly tracers: THREE.LineSegments;
  private tracerCursor = 0;
  private loader = new GLTFLoader();

  constructor(
    private scene: THREE.Scene,
    private anisotropy = 1
  ) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.positions.setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('color', this.colors.setUsage(THREE.DynamicDrawUsage));
    const material = new THREE.LineBasicMaterial({
      transparent: true,
      vertexColors: true,
      depthWrite: false
    });
    this.tracers = new THREE.LineSegments(geometry, material);
    this.tracers.frustumCulled = false;
    this.tracers.visible = false;
    this.scene.add(this.tracers);
    void this.ensureReady().catch((err) => console.warn('Arena preload failed', err));
  }

  private pending: Promise<void> | null = null;

  public ensureReady(): Promise<void> {
    return (this.pending ??= this.loadFoundryEnvironment().catch((err) => {
      this.pending = null;
      throw err;
    }));
  }

  private createStreamsBannerMaterial(): THREE.MeshBasicMaterial {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d')!;

    const drawPoster = (logo?: HTMLImageElement) => {
      ctx.clearRect(0, 0, 512, 1024);

      // Pointed hanging pennant shape
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(512, 0);
      ctx.lineTo(512, 920);
      ctx.lineTo(256, 1024);
      ctx.lineTo(0, 920);
      ctx.closePath();
      ctx.clip();

      // Dark charcoal upper background
      ctx.fillStyle = '#141820';
      ctx.fillRect(0, 0, 512, 1024);

      // Subtle diagonal stripe texture
      ctx.fillStyle = 'rgba(255,255,255,0.03)';
      for (let i = -512; i < 1024; i += 28) {
        ctx.fillRect(0, i, 512, 10);
      }

      // White jagged/angled mid-slash
      ctx.fillStyle = '#f1f5f9';
      ctx.beginPath();
      ctx.moveTo(0, 560);
      ctx.lineTo(512, 470);
      ctx.lineTo(512, 740);
      ctx.lineTo(0, 820);
      ctx.closePath();
      ctx.fill();

      // Crimson red bottom chevron
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.moveTo(0, 770);
      ctx.lineTo(512, 690);
      ctx.lineTo(512, 1024);
      ctx.lineTo(0, 1024);
      ctx.closePath();
      ctx.fill();

      // STREAMS logo at top on clean light pill or direct high-contrast badge
      if (logo) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.fillRect(28, 36, 456, 118);
        ctx.drawImage(logo, 42, 48, 428, 94);
      } else {
        ctx.fillStyle = '#38bdf8';
        ctx.font = '900 58px Impact, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('STREAMS', 256, 110);
      }

      // Angled bold orange/red headline
      ctx.save();
      ctx.translate(256, 330);
      ctx.rotate(-0.12);
      ctx.font = '900 72px Impact, "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#000000';
      ctx.strokeText('IRON YARD', 0, 0);
      ctx.fillStyle = '#f97316';
      ctx.fillText('IRON YARD', 0, 0);
      ctx.restore();

      // Angled celebration text on white slash
      ctx.save();
      ctx.translate(256, 625);
      ctx.rotate(-0.12);
      ctx.font = '900 56px Impact, "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 8;
      ctx.strokeStyle = '#111827';
      ctx.strokeText('CELEBRATION', 0, 0);
      ctx.fillStyle = '#ea580c';
      ctx.fillText('CELEBRATION', 0, 0);
      ctx.restore();

      // Bottom white callout
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 38px Impact, "Arial Black", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('YOU ARE', 256, 855);
      ctx.fillText('THE BEST!', 256, 902);
      ctx.restore();
    };

    drawPoster();
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;

    const img = new Image();
    img.onload = () => {
      drawPoster(img);
      tex.needsUpdate = true;
    };
    img.src = '/assets/images/streams_logo.png';

    return new THREE.MeshBasicMaterial({
      map: tex,
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      side: THREE.DoubleSide
    });
  }

  private placeSprayOnWall(
    mapMesh: THREE.Object3D,
    mat: THREE.MeshBasicMaterial,
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    width = 5.4,
    height = 1.35
  ): void {
    const raycaster = new THREE.Raycaster(origin, dir.clone().normalize(), 0.5, 35);
    const hits = raycaster.intersectObject(mapMesh, true);
    for (const hit of hits) {
      if (!hit.face) continue;
      const worldNormal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      // Only place on vertical-ish walls (not floors or ceilings)
      if (Math.abs(worldNormal.y) > 0.35) continue;

      const decal = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
      decal.position.copy(hit.point).addScaledVector(worldNormal, 0.06);
      decal.lookAt(decal.position.clone().add(worldNormal));
      this.scene.add(decal);
      break;
    }
  }

  private async loadFoundryEnvironment(): Promise<void> {
    const buf = await loadFoundryBuffer();
    const gltf = await this.loader.parseAsync(buf.slice(0), '/assets/models/');
    const mapMesh = gltf.scene;
    mapMesh.scale.set(1, 1, 1);
    mapMesh.position.set(0, 0, 0);
    mapMesh.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(mapMesh);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = FOUNDRY_TARGET_SIZE / Math.max(size.x, size.z, 1);
    mapMesh.scale.setScalar(scale);
    mapMesh.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    mapMesh.updateMatrixWorld(true);

    mapMesh.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const m = child as THREE.Mesh;
        m.castShadow = false;
        m.receiveShadow = true;
        const materials = Array.isArray(m.material) ? m.material : [m.material];
        for (const material of materials) {
          material.side = THREE.DoubleSide;
          const map = (material as THREE.MeshStandardMaterial).map;
          if (map) map.anisotropy = this.anisotropy;
        }
      }
    });

    this.scene.add(mapMesh);

    try {
      // Vertical hanging STREAMS celebration banners on prominent arena walls
      const bannerMat = this.createStreamsBannerMaterial();
      this.placeSprayOnWall(
        mapMesh,
        bannerMat,
        new THREE.Vector3(-4, 6.2, 16),
        new THREE.Vector3(1, 0, 0),
        2.3,
        4.6
      );
      this.placeSprayOnWall(
        mapMesh,
        bannerMat,
        new THREE.Vector3(0, 6.2, 10),
        new THREE.Vector3(0, 0, -1),
        2.3,
        4.6
      );
      this.placeSprayOnWall(
        mapMesh,
        bannerMat,
        new THREE.Vector3(4, 6.2, -14),
        new THREE.Vector3(-1, 0, 0),
        2.3,
        4.6
      );
    } catch (err) {
      console.error('Unable to decorate arena:', err);
    }
  }

  public spawnTracer(
    from: [number, number, number],
    to: [number, number, number],
    colorHex = 0xfef08a
  ): void {
    const slot = this.tracerCursor;
    this.tracerCursor = (slot + 1) % TRACER_POOL_SIZE;
    this.life[slot] = TRACER_LIFE_SEC;
    const vertex = slot * 2;
    this.positions.setXYZ(vertex, ...from);
    this.positions.setXYZ(vertex + 1, ...to);
    const c = this.color.setHex(colorHex);
    this.colors.setXYZW(vertex, c.r, c.g, c.b, 0.26);
    this.colors.setXYZW(vertex + 1, c.r, c.g, c.b, 0.92);
    this.positions.needsUpdate = this.colors.needsUpdate = true;
    this.tracers.visible = true;
  }

  public update(dt: number): void {
    if (!this.tracers.visible) return;
    let active = false;
    for (let i = 0; i < this.life.length; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] = Math.max(0, this.life[i] - dt);
      const fade = this.life[i] / TRACER_LIFE_SEC;
      this.colors.setW(i * 2, 0.26 * fade);
      this.colors.setW(i * 2 + 1, 0.92 * fade);
      if (fade > 0) active = true;
    }
    this.tracers.visible = active;
    this.colors.needsUpdate = true;
  }
}

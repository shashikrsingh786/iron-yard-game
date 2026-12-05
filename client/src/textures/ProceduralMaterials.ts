import * as THREE from 'three';
import type { SurfaceMaterial } from '@wobble/shared';

function makeNoiseTexture(
  baseHex: string,
  speckleHex: string,
  gridLines = false,
  corrugated = false
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle surface grain
  ctx.fillStyle = speckleHex;
  for (let i = 0; i < 900; i++) {
    const x = (i * 73) % 256;
    const y = (i * 137) % 256;
    ctx.globalAlpha = (i % 5) * 0.03 + 0.04;
    ctx.fillRect(x, y, 2 + (i % 3), 2 + (i % 2));
  }
  ctx.globalAlpha = 1;

  if (gridLines) {
    ctx.strokeStyle = 'rgba(0,0,0,0.18)';
    ctx.lineWidth = 2;
    for (let p = 0; p < 256; p += 64) {
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, 256);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(256, p);
      ctx.stroke();
    }
  }

  if (corrugated) {
    for (let x = 0; x < 256; x += 16) {
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      ctx.fillRect(x, 0, 6, 256);
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(x + 6, 0, 3, 256);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class MaterialLibrary {
  private cache = new Map<string, THREE.MeshStandardMaterial>();
  private concreteTex = makeNoiseTexture('#ffffff', '#000000', true, false);
  private metalTex = makeNoiseTexture('#ffffff', '#111827', false, true);
  private asphaltTex = makeNoiseTexture('#ffffff', '#1f2937', false, false);
  private crateTex = makeNoiseTexture('#ffffff', '#451a03', true, false);

  public getMaterial(surface: SurfaceMaterial, colorHex: string, repeatX = 1, repeatY = 1): THREE.MeshStandardMaterial {
    const key = `${surface}:${colorHex}:${repeatX}:${repeatY}`;
    const existing = this.cache.get(key);
    if (existing) return existing;

    let baseTex = this.concreteTex;
    let roughness = 0.85;
    let metalness = 0.08;

    if (surface === 'metal') {
      baseTex = this.metalTex;
      roughness = 0.45;
      metalness = 0.55;
    } else if (surface === 'asphalt') {
      baseTex = this.asphaltTex;
      roughness = 0.92;
      metalness = 0.04;
    } else if (surface === 'crate') {
      baseTex = this.crateTex;
      roughness = 0.78;
      metalness = 0.1;
    } else if (surface === 'glass') {
      roughness = 0.15;
      metalness = 0.1;
    }

    const tex = baseTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(Math.max(1, Math.round(repeatX)), Math.max(1, Math.round(repeatY)));

    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      map: tex,
      roughness,
      metalness,
      transparent: surface === 'glass',
      opacity: surface === 'glass' ? 0.55 : 1.0
    });
    this.cache.set(key, mat);
    return mat;
  }

  public createSignMaterial(text: string, bgHex = '#f59e0b', fgHex = '#111827'): THREE.MeshBasicMaterial {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = fgHex;
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, 496, 112);
    ctx.fillStyle = fgHex;
    ctx.font = '800 44px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 66);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: tex });
  }
}

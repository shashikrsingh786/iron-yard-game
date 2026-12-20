import * as THREE from 'three';
import { TEAMS, type TeamId } from '@wobble/shared';

// Rigid armour sections are authored in joint space. Each vertex has exactly
// one influence so a whole operator takes one draw call, even when crouched.
export const joints = [
  'pelvis',
  'vest',
  'helmet',
  'leftThigh',
  'leftShin',
  'leftBoot',
  'leftSleeve',
  'leftCuff',
  'rightThigh',
  'rightShin',
  'rightBoot',
  'rightSleeve',
  'rightCuff'
] as const;
export type Joint = (typeof joints)[number];
const geometryCache = new Map<string, THREE.BufferGeometry>();
const sole = 0x15191e,
  rubber = 0x22282d,
  webbing = 0x30383c,
  trim = 0x89928f;
export const fabric = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.79 });

/** Chamfered cross sections with tapered ends. Axis is up on the torso,
 * and points from the proximal joint to the distal joint on limbs. */
class Panels {
  private xyz: number[] = [];
  private rgb: number[] = [];
  private bones: number[] = [];
  joint: Joint = 'pelvis';

  plate(
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    taper = 1,
    bevel = 0.14,
    rake = 0
  ): void {
    const c = new THREE.Color(color);
    const index = joints.indexOf(this.joint);
    const ring = [
      [-0.64, -1],
      [0.64, -1],
      [1, -0.64],
      [1, 0.64],
      [0.64, 1],
      [-0.64, 1],
      [-1, 0.64],
      [-1, -0.64]
    ];
    const point = (i: number, level: number, inset: number) => {
      const [u, v] = ring[i % 8];
      const k = (inset * (1 + level * (taper - 1))) / 2;
      return [x + u * w * k, y + (level - 0.5) * h, z + v * d * k + rake * (level - 0.5)];
    };
    const triangle = (a: number[], b: number[], e: number[]) => {
      this.xyz.push(...a, ...b, ...e);
      for (let i = 0; i < 3; i++) {
        this.rgb.push(c.r, c.g, c.b);
        this.bones.push(index, 0, 0, 0);
      }
    };
    const levels = [
      [0, 0.81],
      [bevel, 1],
      [1 - bevel, 1],
      [1, 0.81]
    ];
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 3; j++) {
        const [lo, a] = levels[j],
          [hi, b] = levels[j + 1];
        const p = point(i, lo, a),
          q = point(i + 1, lo, a);
        const r = point(i, hi, b),
          s = point(i + 1, hi, b);
        triangle(p, r, q);
        triangle(r, s, q);
      }
      triangle([x, y - h / 2, z - rake / 2], point(i, 0, 0.81), point(i + 1, 0, 0.81));
      triangle([x, y + h / 2, z + rake / 2], point(i + 1, 1, 0.81), point(i, 1, 0.81));
    }
  }

  finish(skinned = false): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.xyz, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.rgb, 3));
    geo.computeVertexNormals();
    if (skinned) {
      geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.bones, 4));
      geo.setAttribute(
        'skinWeight',
        new THREE.Float32BufferAttribute(
          this.bones.map((_, i) => (i % 4 === 0 ? 1 : 0)),
          4
        )
      );
    }
    return geo;
  }
}

function cached(key: string, build: (p: Panels) => void, skinned = false): THREE.BufferGeometry {
  let geo = geometryCache.get(key);
  if (!geo) {
    const panels = new Panels();
    build(panels);
    geo = panels.finish(skinned);
    geometryCache.set(key, geo);
  }
  return geo;
}

function sleeve(p: Panels, cloth: number): void {
  p.plate(cloth, 0, 0.42, 0, 0.156, 0.98, 0.15, 0.72);
  p.plate(rubber, 0, 0.51, 0, 0.145, 0.43, 0.141, 0.86);
  p.plate(webbing, 0, 0.52, 0, 0.15, 0.26, 0.146, 0.9);
  p.plate(sole, 0, 0.85, 0, 0.111, 0.34, 0.115, 0.81);
  p.plate(trim, 0, 0.742, 0, 0.114, 0.022, 0.116);
}

export function operatorGeometry(team: TeamId): THREE.BufferGeometry {
  return cached(
    team,
    (p) => {
      const alpha = team === 'alpha';
      const paint = new THREE.Color(TEAMS[team].hex).getHex();
      const cloth = alpha ? 0x495e70 : 0x81705a;
      const shell = alpha ? 0x849aa6 : 0xb49a72;
      const glass = alpha ? 0x66ddfa : 0xffb747;

      p.plate(cloth, 0, 0, 0, 0.35, 0.21, 0.235);
      p.plate(sole, 0, 0.065, 0, 0.394, 0.085, 0.26);
      p.plate(trim, 0, 0.069, -0.134, 0.09, 0.047, 0.015);
      p.joint = 'vest';
      p.plate(cloth, 0, 0.265, 0, 0.324, 0.5, 0.228, 1.29);
      p.plate(rubber, 0, 0.319, 0, 0.385, 0.368, 0.274, 1.12);
      p.plate(shell, 0, 0.369, -0.133, 0.318, 0.219, 0.073, 1.09);
      p.plate(webbing, 0, 0.36, -0.173, 0.177, 0.063, 0.012);
      p.plate(paint, 0, 0.36, -0.182, 0.119, 0.025, 0.009);
      p.plate(webbing, 0, 0.32, 0.161, 0.32, 0.355, 0.134);
      p.plate(shell, 0, 0.34, 0.216, 0.246, 0.222, 0.045);
      p.plate(paint, 0, 0.38, 0.244, 0.175, 0.034, 0.013);
      p.plate(rubber, 0, 0.53, 0, 0.178, 0.19, 0.165);
      for (let i = -1; i <= 1; i++) {
        p.plate(webbing, i * 0.097, 0.205, -0.147, 0.092, 0.173, 0.081);
        p.plate(cloth, i * 0.097, 0.25, -0.186, 0.086, 0.057, 0.015);
        p.plate(sole, i * 0.097, 0.204, -0.193, 0.023, 0.105, 0.009);
      }

      p.joint = 'helmet';
      p.plate(sole, 0, -0.024, 0, 0.218, 0.246, 0.236, 1.12);
      p.plate(shell, 0, 0.062, 0.009, 0.287, 0.166, 0.294, 0.88, 0.29);
      p.plate(paint, 0, 0.085, 0.012, 0.046, 0.147, 0.298, 0.88, 0.3);
      p.plate(rubber, 0, 0.015, -0.131, 0.272, 0.104, 0.082);
      p.plate(glass, 0, 0.012, -0.15, 0.246, 0.063, 0.069, 1.04);
      p.plate(0xfff8dc, 0, 0.027, -0.185, 0.144, 0.006, 0.005);
      p.plate(webbing, 0, -0.078, -0.117, 0.157, 0.118, 0.097, 1.22);
      for (let i = 0; i < 3; i++) p.plate(sole, 0, -0.055 - i * 0.019, -0.166, 0.083, 0.009, 0.012);
      for (const side of [-1, 1]) {
        const key = side < 0 ? 'left' : 'right';
        p.joint = 'helmet';
        p.plate(rubber, side * 0.131, -0.014, 0.008, 0.052, 0.135, 0.111);
        p.plate(paint, side * 0.156, -0.012, 0.008, 0.013, 0.074, 0.06);
        p.joint = 'vest';
        p.plate(webbing, side * 0.141, 0.442, -0.104, 0.063, 0.186, 0.098);
        p.joint = 'pelvis';
        p.plate(webbing, side * 0.185, 0.036, 0, 0.081, 0.149, 0.137);
        p.joint = `${key}Sleeve`;
        p.plate(cloth, 0, 0.51, 0, 0.161, 1.13, 0.17, 0.85);
        p.plate(shell, 0, 0.167, 0, 0.203, 0.52, 0.206, 0.91);
        p.plate(paint, 0, 0.399, 0, 0.189, 0.115, 0.191);
        p.plate(rubber, 0, 0.907, 0, 0.147, 0.39, 0.15);
        p.joint = `${key}Cuff`;
        sleeve(p, cloth);
        p.joint = `${key}Thigh`;
        p.plate(cloth, 0, 0.46, 0, 0.196, 1.1, 0.217, 0.78);
        p.plate(webbing, 0, 0.54, 0, 0.192, 0.15, 0.197);
        p.plate(rubber, side * 0.079, 0.515, 0, 0.06, 0.39, 0.135);
        p.joint = `${key}Shin`;
        p.plate(cloth, 0, 0.46, 0, 0.153, 1.12, 0.168, 0.74);
        p.plate(rubber, 0, 0.071, 0, 0.178, 0.38, 0.203, 0.88);
        p.plate(shell, 0, 0.076, -0.081, 0.132, 0.316, 0.07, 0.81);
        p.plate(sole, 0, 0.833, 0, 0.151, 0.42, 0.158);
        p.joint = `${key}Boot`;
        p.plate(rubber, 0, -0.014, -0.055, 0.157, 0.135, 0.271, 0.91);
        p.plate(sole, 0, -0.071, -0.055, 0.162, 0.038, 0.279);
        p.plate(webbing, 0, 0.01, -0.099, 0.142, 0.066, 0.127);
      }
    },
    true
  );
}

export function forearmGeometry(): THREE.BufferGeometry {
  return cached('sleeve', (p) => sleeve(p, 0x495e70));
}

export function gloveGeometry(left: boolean): THREE.BufferGeometry {
  return cached(left ? 'support' : 'trigger', (p) => {
    const sign = left ? -1 : 1;
    p.plate(rubber, sign * 0.029, 0, 0.007, 0.043, 0.094, 0.079);
    p.plate(webbing, sign * 0.047, 0.002, 0.013, 0.016, 0.071, 0.061);
    p.plate(sole, sign * 0.015, 0, 0.044, 0.069, 0.084, 0.046);
    // Separate bent fingers and padded knuckles wrap onto the front of the grip.
    for (let i = 0; i < 4; i++) {
      const y = 0.033 - i * 0.022;
      const reach = !left && !i ? 0.02 : 0;
      p.plate(0x394247, sign * 0.031, y, -0.023 - reach / 2, 0.03, 0.02, 0.044 + reach);
      p.plate(rubber, sign * 0.004, y, -0.039 - reach, 0.053, 0.019, 0.022);
      p.plate(sole, sign * 0.046, y, -0.016, 0.009, 0.016, 0.021);
    }
    p.plate(webbing, -sign * 0.021, 0.031, 0.019, 0.028, 0.028, 0.071, 1, 0.2, -0.018);
  });
}

export function pistolGeometry(): THREE.BufferGeometry {
  return cached('pistol', (p) => {
    p.plate(sole, 0, 0, -0.1, 0.039, 0.044, 0.255);
    p.plate(webbing, 0, 0.008, -0.1, 0.04, 0.022, 0.243);
    p.plate(rubber, 0, -0.075, 0.014, 0.039, 0.134, 0.054, 1, 0.1, -0.033);
    p.plate(rubber, 0, -0.027, -0.083, 0.035, 0.021, 0.187);
    p.plate(trim, 0, 0.026, -0.207, 0.008, 0.009, 0.016);
    p.plate(sole, 0, 0.028, 0, 0.026, 0.012, 0.018);
  });
}

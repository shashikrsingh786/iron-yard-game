import type { TeamId } from './constants.js';

export type SurfaceMaterial = 'concrete' | 'metal' | 'crate' | 'glass' | 'asphalt';

export interface MapBoxDef {
  id: string;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  material: SurfaceMaterial;
  color: string;
  zone: 'spawn' | 'yard' | 'hall' | 'service' | 'perimeter';
}

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

// Decommissioned Industrial Rail & Loading Yard (76m x 52m connected ground-level map)
// X axis: -38 (West / Alpha Spawn) to +38 (East / Bravo Spawn)
// Z axis: -26 (North / Loading Yard) to +26 (South / Service Lane), Center Z = -6..+6 (Processing Hall)
export const MAP_BOXES: MapBoxDef[] = [
  // Ground Slab
  { id: 'ground-yard', x: 0, y: -0.5, z: -16, w: 78, h: 1, d: 22, material: 'asphalt', color: '#47505a', zone: 'yard' },
  { id: 'ground-hall', x: 0, y: -0.5, z: 0, w: 78, h: 1, d: 14, material: 'concrete', color: '#6b7280', zone: 'hall' },
  { id: 'ground-service', x: 0, y: -0.5, z: 16, w: 78, h: 1, d: 20, material: 'asphalt', color: '#3f4750', zone: 'service' },

  // Perimeter Boundary Walls
  { id: 'wall-north', x: 0, y: 3, z: -26.5, w: 78, h: 6, d: 1, material: 'concrete', color: '#5c636a', zone: 'perimeter' },
  { id: 'wall-south', x: 0, y: 3, z: 25.5, w: 78, h: 6, d: 1, material: 'concrete', color: '#5c636a', zone: 'perimeter' },
  { id: 'wall-west', x: -38.5, y: 3, z: -0.5, w: 1, h: 6, d: 53, material: 'concrete', color: '#5c636a', zone: 'perimeter' },
  { id: 'wall-east', x: 38.5, y: 3, z: -0.5, w: 1, h: 6, d: 53, material: 'concrete', color: '#5c636a', zone: 'perimeter' },

  // Spawn Protection Blast Walls (prevent spawn-to-spawn sightlines, create 2+ exits per spawn)
  { id: 'alpha-spawn-wall-n', x: -29, y: 1.8, z: -13, w: 1.2, h: 3.6, d: 8, material: 'concrete', color: '#64748b', zone: 'spawn' },
  { id: 'alpha-spawn-wall-s', x: -29, y: 1.8, z: 11, w: 1.2, h: 3.6, d: 9, material: 'concrete', color: '#64748b', zone: 'spawn' },
  { id: 'alpha-spawn-center-bunker', x: -26, y: 1.2, z: -1, w: 2.2, h: 2.4, d: 6.5, material: 'metal', color: '#3b82f6', zone: 'spawn' },

  { id: 'bravo-spawn-wall-n', x: 29, y: 1.8, z: -13, w: 1.2, h: 3.6, d: 8, material: 'concrete', color: '#64748b', zone: 'spawn' },
  { id: 'bravo-spawn-wall-s', x: 29, y: 1.8, z: 11, w: 1.2, h: 3.6, d: 9, material: 'concrete', color: '#64748b', zone: 'spawn' },
  { id: 'bravo-spawn-center-bunker', x: 26, y: 1.2, z: -1, w: 2.2, h: 2.4, d: 6.5, material: 'metal', color: '#f97316', zone: 'spawn' },

  // ==========================================================
  // LANE 1: LOADING YARD (North, Z = -25 to -7, Outdoor)
  // ==========================================================
  { id: 'yard-container-w1', x: -17, y: 1.4, z: -17, w: 6.2, h: 2.8, d: 2.6, material: 'metal', color: '#b91c1c', zone: 'yard' },
  { id: 'yard-container-w2', x: -11, y: 1.4, z: -22, w: 2.6, h: 2.8, d: 6.0, material: 'metal', color: '#0369a1', zone: 'yard' },
  { id: 'yard-container-c1', x: -1.5, y: 1.4, z: -15.5, w: 6.4, h: 2.8, d: 2.6, material: 'metal', color: '#d97706', zone: 'yard' },
  { id: 'yard-container-c2', x: 4.5, y: 1.4, z: -21, w: 6.0, h: 2.8, d: 2.6, material: 'metal', color: '#15803d', zone: 'yard' },
  { id: 'yard-container-e1', x: 17, y: 1.4, z: -17, w: 6.2, h: 2.8, d: 2.6, material: 'metal', color: '#b91c1c', zone: 'yard' },
  { id: 'yard-container-e2', x: 11, y: 1.4, z: -22, w: 2.6, h: 2.8, d: 6.0, material: 'metal', color: '#0369a1', zone: 'yard' },
  // Hard cover barriers along yard
  { id: 'yard-barrier-1', x: -9, y: 0.65, z: -13, w: 3.0, h: 1.3, d: 0.8, material: 'concrete', color: '#9ca3af', zone: 'yard' },
  { id: 'yard-barrier-2', x: 9, y: 0.65, z: -13, w: 3.0, h: 1.3, d: 0.8, material: 'concrete', color: '#9ca3af', zone: 'yard' },
  { id: 'yard-crate-mid', x: 0, y: 0.75, z: -21, w: 1.8, h: 1.5, d: 1.8, material: 'crate', color: '#a16207', zone: 'yard' },

  // ==========================================================
  // LANE 2: PROCESSING HALL (Center, Z = -6.5 to +6.5, Indoor)
  // ==========================================================
  // North & South Hall Walls with multiple wide doorways (no single chokepoint)
  { id: 'hall-wall-nw', x: -14, y: 2.2, z: -6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },
  { id: 'hall-wall-nc', x: 0, y: 2.2, z: -6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },
  { id: 'hall-wall-ne', x: 14, y: 2.2, z: -6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },

  { id: 'hall-wall-sw', x: -14, y: 2.2, z: 6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },
  { id: 'hall-wall-sc', x: 0, y: 2.2, z: 6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },
  { id: 'hall-wall-se', x: 14, y: 2.2, z: 6.5, w: 8, h: 4.4, d: 0.8, material: 'concrete', color: '#52525b', zone: 'hall' },

  // Hall Roof (with skylight gap in middle for natural lighting)
  { id: 'hall-roof-w', x: -11, y: 4.7, z: 0, w: 16, h: 0.5, d: 13.8, material: 'metal', color: '#334155', zone: 'hall' },
  { id: 'hall-roof-e', x: 11, y: 4.7, z: 0, w: 16, h: 0.5, d: 13.8, material: 'metal', color: '#334155', zone: 'hall' },

  // Central Processing Machinery & Pillars (breaks cross-hall sightlines)
  { id: 'hall-press-center', x: 0, y: 1.35, z: 0, w: 3.4, h: 2.7, d: 3.2, material: 'metal', color: '#eab308', zone: 'hall' },
  { id: 'hall-machine-w', x: -10, y: 1.2, z: -1.8, w: 2.4, h: 2.4, d: 2.6, material: 'metal', color: '#475569', zone: 'hall' },
  { id: 'hall-machine-e', x: 10, y: 1.2, z: 1.8, w: 2.4, h: 2.4, d: 2.6, material: 'metal', color: '#475569', zone: 'hall' },
  { id: 'hall-crates-w', x: -5.5, y: 0.7, z: 2.6, w: 1.6, h: 1.4, d: 1.6, material: 'crate', color: '#b45309', zone: 'hall' },
  { id: 'hall-crates-e', x: 5.5, y: 0.7, z: -2.6, w: 1.6, h: 1.4, d: 1.6, material: 'crate', color: '#b45309', zone: 'hall' },

  // ==========================================================
  // LANE 3: SERVICE LANE (South, Z = +7 to +25, Flanking Route)
  // ==========================================================
  { id: 'svc-divider-w', x: -13, y: 1.6, z: 15, w: 2.0, h: 3.2, d: 7.5, material: 'concrete', color: '#6b7280', zone: 'service' },
  { id: 'svc-divider-e', x: 13, y: 1.6, z: 15, w: 2.0, h: 3.2, d: 7.5, material: 'concrete', color: '#6b7280', zone: 'service' },
  { id: 'svc-transformer-c', x: 0, y: 1.3, z: 17.5, w: 4.5, h: 2.6, d: 3.2, material: 'metal', color: '#0f766e', zone: 'service' },
  { id: 'svc-crate-w', x: -6.5, y: 0.75, z: 12.5, w: 2.0, h: 1.5, d: 2.0, material: 'crate', color: '#a16207', zone: 'service' },
  { id: 'svc-crate-e', x: 6.5, y: 0.75, z: 12.5, w: 2.0, h: 1.5, d: 2.0, material: 'crate', color: '#a16207', zone: 'service' },
  { id: 'svc-barrier-s', x: 0, y: 0.65, z: 22.5, w: 3.2, h: 1.3, d: 0.9, material: 'concrete', color: '#9ca3af', zone: 'service' }
];

export const FOUNDRY_TARGET_SIZE = 240;

// Verified against map_foundry.glb collision mesh via 3D flood-fill + 8-direction
// clearance checks (ankle/waist/head): every point is on the main floor (y ≈ 3.57),
// connected to the playable yard, spaced ≥ 2.8m apart, with ≥ 2.96m clear radius.
const ALPHA_SPAWNS: ReadonlyArray<readonly [number, number]> = [
  [-9, 17],
  [-9, 25],
  [14, 26],
  [-9, 14],
  [-12, 18],
  [-7, 27],
  [-15, 19],
  [-12, 15],
  [14, 23],
  [19, 22],
  [-7, 12],
  [20, 19],
  [-4, 27],
  [-5, 18],
  [-11, 27]
];

const BRAVO_SPAWNS: ReadonlyArray<readonly [number, number]> = [
  [-7, -16],
  [-7, -20],
  [-7, -27],
  [-10, -16],
  [14, -26],
  [18, -14],
  [-7, -13],
  [-10, -19],
  [-5, -18],
  [-12, -14],
  [-7, -23],
  [20, -16],
  [-15, -12],
  [20, -12],
  [16, -12]
];

export function getTeamSpawns(team: TeamId): SpawnPoint[] {
  const isAlpha = team === 'alpha';
  const coords = isAlpha ? ALPHA_SPAWNS : BRAVO_SPAWNS;
  const yaw = isAlpha ? 0 : Math.PI;
  return coords.map(([x, z]) => ({ x, y: 6.0, z, yaw }));
}

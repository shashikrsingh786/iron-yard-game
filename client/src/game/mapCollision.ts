import RAPIER from '@dimforge/rapier3d-compat';
import { FOUNDRY_TARGET_SIZE, GRAVITY_Y, extractGlbTrimeshes, type TrimeshChunk } from '@wobble/shared';

let bufferPromise: Promise<ArrayBuffer> | null = null;
let chunksPromise: Promise<TrimeshChunk[]> | null = null;

/** Fetch the arena GLB once, shared by rendering, practice, and prediction. */
export function loadFoundryBuffer(): Promise<ArrayBuffer> {
  if (!bufferPromise) {
    bufferPromise = (async () => {
      const res = await fetch('/assets/models/map_foundry.glb');
      if (!res.ok) throw new Error(`Failed to load map: ${res.status}`);
      return await res.arrayBuffer();
    })().catch((err) => {
      bufferPromise = null;
      throw err;
    });
  }
  return bufferPromise;
}

/** Load + parse the arena collision mesh once, shared by practice and prediction. */
export function loadFoundryChunks(): Promise<TrimeshChunk[]> {
  if (!chunksPromise) {
    chunksPromise = loadFoundryBuffer()
      .then((buf) => extractGlbTrimeshes(buf, FOUNDRY_TARGET_SIZE).chunks)
      .catch((err) => {
        chunksPromise = null;
        throw err;
      });
  }
  return chunksPromise;
}

/**
 * Create a Rapier world containing the same ground plane and arena trimeshes
 * the server uses, so client-side movement prediction collides identically.
 */
export function createFoundryWorld(chunks: TrimeshChunk[]): RAPIER.World {
  const world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });

  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.25, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(80, 0.25, 80).setFriction(0.85), floorBody);

  if (chunks.length > 0) {
    const mapBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    for (const chunk of chunks) {
      if (chunk.vertices.length >= 9 && chunk.indices.length >= 3) {
        world.createCollider(RAPIER.ColliderDesc.trimesh(chunk.vertices, chunk.indices), mapBody);
      }
    }
  }

  // Index the trimesh colliders before the first character-controller query.
  world.step();
  return world;
}

type Point = { x: number; y: number; z: number };

/** Match server hit volumes for a normalized ray. Only allocate on a hit. */
export function playerHit(
  origin: Point,
  dir: Point,
  x: number,
  feet: number,
  z: number,
  crouch: boolean,
  limit: number
) {
  const vx = origin.x - x;
  const vy = origin.y - feet - (crouch ? 1.08 : 1.64);
  const vz = origin.z - z;
  const horizontal = vx * dir.x + vz * dir.z;
  const b = horizontal + vy * dir.y;
  const disc = b * b - (vx * vx + vy * vy + vz * vz - 0.21 * 0.21);
  const head = disc >= 0 ? -b - Math.sqrt(disc) : -1;
  const headHit = head >= 0 && head < limit;
  const a = dir.x * dir.x + dir.z * dir.z;
  const cylinder = horizontal * horizontal - a * (vx * vx + vz * vz - 0.36 * 0.36);
  if (a > 1e-6 && cylinder >= 0) {
    const distance = (-horizontal - Math.sqrt(cylinder)) / a;
    const height = origin.y + dir.y * distance - feet;
    if (
      distance >= 0 &&
      distance < (headHit ? head : limit) &&
      height >= 0 &&
      height <= (crouch ? 0.92 : 1.42)
    ) {
      return { distance, zone: 'body' as const };
    }
  }
  return headHit ? { distance: head, zone: 'head' as const } : null;
}

export function clearSight(world: RAPIER.World, origin: Point, dir: Point, distance: number): boolean {
  const ray = new RAPIER.Ray(origin, dir);
  return !world.castRay(ray, distance, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
}

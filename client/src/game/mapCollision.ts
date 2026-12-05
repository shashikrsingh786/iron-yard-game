import RAPIER from '@dimforge/rapier3d-compat';
import {
  FOUNDRY_TARGET_SIZE,
  GRAVITY_Y,
  extractGlbTrimeshes,
  type TrimeshChunk
} from '@wobble/shared';

let chunksPromise: Promise<TrimeshChunk[]> | null = null;

/** Load + parse the arena collision mesh once, shared by practice and prediction. */
export function loadFoundryChunks(): Promise<TrimeshChunk[]> {
  if (!chunksPromise) {
    chunksPromise = (async () => {
      const res = await fetch('/assets/models/map_foundry.glb');
      if (!res.ok) throw new Error(`Failed to load map: ${res.status}`);
      const buf = await res.arrayBuffer();
      return extractGlbTrimeshes(buf, FOUNDRY_TARGET_SIZE).chunks;
    })().catch((err) => {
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

  const floorBody = world.createRigidBody(
    RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.25, 0)
  );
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

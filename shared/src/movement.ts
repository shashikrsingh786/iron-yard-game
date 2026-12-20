/**
 * A wall can remove the part of a step pointing into it, but cannot supply
 * extra horizontal speed. Rapier may redirect gravity or a contact nudge
 * sideways at a seam. Keep the slide inside the requested step's budget.
 * Leave vertical displacement alone for stairs, slopes, and jumps.
 */
export function constrainSlide(moved: { x: number; z: number }, dx: number, dz: number): void {
  const lengthSq = moved.x * moved.x + moved.z * moved.z;
  if (lengthSq === 0) return;
  const projection = dx * moved.x + dz * moved.z;
  if (projection <= 0) {
    moved.x = moved.z = 0;
  } else if (lengthSq > projection) {
    // The projection onto the actual slide direction preserves tangential
    // motion, including diagonal strafing, without pushing through a wall.
    const scale = projection / lengthSq;
    moved.x *= scale;
    moved.z *= scale;
  }
}

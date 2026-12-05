import RAPIER from '@dimforge/rapier3d-compat';
import {
  ADS_SPEED,
  AIR_ACCEL,
  CROUCH_EYE_HEIGHT,
  CROUCH_SPEED,
  GRAVITY_Y,
  GROUND_ACCEL,
  JUMP_COOLDOWN_MS,
  JUMP_IMPULSE,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_STANDING_HALF_HEIGHT,
  SPRINT_SPEED,
  STANDING_EYE_HEIGHT,
  WALK_SPEED,
  type PlayerInputPacket
} from '@wobble/shared';
import { createFoundryWorld, loadFoundryChunks } from './mapCollision.js';

export interface PredictedEye {
  x: number;
  y: number;
  z: number;
}

/**
 * Client-side movement prediction for the local player.
 *
 * The server stays authoritative, but waiting for the next snapshot before
 * moving the camera makes input feel delayed. We run the exact same character
 * motor locally against the same arena collision mesh, then only snap when the
 * server disagrees significantly (spawn, respawn, teleport).
 */
export class OnlinePredictor {
  private world: RAPIER.World | null = null;
  private body: RAPIER.RigidBody | null = null;
  private collider: RAPIER.Collider | null = null;
  private controller: RAPIER.KinematicCharacterController | null = null;

  private vx = 0;
  private vy = 0;
  private vz = 0;
  private grounded = false;
  private crouch = false;
  private lastJumpAt = 0;
  private eye: PredictedEye = { x: 0, y: 0, z: 0 };
  private initPromise: Promise<void> | null = null;

  public get isReady(): boolean {
    return this.world !== null && this.body !== null;
  }

  public init(): Promise<void> {
    if (this.isReady) return Promise.resolve();
    if (!this.initPromise) {
      this.initPromise = this.createWorld().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  private async createWorld(): Promise<void> {
    await RAPIER.init();
    const chunks = await loadFoundryChunks();
    const world = createFoundryWorld(chunks);

    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 50, 0)
    );
    const collider = world.createCollider(
      RAPIER.ColliderDesc.capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS),
      body
    );
    const controller = world.createCharacterController(0.03);
    controller.enableAutostep(0.35, 0.2, true);
    controller.setSlideEnabled(true);

    this.world = world;
    this.body = body;
    this.collider = collider;
    this.controller = controller;
  }

  /** Hard reset used on round start/spawn. */
  public snapToEye(x: number, y: number, z: number, crouch: boolean): void {
    if (!this.body) return;
    const feetY = y - (crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT);
    const bodyY = feetY + PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS;

    this.body.setTranslation({ x, y: bodyY, z }, true);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
    this.crouch = crouch;
    this.lastJumpAt = 0;
    this.eye = { x, y, z };
  }

  /** Pull the prediction back to the server if it has drifted too far. */
  public reconcile(serverEye: PredictedEye, crouch: boolean): void {
    if (!this.body) return;
    const pos = this.body.translation();
    const feetY = serverEye.y - (crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT);
    const serverBodyY = feetY + PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS;

    const dx = pos.x - serverEye.x;
    const dy = pos.y - serverBodyY;
    const dz = pos.z - serverEye.z;
    const horizontalSq = dx * dx + dz * dz;

    // Keep predicted movement (it is intentionally ahead of the server), but
    // snap hard on respawns, map changes or large desyncs.
    if (horizontalSq > 9 || Math.abs(dy) > 2.0) {
      this.snapToEye(serverEye.x, serverEye.y, serverEye.z, crouch);
    }
  }

  public reset(): void {
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = false;
  }

  public step(input: PlayerInputPacket, dt: number, nowMs: number): PredictedEye | null {
    if (!this.world || !this.body || !this.collider || !this.controller) return null;

    const stepDt = Math.min(0.05, Math.max(0.001, dt));
    this.stepPhysics(input, stepDt, nowMs);

    const pos = this.body.translation();
    const feetY = pos.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);
    const eyeHeight = this.crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT;

    this.eye.x = pos.x;
    this.eye.y = feetY + eyeHeight;
    this.eye.z = pos.z;
    return this.eye;
  }

  private stepPhysics(input: PlayerInputPacket, dt: number, nowMs: number): void {
    if (!this.world || !this.body || !this.collider || !this.controller) return;

    const pos = this.body.translation();
    this.crouch = input.crouch;
    const ads = input.ads && !input.sprint;
    const sprint =
      input.sprint &&
      !input.crouch &&
      !ads &&
      (Math.abs(input.moveX) > 0.05 || Math.abs(input.moveZ) > 0.05);

    const len = Math.hypot(input.moveX, input.moveZ);
    const nx = len > 1 ? input.moveX / len : input.moveX;
    const nz = len > 1 ? input.moveZ / len : input.moveZ;

    const sin = Math.sin(input.yaw);
    const cos = Math.cos(input.yaw);
    const fwdX = -sin;
    const fwdZ = -cos;
    const rightX = cos;
    const rightZ = -sin;

    const worldDirX = rightX * nx + fwdX * -nz;
    const worldDirZ = rightZ * nx + fwdZ * -nz;

    let maxSpeed = WALK_SPEED;
    if (this.crouch) maxSpeed = CROUCH_SPEED;
    else if (ads) maxSpeed = ADS_SPEED;
    else if (sprint) maxSpeed = SPRINT_SPEED;

    const accel = this.grounded ? GROUND_ACCEL : AIR_ACCEL;
    const blend = Math.min(1, accel * dt);
    this.vx += (worldDirX * maxSpeed - this.vx) * blend;
    this.vz += (worldDirZ * maxSpeed - this.vz) * blend;

    if (this.grounded && this.vy < 0) this.vy = -1.5;
    if (input.jump && this.grounded && nowMs - this.lastJumpAt >= JUMP_COOLDOWN_MS) {
      this.vy = JUMP_IMPULSE;
      this.grounded = false;
      this.lastJumpAt = nowMs;
    } else {
      this.vy += GRAVITY_Y * dt;
    }

    this.controller.computeColliderMovement(this.collider, {
      x: this.vx * dt,
      y: this.vy * dt,
      z: this.vz * dt
    });
    const moved = this.controller.computedMovement();
    this.grounded = this.controller.computedGrounded();
    this.body.setNextKinematicTranslation({
      x: pos.x + moved.x,
      y: pos.y + moved.y,
      z: pos.z + moved.z
    });

    this.world.timestep = dt;
    this.world.step();
  }
}

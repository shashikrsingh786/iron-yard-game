import RAPIER from '@dimforge/rapier3d-compat';
import {
  ADS_SPEED,
  constrainSlide,
  AIR_ACCEL,
  CROUCH_EYE_HEIGHT,
  CROUCH_SPEED,
  GRAVITY_Y,
  GROUND_ACCEL,
  JUMP_COOLDOWN_MS,
  JUMP_IMPULSE,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_CROUCH_HALF_HEIGHT,
  PLAYER_STANDING_HALF_HEIGHT,
  SPRINT_SPEED,
  STANDING_EYE_HEIGHT,
  WALK_SPEED,
  getPlayerCenterOffset,
  getPlayerFeetY,
  type PlayerSnapshot,
  type PlayerInputPacket
} from '@wobble/shared';
import { clearSight, createFoundryWorld, loadFoundryChunks } from './mapCollision.js';

const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };

export interface PredictedEye {
  x: number;
  y: number;
  z: number;
}

interface Frame {
  input: PlayerInputPacket;
  dt: number;
  time: number;
  x: number;
  feet: number;
  z: number;
  jumpAt: number;
}

/** Predict against the arena and other players. Compare snapshots with the
 * matching input frame so network delay is not mistaken for movement error. */
export class OnlinePredictor {
  private world: RAPIER.World | null = null;
  private body: RAPIER.RigidBody | null = null;
  private collider: RAPIER.Collider | null = null;
  private controller: RAPIER.KinematicCharacterController | null = null;

  private readonly blockers = new Map<string, RAPIER.RigidBody>();
  private readonly history: Frame[] = [];
  private readonly offset = { x: 0, z: 0 };
  private lastAck = -1;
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
    this.crouch = crouch;
    this.collider?.setHalfHeight(crouch ? PLAYER_CROUCH_HALF_HEIGHT : PLAYER_STANDING_HALF_HEIGHT);
    const bodyY = feetY + getPlayerCenterOffset(crouch);

    this.body.setTranslation({ x, y: bodyY, z }, true);
    this.body.setNextKinematicTranslation({ x, y: bodyY, z });
    this.history.length = 0;
    this.lastAck = -1;
    this.offset.x = this.offset.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
    this.lastJumpAt = 0;
    this.eye = { x, y, z };
  }

  /** Mirror the server's live capsules. Kinematic bodies are excluded from
   * fixed-only sight rays and standing clearance checks. */
  public syncPlayers(players: PlayerSnapshot[], localId: string): void {
    const world = this.world;
    if (!world || (players.length === 1 && players[0].id === localId && !this.blockers.size)) return;
    for (const [id, body] of this.blockers) {
      if (id === localId || !players.some((p) => p.id === id && p.connected && p.alive)) {
        world.removeRigidBody(body);
        this.blockers.delete(id);
      }
    }
    for (const p of players) {
      if (p.id === localId || !p.connected || !p.alive) continue;
      const height = p.crouch ? PLAYER_CROUCH_HALF_HEIGHT : PLAYER_STANDING_HALF_HEIGHT;
      let body = this.blockers.get(p.id);
      if (!body) {
        body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
        world.createCollider(RAPIER.ColliderDesc.capsule(height, PLAYER_CAPSULE_RADIUS), body);
        this.blockers.set(p.id, body);
      } else {
        const collider = body.collider(0);
        if (Math.abs(collider.halfHeight() - height) > 0.001) collider.setHalfHeight(height);
      }
      body.setTranslation(p, true);
      body.setNextKinematicTranslation(p);
    }
    world.propagateModifiedBodyPositionsToColliders();
    world.updateSceneQueries();
  }

  public reconcile(server: PlayerSnapshot): void {
    const seq = server.lastInputSeq;
    if (!this.body || !this.collider || seq === undefined || seq <= this.lastAck) return;
    this.lastAck = seq;
    const frames = this.history;
    const index = frames.findIndex((frame) => frame.input.seq === seq);
    if (index < 0) return;
    const acknowledged = frames[index];
    frames.splice(0, index + 1);
    const feet = getPlayerFeetY(server.y, server.crouch);
    const error = Math.hypot(server.x - acknowledged.x, server.z - acknowledged.z);
    // The 30 Hz server samples the latest command between render frames.
    const tolerance = 0.035 + Math.hypot(server.vx, server.vz) / 60;
    if (error < tolerance && Math.abs(feet - acknowledged.feet) < 0.18) return;

    // Restore the authoritative motor, then replay only commands still in
    // flight. Bound work after a long connection stall, especially on phones.
    this.body.setTranslation(server, true);
    this.body.setNextKinematicTranslation(server);
    this.crouch = server.crouch;
    this.collider.setHalfHeight(server.crouch ? PLAYER_CROUCH_HALF_HEIGHT : PLAYER_STANDING_HALF_HEIGHT);
    this.vx = server.vx;
    this.vy = server.vy;
    this.vz = server.vz;
    this.grounded = server.grounded ?? this.grounded;
    this.lastJumpAt = acknowledged.jumpAt;
    if (frames.length > 24) frames.splice(0, frames.length - 24);
    for (const frame of frames) this.simulate(frame);

    // Keep the correction out of the camera for this frame. New movement
    // still responds immediately while the display catches up.
    const pos = this.body.translation();
    this.offset.x = this.eye.x - pos.x;
    this.offset.z = this.eye.z - pos.z;
  }

  public canSee(origin: RAPIER.Vector, direction: RAPIER.Vector, distance: number): boolean {
    return !!this.world && clearSight(this.world, origin, direction, distance);
  }

  public reset(): void {
    for (const body of this.blockers.values()) this.world?.removeRigidBody(body);
    this.blockers.clear();
    this.history.length = 0;
    this.lastAck = -1;
    this.offset.x = this.offset.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = false;
  }

  public step(input: PlayerInputPacket, dt: number, nowMs: number): PredictedEye | null {
    if (!this.world || !this.body || !this.collider || !this.controller) return null;

    const stepDt = Math.min(0.05, Math.max(0.001, dt));
    const frame = { input, dt: stepDt, time: nowMs, x: 0, feet: 0, z: 0, jumpAt: 0 };
    this.simulate(frame);
    this.history.push(frame);
    if (this.history.length > 150) this.history.shift();

    const distance = Math.hypot(this.offset.x, this.offset.z);
    // Ease out small timing errors gently, but still catch up after a stall.
    const correctionSpeed = Math.min(4, 1 + distance * 3);
    const decay = Math.max(Math.exp(-10 * stepDt), 1 - (correctionSpeed * stepDt) / Math.max(0.001, distance));
    this.offset.x *= decay;
    this.offset.z *= decay;
    this.eye.x = frame.x + this.offset.x;
    this.eye.y = frame.feet + (this.crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT);
    this.eye.z = frame.z + this.offset.z;
    return this.eye;
  }

  private simulate(frame: Frame): void {
    this.stepPhysics(frame.input, frame.dt, frame.time);
    const pos = this.body!.translation();
    frame.x = pos.x;
    frame.feet = getPlayerFeetY(pos.y, this.crouch);
    frame.z = pos.z;
    frame.jumpAt = this.lastJumpAt;
  }

  /** Standing up is only allowed when the taller capsule has headroom. */
  private canStandUp(pos: { x: number; y: number; z: number }): boolean {
    if (!this.world || !this.body || !this.collider) return false;
    const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
    const standing = new RAPIER.Capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS);
    const candidate = { x: pos.x, y: pos.y + delta + 0.01, z: pos.z };
    const blocker = this.world.intersectionWithShape(
      candidate,
      IDENTITY_ROTATION,
      standing,
      RAPIER.QueryFilterFlags.ONLY_FIXED
    );
    return blocker === null;
  }

  private stepPhysics(input: PlayerInputPacket, dt: number, nowMs: number): void {
    if (!this.world || !this.body || !this.collider || !this.controller) return;

    let pos = this.body.translation();

    // Match the server: reshape the capsule around planted feet as Ctrl is
    // held/released. Releasing under low cover keeps the predictor crouched.
    if (input.crouch !== this.crouch) {
      const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
      if (input.crouch) {
        this.crouch = true;
        this.collider.setHalfHeight(PLAYER_CROUCH_HALF_HEIGHT);
        this.body.setTranslation({ x: pos.x, y: pos.y - delta, z: pos.z }, true);
        pos = this.body.translation();
      } else if (this.canStandUp(pos)) {
        this.crouch = false;
        this.collider.setHalfHeight(PLAYER_STANDING_HALF_HEIGHT);
        this.body.setTranslation({ x: pos.x, y: pos.y + delta, z: pos.z }, true);
        pos = this.body.translation();
      }
    }

    const ads = input.ads && !input.sprint;
    const sprint =
      input.sprint &&
      !this.crouch &&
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
    constrainSlide(moved, this.vx * dt, this.vz * dt);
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

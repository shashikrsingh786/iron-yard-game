import fs from 'node:fs';
import path from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  ADS_SPEED,
  constrainSlide,
  AIR_ACCEL,
  CROUCH_SPEED,
  FOUNDRY_TARGET_SIZE,
  GRAVITY_Y,
  GROUND_ACCEL,
  JUMP_COOLDOWN_MS,
  JUMP_IMPULSE,
  MAX_PLAYER_HP,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_CROUCH_HALF_HEIGHT,
  PLAYER_STANDING_HALF_HEIGHT,
  SPRINT_SPEED,
  WALK_SPEED,
  WEAPONS,
  computeWeaponDamage,
  extractGlbTrimeshes,
  getPlayerCenterOffset,
  getPlayerEyeY,
  getPlayerFeetY,
  type HitZone,
  type PlayerInputPacket,
  type TeamId,
  type TrimeshChunk,
  type WeaponId
} from '@wobble/shared';

const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };

let cachedMapChunks: TrimeshChunk[] | null = null;
function getFoundryChunks(): TrimeshChunk[] {
  if (cachedMapChunks) return cachedMapChunks;
  const candidates = [
    path.resolve(process.cwd(), 'client/public/assets/models/map_foundry.glb'),
    path.resolve(process.cwd(), '../client/public/assets/models/map_foundry.glb')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      cachedMapChunks = extractGlbTrimeshes(ab, FOUNDRY_TARGET_SIZE).chunks;
      return cachedMapChunks;
    }
  }
  return [];
}

let rapierInitPromise: Promise<void> | null = null;
export function ensureRapierInitialized(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

export interface SimPlayer {
  id: string;
  team: TeamId;
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  crouch: boolean;
  sprint: boolean;
  ads: boolean;
  weapon: WeaponId;
  hp: number;
  ammo: Record<WeaponId, number>;
  reserve: Record<WeaponId, number>;
  reloadingUntil: number;
  lastShotAt: number;
  lastJumpAt: number;
  grounded: boolean;
  alive: boolean;
}

export interface RaycastHitResult {
  hitPoint: [number, number, number];
  hitPlayerId?: string;
  hitZone?: HitZone;
  damage?: number;
}

function raySphereDist(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, cy: number, cz: number,
  r: number
): number | null {
  const vx = ox - cx;
  const vy = oy - cy;
  const vz = oz - cz;
  const b = vx * dx + vy * dy + vz * dz;
  const c = vx * vx + vy * vy + vz * vz - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : null;
}

function rayAABBOrCylinderDist(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, minY: number, maxY: number, cz: number,
  r: number
): number | null {
  // Ray vs vertical cylinder (x-cx)^2 + (z-cz)^2 <= r^2, y in [minY, maxY]
  const a = dx * dx + dz * dz;
  const vx = ox - cx;
  const vz = oz - cz;
  if (a > 1e-6) {
    const b = vx * dx + vz * dz;
    const c = vx * vx + vz * vz - r * r;
    const disc = b * b - a * c;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a;
      if (t >= 0) {
        const yAt = oy + dy * t;
        if (yAt >= minY && yAt <= maxY) return t;
      }
    }
  }
  return null;
}

export class PhysicsWorld {
  public world: RAPIER.World;
  public players = new Map<string, SimPlayer>();

  constructor() {
    this.world = new RAPIER.World({ x: 0, y: GRAVITY_Y, z: 0 });
    this.buildMapColliders();
  }

  private buildMapColliders(): void {
    const floorBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.25, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(80, 0.25, 80).setFriction(0.85), floorBody);

    const chunks = getFoundryChunks();
    if (chunks.length > 0) {
      const mapBody = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
      for (const chunk of chunks) {
        if (chunk.vertices.length >= 9 && chunk.indices.length >= 3) {
          this.world.createCollider(RAPIER.ColliderDesc.trimesh(chunk.vertices, chunk.indices), mapBody);
        }
      }
    }
    // Step once so Rapier query pipeline indexes trimesh colliders before spawn raycasts
    this.world.step();
  }

  public addPlayer(id: string, team: TeamId, x: number, y: number, z: number, yaw: number): SimPlayer {
    const spawnRay = new RAPIER.Ray({ x, y: 6.5, z }, { x: 0, y: -1, z: 0 });
    const groundHit = this.world.castRay(spawnRay, 9.0, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    const groundY = groundHit ? 6.5 - groundHit.timeOfImpact : 3.5;
    const spawnY = groundY + getPlayerCenterOffset(false) + 0.02;
    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(x, spawnY, z);
    const body = this.world.createRigidBody(bodyDesc);
    const collider = this.world.createCollider(
      RAPIER.ColliderDesc.capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS),
      body
    );
    const controller = this.world.createCharacterController(0.03);
    controller.enableAutostep(0.35, 0.2, true);
    controller.setSlideEnabled(true);

    const player: SimPlayer = {
      id,
      team,
      body,
      collider,
      controller,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw,
      pitch: 0,
      crouch: false,
      sprint: false,
      ads: false,
      weapon: 'rifle',
      hp: MAX_PLAYER_HP,
      ammo: {
        rifle: WEAPONS.rifle.magSize,
        sidearm: WEAPONS.sidearm.magSize
      },
      reserve: {
        rifle: WEAPONS.rifle.reserveAmmo,
        sidearm: WEAPONS.sidearm.reserveAmmo
      },
      reloadingUntil: 0,
      lastShotAt: 0,
      lastJumpAt: 0,
      grounded: false,
      alive: true
    };
    this.players.set(id, player);
    return player;
  }

  public respawnPlayer(player: SimPlayer, x: number, y: number, z: number, yaw: number): void {
    const spawnRay = new RAPIER.Ray({ x, y: 6.5, z }, { x: 0, y: -1, z: 0 });
    const groundHit = this.world.castRay(spawnRay, 9.0, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    const groundY = groundHit ? 6.5 - groundHit.timeOfImpact : 3.5;
    const spawnY = groundY + getPlayerCenterOffset(false) + 0.02;

    player.collider.setEnabled(true);
    player.collider.setHalfHeight(PLAYER_STANDING_HALF_HEIGHT);
    player.body.setTranslation({ x, y: spawnY, z }, true);
    player.body.setNextKinematicTranslation({ x, y: spawnY, z });
    player.vx = 0;
    player.vy = 0;
    player.vz = 0;
    player.yaw = yaw;
    player.pitch = 0;
    player.crouch = false;
    player.sprint = false;
    player.ads = false;
    player.hp = MAX_PLAYER_HP;
    player.ammo.rifle = WEAPONS.rifle.magSize;
    player.ammo.sidearm = WEAPONS.sidearm.magSize;
    player.reserve.rifle = WEAPONS.rifle.reserveAmmo;
    player.reserve.sidearm = WEAPONS.sidearm.reserveAmmo;
    player.reloadingUntil = 0;
    player.lastShotAt = 0;
    player.grounded = true;
    player.alive = true;
  }

  public removePlayer(id: string): void {
    const p = this.players.get(id);
    if (!p) return;
    this.world.removeCharacterController(p.controller);
    this.world.removeRigidBody(p.body);
    this.players.delete(id);
  }

  /** Standing up is only allowed when the taller capsule has headroom. */
  private canStandUp(player: SimPlayer, pos: { x: number; y: number; z: number }): boolean {
    const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
    const standing = new RAPIER.Capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS);
    const candidate = { x: pos.x, y: pos.y + delta + 0.01, z: pos.z };
    const blocker = this.world.intersectionWithShape(
      candidate,
      IDENTITY_ROTATION,
      standing,
      undefined,
      undefined,
      player.collider,
      player.body,
      (col) => {
        for (const other of this.players.values()) {
          if (other.collider.handle === col.handle) return false;
        }
        return true;
      }
    );
    return blocker === null;
  }

  public applyPlayerInput(player: SimPlayer, input: PlayerInputPacket, dt: number, nowMs: number): void {
    if (!player.alive) return;

    let pos = player.body.translation();

    player.yaw = input.yaw;
    player.pitch = Math.max(-1.45, Math.min(1.45, input.pitch));

    // Stance changes reshape the real capsule and keep the feet planted while
    // the body centre moves down/up. Release of Ctrl only stands if clear.
    if (input.crouch !== player.crouch) {
      const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
      if (input.crouch) {
        player.crouch = true;
        player.collider.setHalfHeight(PLAYER_CROUCH_HALF_HEIGHT);
        player.body.setTranslation({ x: pos.x, y: pos.y - delta, z: pos.z }, true);
        pos = player.body.translation();
      } else if (this.canStandUp(player, pos)) {
        player.crouch = false;
        player.collider.setHalfHeight(PLAYER_STANDING_HALF_HEIGHT);
        player.body.setTranslation({ x: pos.x, y: pos.y + delta, z: pos.z }, true);
        pos = player.body.translation();
      }
    }

    player.ads = input.ads && !input.sprint;
    player.sprint = input.sprint && !player.crouch && !input.ads && (Math.abs(input.moveX) > 0.05 || Math.abs(input.moveZ) > 0.05);

    if (input.weapon !== player.weapon) {
      player.weapon = input.weapon;
      player.reloadingUntil = 0;
    }

    // Finish an in-flight reload, then move rounds from reserve into the mag.
    if (player.reloadingUntil > 0 && nowMs >= player.reloadingUntil) {
      const cfg = WEAPONS[player.weapon];
      const needed = cfg.magSize - player.ammo[player.weapon];
      const loaded = Math.min(needed, player.reserve[player.weapon]);
      player.ammo[player.weapon] += loaded;
      player.reserve[player.weapon] -= loaded;
      player.reloadingUntil = 0;
    }
    const cfg = WEAPONS[player.weapon];
    const isReloading = player.reloadingUntil > nowMs;
    const wantsReload = input.reload || player.ammo[player.weapon] <= 0;
    if (!isReloading && wantsReload && player.ammo[player.weapon] < cfg.magSize && player.reserve[player.weapon] > 0) {
      player.reloadingUntil = nowMs + cfg.reloadMs;
    }

    const len = Math.hypot(input.moveX, input.moveZ);
    const nx = len > 1 ? input.moveX / len : input.moveX;
    const nz = len > 1 ? input.moveZ / len : input.moveZ;

    const sin = Math.sin(player.yaw);
    const cos = Math.cos(player.yaw);
    const fwdX = -sin;
    const fwdZ = -cos;
    const rightX = cos;
    const rightZ = -sin;

    const worldDirX = rightX * nx + fwdX * -nz;
    const worldDirZ = rightZ * nx + fwdZ * -nz;

    let maxSpeed = WALK_SPEED;
    if (player.crouch) maxSpeed = CROUCH_SPEED;
    else if (player.ads) maxSpeed = ADS_SPEED;
    else if (player.sprint) maxSpeed = SPRINT_SPEED;

    const accel = player.grounded ? GROUND_ACCEL : AIR_ACCEL;
    const step = Math.min(1, accel * dt);
    player.vx += (worldDirX * maxSpeed - player.vx) * step;
    player.vz += (worldDirZ * maxSpeed - player.vz) * step;

    if (player.grounded && player.vy < 0) player.vy = -1.5;
    if (input.jump && player.grounded && nowMs - player.lastJumpAt >= JUMP_COOLDOWN_MS) {
      player.vy = JUMP_IMPULSE;
      player.grounded = false;
      player.lastJumpAt = nowMs;
    } else {
      player.vy += GRAVITY_Y * dt;
    }

    player.controller.computeColliderMovement(player.collider, {
      x: player.vx * dt,
      y: player.vy * dt,
      z: player.vz * dt
    });
    const moved = player.controller.computedMovement();
    constrainSlide(moved, player.vx * dt, player.vz * dt);
    player.grounded = player.controller.computedGrounded();
    player.body.setNextKinematicTranslation({ x: pos.x + moved.x, y: pos.y + moved.y, z: pos.z + moved.z });
  }

  public getEyePosition(player: SimPlayer): { x: number; y: number; z: number } {
    const pos = player.body.translation();
    return { x: pos.x, y: getPlayerEyeY(pos.y, player.crouch), z: pos.z };
  }

  public castWeaponRay(
    shooter: SimPlayer,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number,
    weapon: WeaponId
  ): RaycastHitResult {
    const cfg = WEAPONS[weapon];
    const dLen = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / dLen;
    const ndy = dy / dLen;
    const ndz = dz / dLen;

    // 1. Raycast against static world geometry (ignore all player colliders)
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: ndx, y: ndy, z: ndz });
    let bestDist = cfg.range;
    const envHit = this.world.castRay(
      ray,
      cfg.range,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (col) => {
        for (const p of this.players.values()) {
          if (p.collider.handle === col.handle) return false;
        }
        return true;
      }
    );
    if (envHit) {
      bestDist = Math.min(bestDist, envHit.timeOfImpact);
    }

    // 2. Raycast against living enemy Head & Body hitboxes (friendly fire OFF)
    let hitPlayer: SimPlayer | null = null;
    let hitZone: HitZone = 'body';

    for (const candidate of this.players.values()) {
      if (!candidate.alive || candidate.team === shooter.team || candidate.id === shooter.id) {
        continue;
      }
      const cPos = candidate.body.translation();
      const feetY = getPlayerFeetY(cPos.y, candidate.crouch);
      const headCenterY = feetY + (candidate.crouch ? 1.08 : 1.64);
      const bodyTopY = feetY + (candidate.crouch ? 0.92 : 1.42);

      const headT = raySphereDist(ox, oy, oz, ndx, ndy, ndz, cPos.x, headCenterY, cPos.z, 0.21);
      if (headT !== null && headT < bestDist) {
        bestDist = headT;
        hitPlayer = candidate;
        hitZone = 'head';
      }

      const bodyT = rayAABBOrCylinderDist(
        ox, oy, oz, ndx, ndy, ndz,
        cPos.x, feetY, bodyTopY, cPos.z,
        0.36
      );
      if (bodyT !== null && bodyT < bestDist) {
        bestDist = bodyT;
        hitPlayer = candidate;
        hitZone = 'body';
      }
    }

    const hitPoint: [number, number, number] = [
      ox + ndx * bestDist,
      oy + ndy * bestDist,
      oz + ndz * bestDist
    ];

    if (!hitPlayer) {
      return { hitPoint };
    }

    // Longer shots lose stopping power, so health is chipped rather than
    // deleted at the same rate across the whole yard.
    const damage = computeWeaponDamage(weapon, hitZone, bestDist);
    return {
      hitPoint,
      hitPlayerId: hitPlayer.id,
      hitZone,
      damage
    };
  }

  public step(dt: number): void {
    this.world.timestep = dt;
    this.world.step();
  }
}

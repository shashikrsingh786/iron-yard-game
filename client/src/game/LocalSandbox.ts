import RAPIER from '@dimforge/rapier3d-compat';
import {
  ADS_SPEED,
  constrainSlide,
  AIR_ACCEL,
  CROUCH_SPEED,
  GRAVITY_Y,
  GROUND_ACCEL,
  JUMP_COOLDOWN_MS,
  JUMP_IMPULSE,
  MAX_PLAYER_HP,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_CROUCH_HALF_HEIGHT,
  PLAYER_STANDING_HALF_HEIGHT,
  RESPAWN_DURATION_SEC,
  SPRINT_SPEED,
  WALK_SPEED,
  WEAPONS,
  computeWeaponDamage,
  getPlayerCenterOffset,
  getPlayerEyeY,
  getPlayerFeetY,
  getTeamSpawns,
  type IntermissionPayload,
  type LobbyPlayerInfo,
  type TrimeshChunk,
  type PlayerInputPacket,
  type PlayerSnapshot,
  type ShotConfirmedEvent,
  type TeamId,
  type TeamScores,
  type WeaponId,
  type WorldSnapshot
} from '@wobble/shared';
import { clearSight, playerHit, createFoundryWorld, loadFoundryChunks } from './mapCollision.js';

/** Bots restock on respawn; this keeps them supplied between respawns too. */
const BOT_RESERVE_AMMO = 900;
const IDENTITY_ROTATION = { x: 0, y: 0, z: 0, w: 1 };

interface SandboxPlayer {
  id: string;
  name: string;
  team: TeamId;
  isBot: boolean;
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
  respawnAtMs: number | null;
  botPhase: number;
  // Velocity of a short, collision-tested path. Only AI reuses a path.
  path: { x: number; y: number; z: number; remaining: number; phase: number };
  nextSightCheck?: number;
  obstacleUntil?: number;
  blocked?: boolean;
}

export class LocalSandbox {
  private world!: RAPIER.World;
  private players = new Map<string, SandboxPlayer>();
  private roundNumber = 1;
  private scores: TeamScores = { alpha: 0, bravo: 0 };
  private roundKills: TeamScores = { alpha: 0, bravo: 0 };
  private roundTimeRemaining = 300;
  private tick = 0;
  private roundEnded = false;
  private cachedChunks: TrimeshChunk[] | null = null;

  public async init(localName: string): Promise<LobbyPlayerInfo[]> {
    await RAPIER.init();
    if (!this.cachedChunks) {
      this.cachedChunks = await loadFoundryChunks();
    }
    this.roundNumber = 1;
    this.scores = { alpha: 0, bravo: 0 };
    return this.startRound(localName);
  }

  public startRound(localName = 'You'): LobbyPlayerInfo[] {
    if (this.roundNumber > 3) {
      this.roundNumber = 1;
      this.scores = { alpha: 0, bravo: 0 };
    }
    this.world?.free();
    this.world = createFoundryWorld(this.cachedChunks ?? []);
    this.players.clear();
    this.roundKills = { alpha: 0, bravo: 0 };
    this.roundTimeRemaining = 300;
    this.tick = 0;
    this.roundEnded = false;

    const alphaSpawns = getTeamSpawns('alpha');
    const bravoSpawns = getTeamSpawns('bravo');
    const lobby: LobbyPlayerInfo[] = [];

    const add = (id: string, name: string, team: TeamId, isBot: boolean, idx: number) => {
      const sp = (team === 'alpha' ? alphaSpawns : bravoSpawns)[idx % 15];
      // Raycast from y=6.5 (below shed roofs at 240 scale) so player spawns planted on ground on frame 0
      const spawnRay = new RAPIER.Ray({ x: sp.x, y: 6.5, z: sp.z }, { x: 0, y: -1, z: 0 });
      const groundHit = this.world.castRay(spawnRay, 9.0, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
      const groundY = groundHit ? 6.5 - groundHit.timeOfImpact : 3.5;
      const spawnY = groundY + getPlayerCenterOffset(false) + 0.02;
      const body = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(sp.x, spawnY, sp.z)
      );
      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS),
        body
      );
      const controller = this.world.createCharacterController(0.03);
      controller.enableAutostep(0.35, 0.2, true);
      controller.setSlideEnabled(true);
      this.players.set(id, {
        id,
        name,
        team,
        isBot,
        body,
        collider,
        controller,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: sp.yaw,
        pitch: 0,
        crouch: false,
        sprint: false,
        ads: false,
        weapon: 'rifle',
        hp: MAX_PLAYER_HP,
        ammo: { rifle: WEAPONS.rifle.magSize, sidearm: WEAPONS.sidearm.magSize },
        reserve: {
          rifle: isBot ? BOT_RESERVE_AMMO : WEAPONS.rifle.reserveAmmo,
          sidearm: isBot ? BOT_RESERVE_AMMO : WEAPONS.sidearm.reserveAmmo
        },
        reloadingUntil: 0,
        lastShotAt: 0,
        lastJumpAt: 0,
        grounded: true,
        alive: true,
        respawnAtMs: null,
        path: { x: 0, y: 0, z: 0, remaining: 0, phase: this.players.size / 20 },
        botPhase: idx * 1.3 + (team === 'bravo' ? 3.1 : 0)
      });
      lobby.push({
        id,
        name,
        team,
        lobbyId: 'lobby-1',
        isHost: id === 'local',
        ready: true,
        connected: true,
        kills: 0,
        deaths: 0,
        roundKills: 0,
        roundDeaths: 0,
        respawns: 0
      });
    };

    add('local', localName, 'alpha', false, 0);
    for (let i = 1; i <= 9; i++) add(`alpha-bot-${i}`, `Vanguard-${i}`, 'alpha', true, i);
    for (let i = 0; i < 10; i++) add(`bravo-bot-${i}`, `Foundry-${i + 1}`, 'bravo', true, i);

    return lobby;
  }

  public canSee(origin: RAPIER.Vector, direction: RAPIER.Vector, distance: number): boolean {
    return !this.roundEnded && clearSight(this.world, origin, direction, distance);
  }

  public getLocalEye(): { x: number; y: number; z: number } {
    const p = this.players.get('local');
    if (!p) return { x: -34, y: 1.6, z: 0 };
    const pos = p.body.translation();
    return { x: pos.x, y: getPlayerEyeY(pos.y, p.crouch), z: pos.z };
  }

  public shoot(
    shooterId: string,
    weapon: WeaponId,
    ox: number,
    oy: number,
    oz: number,
    dx: number,
    dy: number,
    dz: number
  ): ShotConfirmedEvent | null {
    const shooter = this.players.get(shooterId);
    if (!shooter || !shooter.alive || this.roundEnded) return null;

    const nowMs = performance.now();
    const cfg = WEAPONS[weapon];
    if (shooter.weapon !== weapon) return null;
    if (nowMs < shooter.reloadingUntil) return null;
    if (shooter.ammo[weapon] <= 0) return null;
    if (nowMs - shooter.lastShotAt < cfg.fireIntervalMs * 0.9) return null;

    shooter.lastShotAt = nowMs;
    // A shot only counts once it passes the weapon, ammo and reload checks.
    shooter.ammo[weapon] -= 1;

    const dLen = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / dLen;
    const ndy = dy / dLen;
    const ndz = dz / dLen;

    let bestDist = cfg.range;
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: ndx, y: ndy, z: ndz });
    const envHit = this.world.castRay(ray, cfg.range, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    if (envHit) bestDist = Math.min(bestDist, envHit.timeOfImpact);

    let hitPlayer: SandboxPlayer | null = null;
    let hitZone: 'head' | 'body' = 'body';

    for (const c of this.players.values()) {
      if (!c.alive || c.team === shooter.team || c.id === shooter.id) continue;
      const cp = c.body.translation();
      const feetY = getPlayerFeetY(cp.y, c.crouch);
      const hit = playerHit(ray.origin, ray.dir, cp.x, feetY, cp.z, c.crouch, bestDist);
      if (!hit) continue;
      hitPlayer = c;
      bestDist = hit.distance;
      hitZone = hit.zone;
    }

    const hitPoint: [number, number, number] = [
      ox + ndx * bestDist,
      oy + ndy * bestDist,
      oz + ndz * bestDist
    ];
    let damage: number | undefined;
    let eliminated = false;

    if (hitPlayer) {
      // Longer shots lose stopping power, so health is chipped rather than
      // deleted at the same rate across the whole yard.
      damage = computeWeaponDamage(weapon, hitZone, bestDist);
      hitPlayer.hp = Math.max(0, hitPlayer.hp - damage);
      if (hitPlayer.hp <= 0) {
        hitPlayer.alive = false;
        hitPlayer.collider.setEnabled(false);
        hitPlayer.respawnAtMs = nowMs + RESPAWN_DURATION_SEC * 1000;
        this.roundKills[shooter.team] += 1;
        eliminated = true;
      }
    }

    return {
      shooterId,
      shooterTeam: shooter.team,
      lobbyId: 'lobby-1',
      weapon,
      origin: [ox, oy, oz],
      hitPoint,
      hitPlayerId: hitPlayer?.id,
      hitZone: hitPlayer ? hitZone : undefined,
      damage,
      eliminated,
      victimId: hitPlayer?.id,
      victimName: hitPlayer?.name,
      killerName: shooter.name
    };
  }

  public step(
    localInput: PlayerInputPacket,
    dt: number,
    onShot: (ev: ShotConfirmedEvent) => void,
    onRoundEnd: (payload: IntermissionPayload) => void
  ): WorldSnapshot {
    const clampedDt = Math.max(0.001, Math.min(0.05, dt));
    const nowMs = performance.now();
    this.tick += 1;
    this.roundTimeRemaining = Math.max(0, this.roundTimeRemaining - clampedDt);

    const alphaSpawns = getTeamSpawns('alpha');
    const bravoSpawns = getTeamSpawns('bravo');

    const viewer = this.players.get('local')!.body.translation();
    for (const p of this.players.values()) {
      if (!p.alive && p.respawnAtMs !== null && nowMs >= p.respawnAtMs) {
        p.respawnAtMs = null;
        p.collider.setEnabled(true);
        p.grounded = true;
        p.path.remaining = 0;
        p.blocked = false;
        const sp = (p.team === 'alpha' ? alphaSpawns : bravoSpawns)[Math.floor(Math.random() * 5)];
        const ray = new RAPIER.Ray({ x: sp.x, y: 6.5, z: sp.z }, { x: 0, y: -1, z: 0 });
        const hit = this.world.castRay(ray, 9.0, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
        const gy = hit ? 6.5 - hit.timeOfImpact : 3.5;
        p.collider.setHalfHeight(PLAYER_STANDING_HALF_HEIGHT);
        p.body.setTranslation({ x: sp.x, y: gy + getPlayerCenterOffset(false) + 0.02, z: sp.z }, true);
        p.body.setNextKinematicTranslation({
          x: sp.x,
          y: gy + getPlayerCenterOffset(false) + 0.02,
          z: sp.z
        });
        p.vx = 0;
        p.vy = 0;
        p.vz = 0;
        p.crouch = false;
        p.sprint = false;
        p.ads = false;
        p.hp = MAX_PLAYER_HP;
        p.ammo.rifle = WEAPONS.rifle.magSize;
        p.ammo.sidearm = WEAPONS.sidearm.magSize;
        p.reserve.rifle = p.isBot ? BOT_RESERVE_AMMO : WEAPONS.rifle.reserveAmmo;
        p.reserve.sidearm = p.isBot ? BOT_RESERVE_AMMO : WEAPONS.sidearm.reserveAmmo;
        p.reloadingUntil = 0;
        p.alive = true;
      }
      if (!p.alive) continue;
      const path = p.path;
      if (path.remaining + 1e-6 < clampedDt) {
        const input = p.isBot ? this.computeBotInput(p, nowMs, onShot) : localInput;
        let horizon = clampedDt;
        if (p.isBot && p.grounded) {
          const pos = p.body.translation();
          const nearby = (pos.x - viewer.x) ** 2 + (pos.z - viewer.z) ** 2 < 16 ** 2;
          // Stagger the first sweeps. Continue advancing bodies every frame
          // so hit tests and visible positions always refer to the same point.
          const period = nearby ? 1 / 30 : 1 / 20;
          const duration = this.tick === 1 ? period * path.phase : period;
          horizon = Math.max(clampedDt, duration);
        }
        this.applyInput(p, input, horizon, nowMs);
      }
      const pos = p.body.translation();
      p.body.setNextKinematicTranslation({
        x: pos.x + path.x * clampedDt,
        y: pos.y + path.y * clampedDt,
        z: pos.z + path.z * clampedDt
      });
      path.remaining -= clampedDt;
    }

    this.world.timestep = clampedDt;
    this.world.step();

    const snapshots: PlayerSnapshot[] = [];
    for (const p of this.players.values()) {
      const pos = p.body.translation();
      const respawnRemainingSec =
        !p.alive && p.respawnAtMs !== null
          ? Math.max(0, Number(((p.respawnAtMs - nowMs) / 1000).toFixed(1)))
          : 0;
      snapshots.push({
        id: p.id,
        team: p.team,
        x: pos.x,
        y: pos.y,
        z: pos.z,
        vx: p.path.x,
        vy: p.grounded ? 0 : p.vy,
        vz: p.path.z,
        yaw: p.yaw,
        pitch: p.pitch,
        crouch: p.crouch,
        sprint: p.sprint,
        ads: p.ads,
        weapon: p.weapon,
        hp: p.hp,
        ammo: p.ammo[p.weapon],
        reserveAmmo: p.reserve[p.weapon],
        reloading: p.reloadingUntil > 0 && nowMs < p.reloadingUntil,
        alive: p.alive,
        respawnRemainingSec,
        connected: true
      });
    }

    if (!this.roundEnded && this.roundTimeRemaining <= 0) {
      this.roundEnded = true;
      const winnerTeam: TeamId | 'draw' =
        this.roundKills.alpha > this.roundKills.bravo
          ? 'alpha'
          : this.roundKills.bravo > this.roundKills.alpha
            ? 'bravo'
            : 'draw';
      if (winnerTeam === 'alpha') this.scores.alpha += 1;
      if (winnerTeam === 'bravo') this.scores.bravo += 1;
      onRoundEnd({
        roundNumber: this.roundNumber,
        totalRounds: 3,
        winnerTeam,
        scores: { ...this.scores },
        roundKills: { ...this.roundKills },
        intermissionSeconds: 5,
        topAssassins: [],
        config: { teamAName: 'Avengers', teamBName: 'Destroyers', totalRounds: 3, roundDurationMin: 5 }
      });
      this.roundNumber += 1;
    }

    return {
      tick: this.tick,
      serverTime: Date.now(),
      lobbyId: 'lobby-1',
      roundNumber: this.roundNumber,
      totalRounds: 3,
      roundTimeRemainingSec: this.roundTimeRemaining,
      scores: { ...this.scores },
      roundKills: { ...this.roundKills },
      players: snapshots
    };
  }

  private computeBotInput(
    bot: SandboxPlayer,
    nowMs: number,
    onShot: (ev: ShotConfirmedEvent) => void
  ): PlayerInputPacket {
    const pos = bot.body.translation();
    // Pick a lane Z (-16 yard, 0 hall, +15 service) based on botPhase
    const laneZ = bot.botPhase % 3 < 1 ? -16 : bot.botPhase % 3 < 2 ? 0 : 15;

    // Look for nearest enemy within 24m
    let enemy: SandboxPlayer | null = null;
    let bestDist = 24;
    for (const other of this.players.values()) {
      if (!other.alive || other.team === bot.team) continue;
      const op = other.body.translation();
      const d = Math.hypot(op.x - pos.x, op.z - pos.z);
      if (d < bestDist) {
        bestDist = d;
        enemy = other;
      }
    }

    let pitch = 0;
    let yaw = bot.team === 'alpha' ? -Math.PI / 2 : Math.PI / 2;
    let moveX = Math.sin(nowMs * 0.0018 + bot.botPhase) * 0.35;
    let moveZ = -0.8;

    if (enemy) {
      const ep = enemy.body.translation();
      const dx = ep.x - pos.x;
      const dz = ep.z - pos.z;
      yaw = Math.atan2(-dx, -dz);

      const dy = ep.y - pos.y;
      pitch = Math.atan2(dy, Math.max(0.001, bestDist));
      moveZ = bestDist > 13 ? -0.7 : bestDist < 6 ? 0.28 : -0.09;
      // Only query the arena when the bot is able to shoot. Characters are
      // kinematic, so the fixed-only filter excludes them without JS callbacks.
      const len = Math.hypot(dx, dy, dz) || 1;
      if (
        nowMs - bot.lastShotAt > 520 &&
        bot.ammo.rifle > 0 &&
        nowMs >= bot.reloadingUntil &&
        nowMs >= (bot.nextSightCheck ?? 0)
      ) {
        bot.nextSightCheck = nowMs + 75;
        const ray = new RAPIER.Ray(
          { x: pos.x, y: pos.y + 0.5, z: pos.z },
          { x: dx / len, y: dy / len, z: dz / len }
        );
        const wall = this.world.castRay(ray, len, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
        if (!wall) {
          const spread = 0.13;
          const shot = this.shoot(
            bot.id,
            'rifle',
            pos.x,
            pos.y + 0.5,
            pos.z,
            dx / len + (Math.random() - 0.5) * spread,
            (ep.y - pos.y) / len + (Math.random() - 0.5) * spread,
            dz / len + (Math.random() - 0.5) * spread
          );
          if (shot) onShot(shot);
        }
      }
    } else {
      const targetX = Math.sin(nowMs * 0.0005 + bot.botPhase) * 5;
      const dx = targetX - pos.x;
      const dz = laneZ - pos.z;
      yaw = Math.atan2(-dx, -dz);
    }

    // Wall-avoidance steering so bots navigate around containers/walls cleanly
    if (nowMs >= (bot.obstacleUntil ?? 0)) {
      const aheadRay = new RAPIER.Ray(
        { x: pos.x, y: pos.y + 0.2, z: pos.z },
        { x: -Math.sin(yaw), y: 0, z: -Math.cos(yaw) }
      );
      bot.blocked = !!this.world.castRay(aheadRay, 2.2, true, undefined, undefined, bot.collider);
      bot.obstacleUntil = nowMs + 75 + (bot.botPhase % 1) * 25;
    }
    if (bot.blocked) {
      moveX = (bot.botPhase % 2 < 1 ? 1 : -1) * 0.9;
      moveZ = -0.25;
    }

    return {
      seq: 0,
      moveX,
      moveZ,
      yaw,
      pitch,
      jump: false,
      sprint: !enemy,
      crouch: false,
      ads: Boolean(enemy),
      weapon: 'rifle',
      reload: bot.ammo.rifle <= 0
    };
  }

  /** Standing up is only allowed when the taller capsule has headroom. */
  private canStandUp(p: SandboxPlayer, pos: { x: number; y: number; z: number }): boolean {
    const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
    const standing = new RAPIER.Capsule(PLAYER_STANDING_HALF_HEIGHT, PLAYER_CAPSULE_RADIUS);
    const candidate = { x: pos.x, y: pos.y + delta + 0.01, z: pos.z };
    const blocker = this.world.intersectionWithShape(
      candidate,
      IDENTITY_ROTATION,
      standing,
      undefined,
      undefined,
      p.collider,
      p.body,
      (col) => {
        for (const other of this.players.values()) {
          if (other.collider.handle === col.handle) return false;
        }
        return true;
      }
    );
    return blocker === null;
  }

  private applyInput(p: SandboxPlayer, input: PlayerInputPacket, dt: number, nowMs: number): void {
    let pos = p.body.translation();

    p.yaw = input.yaw;
    p.pitch = input.pitch;

    // Stance changes reshape the real capsule and keep the feet planted while
    // the body centre moves down/up. Release of Ctrl only stands if clear.
    if (input.crouch !== p.crouch) {
      const delta = PLAYER_STANDING_HALF_HEIGHT - PLAYER_CROUCH_HALF_HEIGHT;
      if (input.crouch) {
        p.crouch = true;
        p.collider.setHalfHeight(PLAYER_CROUCH_HALF_HEIGHT);
        p.body.setTranslation({ x: pos.x, y: pos.y - delta, z: pos.z }, true);
        pos = p.body.translation();
      } else if (this.canStandUp(p, pos)) {
        p.crouch = false;
        p.collider.setHalfHeight(PLAYER_STANDING_HALF_HEIGHT);
        p.body.setTranslation({ x: pos.x, y: pos.y + delta, z: pos.z }, true);
        pos = p.body.translation();
      }
    }

    p.ads = input.ads && !input.sprint;
    p.sprint =
      input.sprint &&
      !p.crouch &&
      !input.ads &&
      (Math.abs(input.moveX) > 0.05 || Math.abs(input.moveZ) > 0.05);

    if (input.weapon !== p.weapon) {
      p.weapon = input.weapon;
      p.reloadingUntil = 0;
    }

    // Finish an in-flight reload, then move rounds from reserve into the mag.
    if (p.reloadingUntil > 0 && nowMs >= p.reloadingUntil) {
      const cfg = WEAPONS[p.weapon];
      const needed = cfg.magSize - p.ammo[p.weapon];
      const loaded = Math.min(needed, p.reserve[p.weapon]);
      p.ammo[p.weapon] += loaded;
      p.reserve[p.weapon] -= loaded;
      p.reloadingUntil = 0;
    }
    const cfg = WEAPONS[p.weapon];
    const isReloading = p.reloadingUntil > nowMs;
    const wantsReload = input.reload || p.ammo[p.weapon] <= 0;
    if (!isReloading && wantsReload && p.ammo[p.weapon] < cfg.magSize && p.reserve[p.weapon] > 0) {
      p.reloadingUntil = nowMs + cfg.reloadMs;
    }

    const len = Math.hypot(input.moveX, input.moveZ);
    const nx = len > 1 ? input.moveX / len : input.moveX;
    const nz = len > 1 ? input.moveZ / len : input.moveZ;
    const sin = Math.sin(p.yaw);
    const cos = Math.cos(p.yaw);
    const wx = cos * nx + -sin * -nz;
    const wz = -sin * nx + -cos * -nz;

    const maxSpeed = p.crouch ? CROUCH_SPEED : p.ads ? ADS_SPEED : p.sprint ? SPRINT_SPEED : WALK_SPEED;
    const step = Math.min(1, (p.grounded ? GROUND_ACCEL : AIR_ACCEL) * dt);
    p.vx += (wx * maxSpeed - p.vx) * step;
    p.vz += (wz * maxSpeed - p.vz) * step;

    if (p.grounded && p.vy < 0) p.vy = -1.5;
    if (input.jump && p.grounded && nowMs - p.lastJumpAt >= JUMP_COOLDOWN_MS) {
      p.vy = JUMP_IMPULSE;
      p.grounded = false;
      p.lastJumpAt = nowMs;
    } else {
      p.vy += GRAVITY_Y * dt;
    }

    p.controller.computeColliderMovement(p.collider, { x: p.vx * dt, y: p.vy * dt, z: p.vz * dt });
    const moved = p.controller.computedMovement();
    constrainSlide(moved, p.vx * dt, p.vz * dt);
    p.grounded = p.controller.computedGrounded();
    p.path.x = moved.x / dt;
    p.path.y = moved.y / dt;
    p.path.z = moved.z / dt;
    p.path.remaining = dt;
  }
}

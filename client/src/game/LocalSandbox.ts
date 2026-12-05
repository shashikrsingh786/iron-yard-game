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
  MAX_PLAYER_HP,
  PLAYER_CAPSULE_RADIUS,
  PLAYER_STANDING_HALF_HEIGHT,
  RESPAWN_DURATION_SEC,
  SPRINT_SPEED,
  STANDING_EYE_HEIGHT,
  WALK_SPEED,
  WEAPONS,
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
import { createFoundryWorld, loadFoundryChunks } from './mapCollision.js';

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
  reloadingUntil: number;
  lastShotAt: number;
  lastJumpAt: number;
  grounded: boolean;
  alive: boolean;
  respawnAtMs: number | null;
  botPhase: number;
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
      const groundHit = this.world.castRay(spawnRay, 9.0, true);
      const groundY = groundHit ? 6.5 - groundHit.timeOfImpact : 3.5;
      const spawnY = groundY + PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS + 0.02;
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
        reloadingUntil: 0,
        lastShotAt: 0,
        lastJumpAt: 0,
        grounded: true,
        alive: true,
        respawnAtMs: null,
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

  public isAimingAtEnemy(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number
  ): boolean {
    if (!this.world || this.roundEnded) return false;
    const dLen = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / dLen;
    const ndy = dy / dLen;
    const ndz = dz / dLen;

    let bestDist = 120;
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: ndx, y: ndy, z: ndz });
    const envHit = this.world.castRay(ray, 120, true, undefined, undefined, undefined, undefined, (col) => {
      for (const p of this.players.values()) {
        if (p.collider.handle === col.handle) return false;
      }
      return true;
    });
    if (envHit) bestDist = Math.min(bestDist, envHit.timeOfImpact);

    for (const c of this.players.values()) {
      if (!c.alive || c.team === 'alpha') continue;
      const cp = c.body.translation();
      const feetY = cp.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);
      const headY = feetY + (c.crouch ? 1.08 : 1.64);
      const bodyTopY = feetY + (c.crouch ? 0.92 : 1.42);

      // Head sphere
      const vx = ox - cp.x, vy = oy - headY, vz = oz - cp.z;
      const b = vx * ndx + vy * ndy + vz * ndz;
      const disc = b * b - (vx * vx + vy * vy + vz * vz - 0.24 * 0.24);
      if (disc >= 0) {
        const t = -b - Math.sqrt(disc);
        if (t >= 0 && t < bestDist) return true;
      }

      // Body cylinder
      const a = ndx * ndx + ndz * ndz;
      if (a > 1e-6) {
        const b2 = (ox - cp.x) * ndx + (oz - cp.z) * ndz;
        const c2 = (ox - cp.x) ** 2 + (oz - cp.z) ** 2 - 0.38 * 0.38;
        const disc2 = b2 * b2 - a * c2;
        if (disc2 >= 0) {
          const t2 = (-b2 - Math.sqrt(disc2)) / a;
          const yAt = oy + ndy * t2;
          if (t2 >= 0 && t2 < bestDist && yAt >= feetY && yAt <= bodyTopY) return true;
        }
      }
    }
    return false;
  }

  public getLocalEye(): { x: number; y: number; z: number } {
    const p = this.players.get('local');
    if (!p) return { x: -34, y: 1.6, z: 0 };
    const pos = p.body.translation();
    const feetY = pos.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);
    return { x: pos.x, y: feetY + (p.crouch ? CROUCH_EYE_HEIGHT : STANDING_EYE_HEIGHT), z: pos.z };
  }

  public shoot(
    shooterId: string,
    weapon: WeaponId,
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number
  ): ShotConfirmedEvent | null {
    const shooter = this.players.get(shooterId);
    if (!shooter || !shooter.alive || this.roundEnded) return null;

    const nowMs = performance.now();
    const cfg = WEAPONS[weapon];
    if (nowMs - shooter.lastShotAt < cfg.fireIntervalMs * 0.9) return null;

    shooter.lastShotAt = nowMs;

    const dLen = Math.hypot(dx, dy, dz) || 1;
    const ndx = dx / dLen;
    const ndy = dy / dLen;
    const ndz = dz / dLen;

    let bestDist = cfg.range;
    const ray = new RAPIER.Ray({ x: ox, y: oy, z: oz }, { x: ndx, y: ndy, z: ndz });
    const envHit = this.world.castRay(ray, cfg.range, true, undefined, undefined, undefined, undefined, (col) => {
      for (const p of this.players.values()) {
        if (p.collider.handle === col.handle) return false;
      }
      return true;
    });
    if (envHit) bestDist = Math.min(bestDist, envHit.timeOfImpact);

    let hitPlayer: SandboxPlayer | null = null;
    let hitZone: 'head' | 'body' = 'body';

    for (const c of this.players.values()) {
      if (!c.alive || c.team === shooter.team || c.id === shooter.id) continue;
      const cp = c.body.translation();
      const feetY = cp.y - (PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS);
      const headY = feetY + (c.crouch ? 1.08 : 1.64);
      const bodyTopY = feetY + (c.crouch ? 0.92 : 1.42);

      // Head sphere
      const vx = ox - cp.x, vy = oy - headY, vz = oz - cp.z;
      const b = vx * ndx + vy * ndy + vz * ndz;
      const disc = b * b - (vx * vx + vy * vy + vz * vz - 0.21 * 0.21);
      if (disc >= 0) {
        const t = -b - Math.sqrt(disc);
        if (t >= 0 && t < bestDist) {
          bestDist = t;
          hitPlayer = c;
          hitZone = 'head';
        }
      }

      // Body cylinder
      const a = ndx * ndx + ndz * ndz;
      if (a > 1e-6) {
        const b2 = (ox - cp.x) * ndx + (oz - cp.z) * ndz;
        const c2 = (ox - cp.x) ** 2 + (oz - cp.z) ** 2 - 0.36 * 0.36;
        const disc2 = b2 * b2 - a * c2;
        if (disc2 >= 0) {
          const t2 = (-b2 - Math.sqrt(disc2)) / a;
          const yAt = oy + ndy * t2;
          if (t2 >= 0 && t2 < bestDist && yAt >= feetY && yAt <= bodyTopY) {
            bestDist = t2;
            hitPlayer = c;
            hitZone = 'body';
          }
        }
      }
    }

    const hitPoint: [number, number, number] = [ox + ndx * bestDist, oy + ndy * bestDist, oz + ndz * bestDist];
    let damage: number | undefined;
    let eliminated = false;

    if (hitPlayer) {
      damage = hitZone === 'head' ? cfg.headDamage : cfg.bodyDamage;
      hitPlayer.hp = Math.max(0, hitPlayer.hp - damage);
      if (hitPlayer.hp <= 0) {
        hitPlayer.alive = false;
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
    const clampedDt = Math.min(0.05, dt);
    const nowMs = performance.now();
    this.tick += 1;
    this.roundTimeRemaining = Math.max(0, this.roundTimeRemaining - clampedDt);

    const alphaSpawns = getTeamSpawns('alpha');
    const bravoSpawns = getTeamSpawns('bravo');

    for (const p of this.players.values()) {
      if (!p.alive && p.respawnAtMs !== null && nowMs >= p.respawnAtMs) {
        p.respawnAtMs = null;
        const sp = (p.team === 'alpha' ? alphaSpawns : bravoSpawns)[Math.floor(Math.random() * 5)];
        const ray = new RAPIER.Ray({ x: sp.x, y: 6.5, z: sp.z }, { x: 0, y: -1, z: 0 });
        const hit = this.world.castRay(ray, 9.0, true);
        const gy = hit ? 6.5 - hit.timeOfImpact : 3.5;
        p.body.setNextKinematicTranslation({ x: sp.x, y: gy + PLAYER_STANDING_HALF_HEIGHT + PLAYER_CAPSULE_RADIUS + 0.02, z: sp.z });
        p.hp = MAX_PLAYER_HP;
        p.ammo.rifle = WEAPONS.rifle.magSize;
        p.ammo.sidearm = WEAPONS.sidearm.magSize;
        p.alive = true;
      }
      if (!p.alive) continue;
      const input = p.isBot ? this.computeBotInput(p, nowMs, onShot) : localInput;
      this.applyInput(p, input, clampedDt, nowMs);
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
        vx: p.vx,
        vy: p.vy,
        vz: p.vz,
        yaw: p.yaw,
        pitch: p.pitch,
        crouch: p.crouch,
        sprint: p.sprint,
        ads: p.ads,
        weapon: p.weapon,
        hp: p.hp,
        ammo: p.ammo[p.weapon],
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

    let yaw = bot.team === 'alpha' ? -Math.PI / 2 : Math.PI / 2;
    let moveX = Math.sin(nowMs * 0.0018 + bot.botPhase) * 0.35;
    let moveZ = -0.8;

    if (enemy) {
      const ep = enemy.body.translation();
      const dx = ep.x - pos.x;
      const dz = ep.z - pos.z;
      yaw = Math.atan2(-dx, -dz);

      // Line of sight check -> shoot with fair human-like burst cadence & spread
      const len = Math.hypot(dx, ep.y - pos.y, dz) || 1;
      const ray = new RAPIER.Ray({ x: pos.x, y: pos.y + 0.5, z: pos.z }, { x: dx / len, y: (ep.y - pos.y) / len, z: dz / len });
      const wall = this.world.castRay(ray, len, true, undefined, undefined, undefined, undefined, (col) => {
        for (const p of this.players.values()) if (p.collider.handle === col.handle) return false;
        return true;
      });

      if (!wall && nowMs - bot.lastShotAt > 520) {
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
        moveZ = bestDist > 13 ? -0.55 : 0.15;
      }
    } else {
      const targetX = Math.sin(nowMs * 0.0005 + bot.botPhase) * 5;
      const dx = targetX - pos.x;
      const dz = laneZ - pos.z;
      yaw = Math.atan2(-dx, -dz);
    }

    // Wall-avoidance steering so bots navigate around containers/walls cleanly
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const aheadRay = new RAPIER.Ray({ x: pos.x, y: pos.y + 0.2, z: pos.z }, { x: fwdX, y: 0, z: fwdZ });
    const obstacle = this.world.castRay(aheadRay, 2.2, true, undefined, undefined, bot.collider);
    if (obstacle) {
      moveX = (bot.botPhase % 2 < 1 ? 1 : -1) * 0.9;
      moveZ = -0.25;
    }

    return {
      seq: 0,
      moveX,
      moveZ,
      yaw,
      pitch: 0,
      jump: false,
      sprint: !enemy,
      crouch: false,
      ads: Boolean(enemy),
      weapon: 'rifle',
      reload: bot.ammo.rifle <= 0
    };
  }

  private applyInput(p: SandboxPlayer, input: PlayerInputPacket, dt: number, nowMs: number): void {
    const pos = p.body.translation();

    p.yaw = input.yaw;
    p.pitch = input.pitch;
    p.crouch = input.crouch;
    p.ads = input.ads && !input.sprint;
    p.sprint = input.sprint && !input.crouch && !input.ads && (Math.abs(input.moveX) > 0.05 || Math.abs(input.moveZ) > 0.05);

    if (input.weapon !== p.weapon) {
      p.weapon = input.weapon;
    }
    p.reloadingUntil = 0;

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
    p.grounded = p.controller.computedGrounded();
    p.body.setNextKinematicTranslation({ x: pos.x + moved.x, y: pos.y + moved.y, z: pos.z + moved.z });
  }
}

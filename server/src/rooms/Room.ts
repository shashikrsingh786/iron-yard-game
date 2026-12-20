import { randomUUID } from 'node:crypto';
import type { Server } from 'socket.io';
import {
  DEFAULT_MATCH_CONFIG,
  INTERMISSION_DURATION_SEC,
  MAX_PLAYERS_PER_ROOM,
  MIN_PLAYERS_TO_START,
  RESPAWN_DURATION_SEC,
  ROUND_COUNTDOWN_SEC,
  SERVER_DT,
  SERVER_TICK_RATE,
  SNAPSHOT_RATE,
  WEAPONS,
  allocatePlayersToLobbies,
  getTeamSpawns,
  type AssassinEntry,
  type ClientToServerEvents,
  type FinalPlayerStat,
  type LobbyPlayerInfo,
  type MatchConfig,
  type PlayerInputPacket,
  type PlayerSnapshot,
  type RoomStatePayload,
  type RoundPhase,
  type ServerToClientEvents,
  type ShotRequestPacket,
  type TeamId,
  type TeamScores,
  type WorldSnapshot
} from '@wobble/shared';
import { PhysicsWorld } from '../physics/PhysicsWorld.js';

export interface RoomPlayer {
  id: string;
  socketId: string;
  reconnectToken: string;
  name: string;
  team: TeamId;
  lobbyId: string;
  isHost: boolean;
  ready: boolean;
  connected: boolean;
  kills: number;
  deaths: number;
  roundKills: number;
  roundDeaths: number;
  respawns: number;
  respawnAtMs: number | null;
  latestInput: PlayerInputPacket;
  inputBudget: number;
}

const RECONNECT_RESPAWN_MS = 2000;
// Allow two ticks of bunched packets while retaining the input rate limit.
const INPUTS_PER_TICK = Math.max(1, Math.round(125 / SERVER_TICK_RATE));
const MAX_INPUT_BURST = INPUTS_PER_TICK * 2;

const DEFAULT_INPUT: PlayerInputPacket = {
  seq: 0,
  moveX: 0,
  moveZ: 0,
  yaw: 0,
  pitch: 0,
  jump: false,
  sprint: false,
  crouch: false,
  ads: false,
  weapon: 'rifle',
  reload: false
};

export class Room {
  public readonly matchId: string;
  public readonly code: string;
  public phase: RoundPhase = 'lobby';
  public locked = false;
  public hostId = '';
  public config: MatchConfig = { ...DEFAULT_MATCH_CONFIG };
  public roundNumber = 0;
  public scores: TeamScores = { alpha: 0, bravo: 0 };
  public roundKills: TeamScores = { alpha: 0, bravo: 0 };
  public players = new Map<string, RoomPlayer>();

  private lobbyIds: string[] = [];
  private lobbyPhysics = new Map<string, PhysicsWorld>();

  private countdownRemaining = ROUND_COUNTDOWN_SEC;
  private intermissionRemaining = INTERMISSION_DURATION_SEC;
  private roundTimeRemaining = DEFAULT_MATCH_CONFIG.roundDurationMin * 60;
  private matchStartTimeMs = 0;

  private countdownTimer: NodeJS.Timeout | null = null;
  private intermissionTimer: NodeJS.Timeout | null = null;
  private tickTimer: NodeJS.Timeout | null = null;

  private tickCount = 0;
  private snapshotCounter = 0;
  private readonly snapshotEveryNTicks = Math.max(1, Math.round(SERVER_TICK_RATE / SNAPSHOT_RATE));

  // Optional override for fast automated testing (e.g. 2s intermission in tests)
  public intermissionDurationOverrideSec: number | null = null;

  constructor(
    code: string,
    config: Partial<MatchConfig> | undefined,
    private io: Server<ClientToServerEvents, ServerToClientEvents>,
    private onEmpty: (code: string) => void
  ) {
    this.matchId = randomUUID().slice(0, 10);
    this.code = code;
    if (config) this.applyConfig(config);
  }

  public applyConfig(partial: Partial<MatchConfig>): void {
    if (this.phase !== 'lobby' || this.locked) return;
    if (partial.teamAName !== undefined) {
      this.config.teamAName = partial.teamAName.trim().slice(0, 18) || 'Avengers';
    }
    if (partial.teamBName !== undefined) {
      this.config.teamBName = partial.teamBName.trim().slice(0, 18) || 'Destroyers';
    }
    if (partial.totalRounds !== undefined) {
      const r = Number(partial.totalRounds);
      if (Number.isFinite(r)) this.config.totalRounds = Math.max(1, Math.min(9, Math.round(r)));
    }
    if (partial.roundDurationMin !== undefined) {
      const m = Number(partial.roundDurationMin);
      if (Number.isFinite(m)) this.config.roundDurationMin = Math.max(0.05, Math.min(15, m));
    }
    this.broadcastRoomState();
  }

  private pickBalancedTeam(): TeamId {
    let alpha = 0;
    let bravo = 0;
    for (const p of this.players.values()) {
      if (p.team === 'alpha') alpha++;
      else bravo++;
    }
    return alpha <= bravo ? 'alpha' : 'bravo';
  }

  public addPlayer(socketId: string, name: string): RoomPlayer {
    const id = randomUUID().slice(0, 8);
    const reconnectToken = randomUUID();
    const isHost = this.players.size === 0;
    if (isHost) this.hostId = id;

    const rp: RoomPlayer = {
      id,
      socketId,
      reconnectToken,
      name: this.uniqueName(name),
      team: this.pickBalancedTeam(),
      lobbyId: 'lobby-1',
      isHost,
      ready: isHost,
      connected: true,
      kills: 0,
      deaths: 0,
      roundKills: 0,
      roundDeaths: 0,
      respawns: 0,
      respawnAtMs: null,
      latestInput: { ...DEFAULT_INPUT },
      inputBudget: MAX_INPUT_BURST
    };
    this.players.set(id, rp);
    this.broadcastRoomState();
    return rp;
  }

  private uniqueName(raw: string): string {
    const base = raw.trim().slice(0, 16) || 'Operator';
    const existing = new Set(Array.from(this.players.values()).map((p) => p.name.toLowerCase()));
    if (!existing.has(base.toLowerCase())) return base;
    let n = 2;
    while (existing.has(`${base}${n}`.toLowerCase())) n++;
    return `${base}${n}`;
  }

  public reconnectPlayer(token: string, newSocketId: string): RoomPlayer | null {
    for (const p of this.players.values()) {
      if (p.reconnectToken === token) {
        p.socketId = newSocketId;
        p.connected = true;

        // A disconnected player is marked dead so nobody shoots an empty
        // capsule. When they come back, give them a short re-awakening timer
        // instead of leaving them permanently dead.
        if (this.phase === 'playing') {
          const phys = this.lobbyPhysics.get(p.lobbyId);
          const sim = phys?.players.get(p.id);
          if (sim && !sim.alive) {
            p.respawnAtMs = Date.now() + RECONNECT_RESPAWN_MS;
            this.io.to(newSocketId).emit('player:respawning', {
              seconds: RECONNECT_RESPAWN_MS / 1000
            });
          }
        }

        this.broadcastRoomState();
        return p;
      }
    }
    return null;
  }

  public switchTeam(playerId: string, team: TeamId): void {
    if (this.phase !== 'lobby' || this.locked) return;
    const p = this.players.get(playerId);
    if (!p || p.team === team) return;
    p.team = team;
    this.broadcastRoomState();
  }

  public setReady(playerId: string, ready: boolean): void {
    if (this.phase !== 'lobby') return;
    const p = this.players.get(playerId);
    if (!p) return;
    p.ready = ready;
    this.broadcastRoomState();
  }

  public handleDisconnect(playerId: string, socketId?: string): void {
    const player = this.players.get(playerId);
    if (!player) return;
    // Ignore a stale disconnect from the socket that was already replaced by
    // a reconnect on a new tab/socket.
    if (socketId && player.socketId !== socketId) return;

    if (this.locked && this.phase !== 'match_end') {
      // Preserve player identity, stats, lobbyId, and team for reconnect
      player.connected = false;
      player.respawnAtMs = null;
      const phys = this.lobbyPhysics.get(player.lobbyId);
      const sim = phys?.players.get(playerId);
      if (sim) {
        sim.alive = false;
        sim.collider.setEnabled(false);
      }

      this.io.to(this.code).emit('match:player_left', {
        playerId: player.id,
        playerName: player.name,
        team: player.team
      });
      this.broadcastRoomState();
    } else {
      this.removePlayer(playerId);
    }
  }

  public removePlayer(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    this.players.delete(playerId);
    this.lobbyPhysics.get(player.lobbyId)?.removePlayer(playerId);

    if (this.players.size === 0) {
      this.stopTimers();
      this.onEmpty(this.code);
      return;
    }

    if (this.hostId === playerId) {
      const nextHost = Array.from(this.players.values())[0];
      if (nextHost) {
        nextHost.isHost = true;
        nextHost.ready = true;
        this.hostId = nextHost.id;
      }
    }

    if (this.phase === 'countdown' && this.players.size < MIN_PLAYERS_TO_START) {
      this.stopTimers();
      this.locked = false;
      this.phase = 'lobby';
    }
    this.broadcastRoomState();
  }

  public startMatch(requesterId: string): string | null {
    if (requesterId !== this.hostId) return 'Only the host can start the match.';
    if (this.phase !== 'lobby') return 'Match already in progress.';
    if (this.players.size < MIN_PLAYERS_TO_START) {
      return `Need at least ${MIN_PLAYERS_TO_START} players to start.`;
    }
    if (this.players.size > MAX_PLAYERS_PER_ROOM) {
      return `Maximum ${MAX_PLAYERS_PER_ROOM} players supported.`;
    }

    // Lock registration, teams, and lobby assignments
    this.locked = true;
    this.roundNumber = 1;
    this.scores = { alpha: 0, bravo: 0 };
    this.roundKills = { alpha: 0, bravo: 0 };
    this.matchStartTimeMs = Date.now();

    const playerIds = Array.from(this.players.keys());
    const { assignments, lobbies } = allocatePlayersToLobbies(playerIds);
    this.lobbyIds = lobbies.map((l) => l.lobbyId);

    for (const a of assignments) {
      const rp = this.players.get(a.playerId);
      if (!rp) continue;
      rp.team = a.team;
      rp.lobbyId = a.lobbyId;
      rp.kills = 0;
      rp.deaths = 0;
      rp.roundKills = 0;
      rp.roundDeaths = 0;
      rp.respawns = 0;
      rp.respawnAtMs = null;

      const sock = this.io.sockets.sockets.get(rp.socketId);
      if (sock) {
        sock.join(`${this.code}:${rp.lobbyId}`);
      }
    }

    const state = this.toStatePayload();
    for (const rp of this.players.values()) {
      this.io.to(rp.socketId).emit('lobby:assigned', {
        lobbyId: rp.lobbyId,
        team: rp.team,
        room: state
      });
    }
    this.io.to(this.code).emit('match:started', state);

    this.startRoundCountdown();
    return null;
  }

  private startRoundCountdown(): void {
    this.stopTimers();
    this.phase = 'countdown';
    this.countdownRemaining = ROUND_COUNTDOWN_SEC;
    this.io.to(this.code).emit('round:countdown', this.toStatePayload());

    this.countdownTimer = setInterval(() => {
      this.countdownRemaining -= 1;
      if (this.countdownRemaining <= 0) {
        if (this.countdownTimer) clearInterval(this.countdownTimer);
        this.countdownTimer = null;
        this.beginRound();
      } else {
        this.io.to(this.code).emit('round:countdown', this.toStatePayload());
      }
    }, 1000);
  }

  private beginRound(): void {
    this.phase = 'playing';
    this.tickCount = 0;
    this.snapshotCounter = 0;
    this.roundKills = { alpha: 0, bravo: 0 };
    this.roundTimeRemaining = Math.max(2, Math.round(this.config.roundDurationMin * 60));

    this.lobbyPhysics.clear();
    const alphaSpawns = getTeamSpawns('alpha');
    const bravoSpawns = getTeamSpawns('bravo');

    for (const lobbyId of this.lobbyIds) {
      const phys = new PhysicsWorld();
      this.lobbyPhysics.set(lobbyId, phys);

      let aIdx = 0;
      let bIdx = 0;
      for (const rp of this.players.values()) {
        if (rp.lobbyId !== lobbyId) continue;
        rp.roundKills = 0;
        rp.roundDeaths = 0;
        rp.respawnAtMs = null;
        const sp = rp.team === 'alpha'
          ? alphaSpawns[aIdx++ % alphaSpawns.length]
          : bravoSpawns[bIdx++ % bravoSpawns.length];
        rp.latestInput = { ...DEFAULT_INPUT, yaw: sp.yaw };
        const sim = phys.addPlayer(rp.id, rp.team, sp.x, sp.y, sp.z, sp.yaw);
        if (!rp.connected) {
          sim.alive = false;
          sim.collider.setEnabled(false);
        }
      }
    }

    this.io.to(this.code).emit('round:started', this.toStatePayload());

    this.tickTimer = setInterval(() => {
      this.stepSimulation();
    }, 1000 / SERVER_TICK_RATE);
  }

  public applyInput(playerId: string, input: PlayerInputPacket): void {
    const p = this.players.get(playerId);
    if (!p || this.phase !== 'playing' || p.inputBudget <= 0) return;
    p.inputBudget -= 1;
    // Packets can arrive together after a network delay. Keep the newest
    // direction and preserve short button presses until the next tick.
    const pending = p.latestInput;

    p.latestInput = {
      seq: Number.isSafeInteger(input.seq) ? input.seq : 0,
      moveX: Math.max(-1, Math.min(1, Number(input.moveX) || 0)),
      moveZ: Math.max(-1, Math.min(1, Number(input.moveZ) || 0)),
      yaw: Number(input.yaw) || 0,
      pitch: Number(input.pitch) || 0,
      jump: pending.jump || Boolean(input.jump),
      sprint: Boolean(input.sprint),
      crouch: Boolean(input.crouch),
      ads: Boolean(input.ads),
      weapon: input.weapon === 'sidearm' ? 'sidearm' : 'rifle',
      reload: (pending.weapon === input.weapon && pending.reload) || Boolean(input.reload)
    };
  }

  public handleShoot(playerId: string, shot: ShotRequestPacket): void {
    if (this.phase !== 'playing') return;
    const rp = this.players.get(playerId);
    if (!rp) return;
    const phys = this.lobbyPhysics.get(rp.lobbyId);
    const sim = phys?.players.get(playerId);
    if (!phys || !sim || !sim.alive) return;

    const nowMs = Date.now();
    const weapon = shot.weapon === 'sidearm' ? 'sidearm' : 'rifle';
    const cfg = WEAPONS[weapon];

    if (sim.weapon !== weapon) return;
    if (sim.reloadingUntil > nowMs) return;
    if (sim.ammo[weapon] <= 0) return;
    if (nowMs - sim.lastShotAt < cfg.fireIntervalMs * 0.85) return;

    sim.lastShotAt = nowMs;
    // A shot only counts once it passes the weapon, ammo and reload checks.
    sim.ammo[weapon] -= 1;

    const eye = phys.getEyePosition(sim);
    const originDist = Math.hypot(shot.originX - eye.x, shot.originY - eye.y, shot.originZ - eye.z);
    const ox = originDist < 1.5 ? shot.originX : eye.x;
    const oy = originDist < 1.5 ? shot.originY : eye.y;
    const oz = originDist < 1.5 ? shot.originZ : eye.z;

    const res = phys.castWeaponRay(sim, ox, oy, oz, shot.dirX, shot.dirY, shot.dirZ, weapon);
    let eliminated = false;
    let victimName: string | undefined;

    if (res.hitPlayerId && res.damage) {
      const victimSim = phys.players.get(res.hitPlayerId);
      const victimRp = this.players.get(res.hitPlayerId);
      if (victimSim && victimSim.alive && victimRp) {
        victimSim.hp = Math.max(0, victimSim.hp - res.damage);
        if (victimSim.hp <= 0) {
          victimSim.alive = false;
          victimSim.collider.setEnabled(false);
          eliminated = true;
          victimName = victimRp.name;

          rp.kills += 1;
          rp.roundKills += 1;
          this.roundKills[rp.team] += 1;

          victimRp.deaths += 1;
          victimRp.roundDeaths += 1;

          // Schedule 5-second respawn in original lobby & team
          victimRp.respawnAtMs = nowMs + RESPAWN_DURATION_SEC * 1000;
          this.io.to(victimRp.socketId).emit('player:respawning', {
            seconds: RESPAWN_DURATION_SEC
          });

          // Broadcast global kill feed across ALL lobbies
          this.io.to(this.code).emit('killfeed:new', {
            id: randomUUID().slice(0, 8),
            killerId: rp.id,
            killerName: rp.name,
            killerTeam: rp.team,
            victimId: victimRp.id,
            victimName: victimRp.name,
            victimTeam: victimRp.team,
            headshot: res.hitZone === 'head',
            timestamp: nowMs
          });
        }
      }
    }

    // Visual shot tracer stays isolated to shooter's lobby
    this.io.to(`${this.code}:${rp.lobbyId}`).emit('match:shot', {
      shooterId: rp.id,
      shooterTeam: rp.team,
      lobbyId: rp.lobbyId,
      weapon,
      origin: [ox, oy, oz],
      hitPoint: res.hitPoint,
      hitPlayerId: res.hitPlayerId,
      hitZone: res.hitZone,
      damage: res.damage,
      eliminated,
      victimId: res.hitPlayerId,
      victimName,
      killerName: rp.name
    });
  }

  private stepSimulation(): void {
    if (this.phase !== 'playing') return;

    const nowMs = Date.now();
    this.tickCount += 1;
    this.roundTimeRemaining = Math.max(0, this.roundTimeRemaining - SERVER_DT);

    // Process 5-second respawns & lobby physics
    const alphaSpawns = getTeamSpawns('alpha');
    const bravoSpawns = getTeamSpawns('bravo');

    for (const [lobbyId, phys] of this.lobbyPhysics.entries()) {
      for (const rp of this.players.values()) {
        if (rp.lobbyId !== lobbyId) continue;
        const sim = phys.players.get(rp.id);
        if (!sim) continue;

        rp.inputBudget = Math.min(MAX_INPUT_BURST, rp.inputBudget + INPUTS_PER_TICK);
        if (!sim.alive && rp.connected && rp.respawnAtMs !== null && nowMs >= rp.respawnAtMs) {
          rp.respawnAtMs = null;
          rp.respawns += 1;
          const spawns = rp.team === 'alpha' ? alphaSpawns : bravoSpawns;
          const sp = spawns[Math.floor(Math.random() * spawns.length)];
          rp.latestInput = { ...DEFAULT_INPUT, yaw: sp.yaw };
          phys.respawnPlayer(sim, sp.x, sp.y, sp.z, sp.yaw);
          this.io.to(rp.socketId).emit('player:respawned');
        }

        if (sim.alive) {
          phys.applyPlayerInput(sim, rp.latestInput, SERVER_DT, nowMs);
          rp.latestInput.jump = false;
          rp.latestInput.reload = false;
        }
      }
      phys.step(SERVER_DT);
    }

    if (this.roundTimeRemaining <= 0) {
      this.endRound();
      return;
    }

    this.snapshotCounter += 1;
    if (this.snapshotCounter >= this.snapshotEveryNTicks) {
      this.snapshotCounter = 0;
      this.broadcastLobbySnapshots(nowMs);
    }
  }

  private getRoundTopAssassins(limit = 5): AssassinEntry[] {
    return Array.from(this.players.values())
      .sort((a, b) => {
        if (b.roundKills !== a.roundKills) return b.roundKills - a.roundKills;
        if (a.roundDeaths !== b.roundDeaths) return a.roundDeaths - b.roundDeaths;
        return a.name.localeCompare(b.name);
      })
      .slice(0, limit)
      .map((p, idx) => ({
        rank: idx + 1,
        playerId: p.id,
        name: p.name,
        team: p.team,
        kills: p.roundKills,
        deaths: p.roundDeaths
      }));
  }

  private getOverallTopAssassins(limit = 5): AssassinEntry[] {
    return Array.from(this.players.values())
      .sort((a, b) => {
        if (b.kills !== a.kills) return b.kills - a.kills;
        if (a.deaths !== b.deaths) return a.deaths - b.deaths;
        return a.name.localeCompare(b.name);
      })
      .slice(0, limit)
      .map((p, idx) => ({
        rank: idx + 1,
        playerId: p.id,
        name: p.name,
        team: p.team,
        kills: p.kills,
        deaths: p.deaths
      }));
  }

  private endRound(): void {
    this.stopTimers();

    // Cancel any pending respawn timers immediately
    for (const rp of this.players.values()) {
      rp.respawnAtMs = null;
    }

    const winnerTeam: TeamId | 'draw' =
      this.roundKills.alpha > this.roundKills.bravo
        ? 'alpha'
        : this.roundKills.bravo > this.roundKills.alpha
          ? 'bravo'
          : 'draw';

    if (winnerTeam === 'alpha') this.scores.alpha += 1;
    else if (winnerTeam === 'bravo') this.scores.bravo += 1;

    const topAssassins = this.getRoundTopAssassins(5);

    // Final round proceeds directly to match_end without another intermission
    if (this.roundNumber >= this.config.totalRounds) {
      this.finishMatch();
      return;
    }

    // Start 45-second intermission before next round
    this.phase = 'intermission';
    this.intermissionRemaining =
      this.intermissionDurationOverrideSec ?? INTERMISSION_DURATION_SEC;

    this.io.to(this.code).emit('intermission:started', {
      roundNumber: this.roundNumber,
      totalRounds: this.config.totalRounds,
      winnerTeam,
      scores: { ...this.scores },
      roundKills: { ...this.roundKills },
      intermissionSeconds: this.intermissionRemaining,
      topAssassins,
      config: { ...this.config }
    });
    this.broadcastRoomState();

    this.intermissionTimer = setInterval(() => {
      this.intermissionRemaining -= 1;
      this.io.to(this.code).emit('intermission:tick', this.intermissionRemaining);
      if (this.intermissionRemaining <= 0) {
        if (this.intermissionTimer) clearInterval(this.intermissionTimer);
        this.intermissionTimer = null;
        this.roundNumber += 1;
        this.startRoundCountdown();
      }
    }, 1000);
  }

  private finishMatch(): void {
    this.stopTimers();
    this.phase = 'match_end';

    // Champion is strictly determined by most round wins
    const winnerTeam: TeamId | 'draw' =
      this.scores.alpha > this.scores.bravo
        ? 'alpha'
        : this.scores.bravo > this.scores.alpha
          ? 'bravo'
          : 'draw';

    const leaderboard: FinalPlayerStat[] = Array.from(this.players.values())
      .sort((a, b) => {
        if (b.kills !== a.kills) return b.kills - a.kills;
        if (a.deaths !== b.deaths) return a.deaths - b.deaths;
        return a.name.localeCompare(b.name);
      })
      .map((p, idx) => ({
        rank: idx + 1,
        playerId: p.id,
        name: p.name,
        team: p.team,
        lobbyId: p.lobbyId,
        kills: p.kills,
        deaths: p.deaths,
        kd: p.deaths === 0 ? p.kills.toFixed(2) : (p.kills / p.deaths).toFixed(2),
        respawns: p.respawns,
        connected: p.connected
      }));

    const totalEliminations = Array.from(this.players.values()).reduce((sum, p) => sum + p.kills, 0);
    const totalDurationSec = Math.round((Date.now() - this.matchStartTimeMs) / 1000);

    this.io.to(this.code).emit('match:completed', {
      winnerTeam,
      scores: { ...this.scores },
      config: { ...this.config },
      totalRoundsPlayed: this.roundNumber,
      totalDurationSec,
      totalEliminations,
      totalPlayers: this.players.size,
      topAssassins: this.getOverallTopAssassins(5),
      leaderboard
    });
    this.broadcastRoomState();
  }

  public rematch(requesterId: string): void {
    if (requesterId !== this.hostId) return;
    if (this.phase !== 'match_end') return;
    this.stopTimers();
    this.lobbyPhysics.clear();
    this.lobbyIds = [];
    this.phase = 'lobby';
    this.locked = false;
    this.roundNumber = 0;
    this.scores = { alpha: 0, bravo: 0 };
    this.roundKills = { alpha: 0, bravo: 0 };
    for (const p of Array.from(this.players.values())) {
      if (!p.connected) {
        this.players.delete(p.id);
      } else {
        p.ready = p.isHost;
        p.kills = 0;
        p.deaths = 0;
        p.roundKills = 0;
        p.roundDeaths = 0;
        p.respawns = 0;
        p.respawnAtMs = null;
        p.lobbyId = 'lobby-1';
      }
    }
    this.io.to(this.code).emit('match:returned_lobby', this.toStatePayload());
  }

  private broadcastLobbySnapshots(nowMs: number): void {
    for (const [lobbyId, phys] of this.lobbyPhysics.entries()) {
      const players: PlayerSnapshot[] = [];
      for (const rp of this.players.values()) {
        if (rp.lobbyId !== lobbyId) continue;
        const sim = phys.players.get(rp.id);
        if (!sim) continue;
        const pos = sim.body.translation();
        const respawnRemainingSec =
          !sim.alive && rp.respawnAtMs !== null
            ? Math.max(0, Number(((rp.respawnAtMs - nowMs) / 1000).toFixed(1)))
            : 0;

        players.push({
          id: rp.id,
          team: rp.team,
          lastInputSeq: rp.latestInput.seq,
          grounded: sim.grounded,
          x: Number(pos.x.toFixed(3)),
          y: Number(pos.y.toFixed(3)),
          z: Number(pos.z.toFixed(3)),
          vx: Number(sim.vx.toFixed(2)),
          vy: Number(sim.vy.toFixed(2)),
          vz: Number(sim.vz.toFixed(2)),
          yaw: Number(sim.yaw.toFixed(3)),
          pitch: Number(sim.pitch.toFixed(3)),
          crouch: sim.crouch,
          sprint: sim.sprint,
          ads: sim.ads,
          weapon: sim.weapon,
          hp: sim.hp,
          ammo: sim.ammo[sim.weapon],
          reserveAmmo: sim.reserve[sim.weapon],
          reloading: sim.reloadingUntil > 0 && nowMs < sim.reloadingUntil,
          alive: sim.alive,
          respawnRemainingSec,
          connected: rp.connected
        });
      }

      const snapshot: WorldSnapshot = {
        tick: this.tickCount,
        serverTime: nowMs,
        lobbyId,
        roundNumber: this.roundNumber,
        totalRounds: this.config.totalRounds,
        roundTimeRemainingSec: Number(this.roundTimeRemaining.toFixed(1)),
        scores: { ...this.scores },
        roundKills: { ...this.roundKills },
        players
      };

      this.io.to(`${this.code}:${lobbyId}`).emit('match:snapshot', snapshot);
    }
  }

  private toLobbyPlayers(): LobbyPlayerInfo[] {
    return Array.from(this.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      team: p.team,
      lobbyId: p.lobbyId,
      isHost: p.isHost,
      ready: p.ready,
      connected: p.connected,
      kills: p.kills,
      deaths: p.deaths,
      roundKills: p.roundKills,
      roundDeaths: p.roundDeaths,
      respawns: p.respawns
    }));
  }

  public toStatePayload(): RoomStatePayload {
    return {
      matchId: this.matchId,
      code: this.code,
      phase: this.phase,
      locked: this.locked,
      config: { ...this.config },
      hostId: this.hostId,
      roundNumber: this.roundNumber,
      scores: { ...this.scores },
      roundKills: { ...this.roundKills },
      countdownSeconds: this.countdownRemaining,
      intermissionSeconds: this.intermissionRemaining,
      lobbyCount: Math.max(1, this.lobbyIds.length || Math.ceil(this.players.size / 10)),
      players: this.toLobbyPlayers()
    };
  }

  public broadcastRoomState(): void {
    this.io.to(this.code).emit('room:state', this.toStatePayload());
  }

  public stopTimers(): void {
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
    if (this.intermissionTimer) {
      clearInterval(this.intermissionTimer);
      this.intermissionTimer = null;
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }
}

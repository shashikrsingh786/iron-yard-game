import type { TeamId, WeaponId } from './constants.js';

export type RoundPhase = 'lobby' | 'countdown' | 'playing' | 'intermission' | 'match_end';
export type HitZone = 'head' | 'body';

export interface MatchConfig {
  teamAName: string;
  teamBName: string;
  totalRounds: number;
  roundDurationMin: number;
}

export interface LobbyPlayerInfo {
  id: string;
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
}

export interface TeamScores {
  alpha: number;
  bravo: number;
}

export interface RoomStatePayload {
  matchId: string;
  code: string;
  phase: RoundPhase;
  locked: boolean;
  config: MatchConfig;
  hostId: string;
  roundNumber: number;
  scores: TeamScores;
  roundKills: TeamScores;
  countdownSeconds: number;
  intermissionSeconds: number;
  lobbyCount: number;
  players: LobbyPlayerInfo[];
}

export interface PlayerInputPacket {
  seq: number;
  moveX: number;
  moveZ: number;
  yaw: number;
  pitch: number;
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
  ads: boolean;
  weapon: WeaponId;
  reload: boolean;
}

export interface ShotRequestPacket {
  seq: number;
  weapon: WeaponId;
  originX: number;
  originY: number;
  originZ: number;
  dirX: number;
  dirY: number;
  dirZ: number;
}

export interface PlayerSnapshot {
  id: string;
  /** Last movement command simulated on the server. Offline frames omit it. */
  lastInputSeq?: number;
  grounded?: boolean;
  team: TeamId;
  x: number;
  y: number;
  z: number;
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
  ammo: number;
  reserveAmmo: number;
  reloading: boolean;
  alive: boolean;
  respawnRemainingSec: number;
  connected: boolean;
}

export interface WorldSnapshot {
  tick: number;
  serverTime: number;
  lobbyId: string;
  roundNumber: number;
  totalRounds: number;
  roundTimeRemainingSec: number;
  scores: TeamScores;
  roundKills: TeamScores;
  players: PlayerSnapshot[];
}

export interface ShotConfirmedEvent {
  shooterId: string;
  shooterTeam: TeamId;
  lobbyId: string;
  weapon: WeaponId;
  origin: [number, number, number];
  hitPoint: [number, number, number];
  hitPlayerId?: string;
  hitZone?: HitZone;
  damage?: number;
  eliminated?: boolean;
  victimId?: string;
  victimName?: string;
  killerName?: string;
}

export interface KillFeedEvent {
  id: string;
  killerId: string;
  killerName: string;
  killerTeam: TeamId;
  victimId: string;
  victimName: string;
  victimTeam: TeamId;
  headshot: boolean;
  timestamp: number;
}

export interface AssassinEntry {
  rank: number;
  playerId: string;
  name: string;
  team: TeamId;
  kills: number;
  deaths: number;
}

export interface FinalPlayerStat {
  rank: number;
  playerId: string;
  name: string;
  team: TeamId;
  lobbyId: string;
  kills: number;
  deaths: number;
  kd: string;
  respawns: number;
  connected: boolean;
}

export interface IntermissionPayload {
  roundNumber: number;
  totalRounds: number;
  winnerTeam: TeamId | 'draw';
  scores: TeamScores;
  roundKills: TeamScores;
  intermissionSeconds: number;
  topAssassins: AssassinEntry[];
  config: MatchConfig;
}

export interface MatchEndPayload {
  winnerTeam: TeamId | 'draw';
  scores: TeamScores;
  config: MatchConfig;
  totalRoundsPlayed: number;
  totalDurationSec: number;
  totalEliminations: number;
  totalPlayers: number;
  topAssassins: AssassinEntry[];
  leaderboard: FinalPlayerStat[];
}

export interface PlayerLeftFeedEvent {
  playerId: string;
  playerName: string;
  team: TeamId;
}

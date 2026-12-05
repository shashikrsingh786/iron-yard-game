export const SERVER_TICK_RATE = 30;
export const SERVER_DT = 1 / SERVER_TICK_RATE;
// One snapshot per simulation tick keeps remote interpolation even and responsive.
export const SNAPSHOT_RATE = 30;

export const MAX_PLAYERS_PER_LOBBY = 10;
export const MAX_PLAYERS_PER_ROOM = 60;
export const MIN_PLAYERS_TO_START = 2;
export const ROOM_CODE_LENGTH = 6;

export const RESPAWN_DURATION_SEC = 5;
export const INTERMISSION_DURATION_SEC = 45;
export const ROUND_COUNTDOWN_SEC = 4;
export const KILLFEED_DURATION_MS = 5000;
export const KILLFEED_MAX_ITEMS = 6;

export const DEFAULT_MATCH_CONFIG = {
  teamAName: 'Avengers',
  teamBName: 'Destroyers',
  totalRounds: 3,
  roundDurationMin: 5
};

export const PLAYER_CAPSULE_RADIUS = 0.28;
export const PLAYER_STANDING_HALF_HEIGHT = 0.46;
export const PLAYER_CROUCH_HALF_HEIGHT = 0.24;
export const STANDING_EYE_HEIGHT = 1.52;
export const CROUCH_EYE_HEIGHT = 0.98;
export const MAX_PLAYER_HP = 150;

export const WALK_SPEED = 5.8;
export const SPRINT_SPEED = 8.2;
export const CROUCH_SPEED = 3.4;
export const ADS_SPEED = 3.8;
export const GROUND_ACCEL = 48.0;
export const AIR_ACCEL = 14.0;
export const JUMP_IMPULSE = 6.9;
export const JUMP_COOLDOWN_MS = 550;
export const GRAVITY_Y = -22.0;

export type WeaponId = 'rifle' | 'sidearm';

export interface WeaponConfig {
  id: WeaponId;
  name: string;
  bodyDamage: number;
  headDamage: number;
  fireIntervalMs: number;
  automatic: boolean;
  magSize: number;
  reloadMs: number;
  hipSpread: number;
  adsSpread: number;
  sprintSpread: number;
  recoilPitch: number;
  recoilYawMax: number;
  adsRecoilMult: number;
  range: number;
}

export const WEAPONS: Record<WeaponId, WeaponConfig> = {
  rifle: {
    id: 'rifle',
    name: 'VX-14 Carbine',
    bodyDamage: 16,
    headDamage: 28,
    fireIntervalMs: 105,
    automatic: true,
    magSize: 30,
    reloadMs: 1750,
    hipSpread: 0.018,
    adsSpread: 0.0025,
    sprintSpread: 0.065,
    recoilPitch: 0.012,
    recoilYawMax: 0.0045,
    adsRecoilMult: 0.55,
    range: 120
  },
  sidearm: {
    id: 'sidearm',
    name: 'K9 Pistol',
    bodyDamage: 22,
    headDamage: 38,
    fireIntervalMs: 165,
    automatic: false,
    magSize: 12,
    reloadMs: 1200,
    hipSpread: 0.012,
    adsSpread: 0.002,
    sprintSpread: 0.05,
    recoilPitch: 0.016,
    recoilYawMax: 0.0035,
    adsRecoilMult: 0.6,
    range: 90
  }
};

export const TEAMS = {
  alpha: {
    id: 'alpha' as const,
    name: 'Avengers',
    hex: '#3b82f6',
    accentHex: '#93c5fd',
    badge: '▲'
  },
  bravo: {
    id: 'bravo' as const,
    name: 'Destroyers',
    hex: '#f97316',
    accentHex: '#fdba74',
    badge: '◆'
  }
};

export type TeamId = keyof typeof TEAMS;

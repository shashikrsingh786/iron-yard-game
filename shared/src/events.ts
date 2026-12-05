import type { TeamId } from './constants.js';
import type {
  IntermissionPayload,
  KillFeedEvent,
  MatchConfig,
  MatchEndPayload,
  PlayerInputPacket,
  PlayerLeftFeedEvent,
  RoomStatePayload,
  ShotConfirmedEvent,
  ShotRequestPacket,
  WorldSnapshot
} from './types.js';

export interface CreateRoomRequest {
  playerName: string;
  config?: Partial<MatchConfig>;
}

export interface JoinRoomRequest {
  roomCode: string;
  playerName: string;
  reconnectToken?: string;
}

export interface RoomJoinedResponse {
  ok: boolean;
  error?: string;
  playerId?: string;
  reconnectToken?: string;
  room?: RoomStatePayload;
}

export interface ClientToServerEvents {
  'room:create': (
    payload: CreateRoomRequest,
    ack: (res: RoomJoinedResponse) => void
  ) => void;
  'room:join': (
    payload: JoinRoomRequest,
    ack: (res: RoomJoinedResponse) => void
  ) => void;
  'room:leave': () => void;
  'room:ready': (ready: boolean) => void;
  'room:config': (config: Partial<MatchConfig>) => void;
  'room:switch_team': (team: TeamId) => void;
  'room:start': () => void;
  'room:rematch': () => void;
  'player:input': (input: PlayerInputPacket) => void;
  'player:shoot': (shot: ShotRequestPacket) => void;
}

export interface ServerToClientEvents {
  'room:state': (state: RoomStatePayload) => void;
  'room:error': (message: string) => void;
  'match:started': (room: RoomStatePayload) => void;
  'lobby:assigned': (payload: { lobbyId: string; team: TeamId; room: RoomStatePayload }) => void;
  'round:countdown': (room: RoomStatePayload) => void;
  'round:started': (room: RoomStatePayload) => void;
  'match:snapshot': (snapshot: WorldSnapshot) => void;
  'match:shot': (shot: ShotConfirmedEvent) => void;
  'killfeed:new': (event: KillFeedEvent) => void;
  'player:respawning': (payload: { seconds: number }) => void;
  'player:respawned': () => void;
  'match:player_left': (ev: PlayerLeftFeedEvent) => void;
  'intermission:started': (payload: IntermissionPayload) => void;
  'intermission:tick': (secondsRemaining: number) => void;
  'match:completed': (payload: MatchEndPayload) => void;
  'match:returned_lobby': (room: RoomStatePayload) => void;
}

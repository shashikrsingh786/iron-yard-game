import { io, type Socket } from 'socket.io-client';
import { clearRoomSession, saveRoomSession } from './sessionStore.js';
import type {
  ClientToServerEvents,
  IntermissionPayload,
  KillFeedEvent,
  MatchConfig,
  MatchEndPayload,
  PlayerInputPacket,
  PlayerLeftFeedEvent,
  RoomJoinedResponse,
  RoomStatePayload,
  ServerToClientEvents,
  ShotConfirmedEvent,
  ShotRequestPacket,
  TeamId,
  WorldSnapshot
} from '@wobble/shared';

export interface NetworkCallbacks {
  onRoomState: (room: RoomStatePayload) => void;
  onRoomError: (message: string) => void;
  onLobbyAssigned: (payload: { lobbyId: string; team: TeamId; room: RoomStatePayload }) => void;
  onRoundCountdown: (room: RoomStatePayload) => void;
  onRoundStarted: (room: RoomStatePayload) => void;
  onSnapshot: (snapshot: WorldSnapshot) => void;
  onShotConfirmed: (shot: ShotConfirmedEvent) => void;
  onKillFeed: (event: KillFeedEvent) => void;
  onRespawning: (seconds: number) => void;
  onRespawned: () => void;
  onPlayerLeft: (ev: PlayerLeftFeedEvent) => void;
  onIntermissionStarted: (payload: IntermissionPayload) => void;
  onIntermissionTick: (secondsRemaining: number) => void;
  onMatchCompleted: (payload: MatchEndPayload) => void;
  onReturnedLobby: (room: RoomStatePayload) => void;
}

export class NetworkClient {
  private socket: Socket<ServerToClientEvents, ClientToServerEvents>;
  public playerId: string | null = null;
  public reconnectToken: string | null = null;
  public currentRoomCode: string | null = null;
  public lobbyId = 'lobby-1';

  constructor(private callbacks: NetworkCallbacks) {
    this.socket = io({
      autoConnect: true,
      transports: ['websocket', 'polling']
    });

    this.socket.on('room:state', (s) => this.callbacks.onRoomState(s));
    this.socket.on('room:error', (m) => this.callbacks.onRoomError(m));
    this.socket.on('lobby:assigned', (p) => {
      this.lobbyId = p.lobbyId;
      this.callbacks.onLobbyAssigned(p);
    });
    this.socket.on('round:countdown', (r) => this.callbacks.onRoundCountdown(r));
    this.socket.on('round:started', (r) => this.callbacks.onRoundStarted(r));
    this.socket.on('match:snapshot', (snap) => this.callbacks.onSnapshot(snap));
    this.socket.on('match:shot', (shot) => this.callbacks.onShotConfirmed(shot));
    this.socket.on('killfeed:new', (ev) => this.callbacks.onKillFeed(ev));
    this.socket.on('player:respawning', (p) => this.callbacks.onRespawning(p.seconds));
    this.socket.on('player:respawned', () => this.callbacks.onRespawned());
    this.socket.on('match:player_left', (ev) => this.callbacks.onPlayerLeft(ev));
    this.socket.on('intermission:started', (p) => this.callbacks.onIntermissionStarted(p));
    this.socket.on('intermission:tick', (sec) => this.callbacks.onIntermissionTick(sec));
    this.socket.on('match:completed', (p) => this.callbacks.onMatchCompleted(p));
    this.socket.on('match:returned_lobby', (r) => this.callbacks.onReturnedLobby(r));
  }

  public createRoom(playerName: string, config?: Partial<MatchConfig>): Promise<RoomJoinedResponse> {
    return new Promise((resolve) => {
      this.socket.emit('room:create', { playerName, config }, (res) => {
        if (res.ok && res.playerId) {
          this.playerId = res.playerId;
          this.reconnectToken = res.reconnectToken ?? null;
          this.rememberSession(res, playerName);
        }
        resolve(res);
      });
    });
  }

  public joinRoom(
    roomCode: string,
    playerName: string,
    reconnectToken: string | undefined = this.reconnectToken ?? undefined
  ): Promise<RoomJoinedResponse> {
    return new Promise((resolve) => {
      this.socket.emit(
        'room:join',
        { roomCode, playerName, reconnectToken },
        (res) => {
          if (res.ok && res.playerId) {
            this.playerId = res.playerId;
            this.reconnectToken = res.reconnectToken ?? null;
            this.rememberSession(res, playerName);
          }
          resolve(res);
        }
      );
    });
  }

  public leaveRoom(): void {
    this.socket.emit('room:leave');
    this.playerId = null;
    this.reconnectToken = null;
    this.currentRoomCode = null;
    clearRoomSession();
  }

  private rememberSession(res: RoomJoinedResponse, playerName: string): void {
    if (!res.ok || !res.playerId || !res.reconnectToken || !res.room) return;
    this.currentRoomCode = res.room.code;
    saveRoomSession({
      roomCode: res.room.code,
      playerId: res.playerId,
      reconnectToken: res.reconnectToken,
      playerName
    });
  }

  public setReady(ready: boolean): void {
    this.socket.emit('room:ready', ready);
  }

  public updateConfig(config: Partial<MatchConfig>): void {
    this.socket.emit('room:config', config);
  }

  public switchTeam(team: TeamId): void {
    this.socket.emit('room:switch_team', team);
  }

  public startMatch(): void {
    this.socket.emit('room:start');
  }

  public rematch(): void {
    this.socket.emit('room:rematch');
  }

  public sendInput(input: PlayerInputPacket): void {
    this.socket.emit('player:input', input);
  }

  public sendShoot(shot: ShotRequestPacket): void {
    this.socket.emit('player:shoot', shot);
  }
}

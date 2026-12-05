import type { Server } from 'socket.io';
import {
  MAX_PLAYERS_PER_ROOM,
  ROOM_CODE_LENGTH,
  type ClientToServerEvents,
  type MatchConfig,
  type ServerToClientEvents
} from '@wobble/shared';
import { Room, type RoomPlayer } from './Room.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export class RoomManager {
  private rooms = new Map<string, Room>();

  constructor(private io: Server<ClientToServerEvents, ServerToClientEvents>) {}

  public generateRoomCode(): string {
    let code = '';
    do {
      code = Array.from(
        { length: ROOM_CODE_LENGTH },
        () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
      ).join('');
    } while (this.rooms.has(code));
    return code;
  }

  public createRoom(
    socketId: string,
    playerName: string,
    config?: Partial<MatchConfig>
  ): { room: Room; player: RoomPlayer } {
    const code = this.generateRoomCode();
    const room = new Room(code, config, this.io, (emptyCode) => {
      this.rooms.delete(emptyCode);
    });
    this.rooms.set(code, room);
    const player = room.addPlayer(socketId, playerName);
    return { room, player };
  }

  public joinRoom(
    roomCode: string,
    socketId: string,
    playerName: string,
    reconnectToken?: string
  ): { ok: true; room: Room; player: RoomPlayer } | { ok: false; error: string } {
    const normalized = roomCode.trim().toUpperCase();
    const room = this.rooms.get(normalized);
    if (!room) {
      return { ok: false, error: 'Room not found. Check the 6-character code.' };
    }

    if (reconnectToken) {
      const existing = room.reconnectPlayer(reconnectToken, socketId);
      if (existing) {
        return { ok: true, room, player: existing };
      }
    }

    if (room.locked || room.phase !== 'lobby') {
      return { ok: false, error: 'Match is locked and in progress. Please wait for the next match.' };
    }

    if (room.players.size >= MAX_PLAYERS_PER_ROOM) {
      return { ok: false, error: `Match is full (${MAX_PLAYERS_PER_ROOM}/${MAX_PLAYERS_PER_ROOM}).` };
    }

    const player = room.addPlayer(socketId, playerName);
    return { ok: true, room, player };
  }

  public getRoom(code: string): Room | undefined {
    return this.rooms.get(code.trim().toUpperCase());
  }

  public getRoomCount(): number {
    return this.rooms.size;
  }

  public shutdown(): void {
    for (const room of this.rooms.values()) {
      room.stopTimers();
    }
    this.rooms.clear();
  }
}

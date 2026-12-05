import type { Server, Socket } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@wobble/shared';
import type { RoomManager } from '../rooms/RoomManager.js';

interface SocketSession {
  roomCode: string;
  playerId: string;
}

export function registerSocketHandlers(
  io: Server<ClientToServerEvents, ServerToClientEvents>,
  roomManager: RoomManager
): void {
  const sessions = new Map<string, SocketSession>();

  const leaveCurrentRoom = (socket: Socket<ClientToServerEvents, ServerToClientEvents>) => {
    const sess = sessions.get(socket.id);
    if (!sess) return;
    sessions.delete(socket.id);
    const room = roomManager.getRoom(sess.roomCode);
    const player = room?.players.get(sess.playerId);
    if (player) {
      socket.leave(`${sess.roomCode}:${player.lobbyId}`);
    }
    socket.leave(sess.roomCode);
    room?.removePlayer(sess.playerId);
  };

  io.on('connection', (socket) => {
    socket.on('room:create', (payload, ack) => {
      leaveCurrentRoom(socket);
      const { room, player } = roomManager.createRoom(
        socket.id,
        payload.playerName,
        payload.config
      );
      sessions.set(socket.id, { roomCode: room.code, playerId: player.id });
      socket.join(room.code);
      ack({
        ok: true,
        playerId: player.id,
        reconnectToken: player.reconnectToken,
        room: room.toStatePayload()
      });
    });

    socket.on('room:join', (payload, ack) => {
      leaveCurrentRoom(socket);
      const res = roomManager.joinRoom(
        payload.roomCode,
        socket.id,
        payload.playerName,
        payload.reconnectToken
      );
      if (!res.ok) {
        ack({ ok: false, error: res.error });
        return;
      }
      sessions.set(socket.id, { roomCode: res.room.code, playerId: res.player.id });
      socket.join(res.room.code);
      if (res.room.locked) {
        socket.join(`${res.room.code}:${res.player.lobbyId}`);
      }
      ack({
        ok: true,
        playerId: res.player.id,
        reconnectToken: res.player.reconnectToken,
        room: res.room.toStatePayload()
      });
    });

    socket.on('room:leave', () => leaveCurrentRoom(socket));

    socket.on('room:ready', (ready) => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      roomManager.getRoom(sess.roomCode)?.setReady(sess.playerId, Boolean(ready));
    });

    socket.on('room:config', (config) => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      const room = roomManager.getRoom(sess.roomCode);
      if (room && room.hostId === sess.playerId) {
        room.applyConfig(config);
      }
    });

    socket.on('room:switch_team', (team) => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      if (team === 'alpha' || team === 'bravo') {
        roomManager.getRoom(sess.roomCode)?.switchTeam(sess.playerId, team);
      }
    });

    socket.on('room:start', () => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      const err = roomManager.getRoom(sess.roomCode)?.startMatch(sess.playerId);
      if (err) socket.emit('room:error', err);
    });

    socket.on('room:rematch', () => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      roomManager.getRoom(sess.roomCode)?.rematch(sess.playerId);
    });

    socket.on('player:input', (input) => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      roomManager.getRoom(sess.roomCode)?.applyInput(sess.playerId, input);
    });

    socket.on('player:shoot', (shot) => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      roomManager.getRoom(sess.roomCode)?.handleShoot(sess.playerId, shot);
    });

    socket.on('disconnect', () => {
      const sess = sessions.get(socket.id);
      if (!sess) return;
      sessions.delete(socket.id);
      roomManager.getRoom(sess.roomCode)?.handleDisconnect(sess.playerId, socket.id);
    });
  });
}

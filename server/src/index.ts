import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@wobble/shared';
import { registerSocketHandlers } from './networking/SocketHandler.js';
import { ensureRapierInitialized } from './physics/PhysicsWorld.js';
import { RoomManager } from './rooms/RoomManager.js';

const dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDist = path.resolve(dirname, '../../client/dist');
const clientIndex = path.join(clientDist, 'index.html');
const hasClientBuild = fs.existsSync(clientIndex);

export async function createGameServer(port = Number(process.env.PORT) || 3001) {
  await ensureRapierInitialized();

  const app = express();
  app.use(cors());
  if (hasClientBuild) {
    // Single-service hosting: the Node server also serves the built game.
    app.use(express.static(clientDist));
  }

  const httpServer = http.createServer(app);
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    pingInterval: 10000,
    pingTimeout: 8000
  });

  const roomManager = new RoomManager(io);
  registerSocketHandlers(io, roomManager);

  app.get('/health', (_req, res) => {
    res.json({ ok: true, rooms: roomManager.getRoomCount() });
  });

  if (hasClientBuild) {
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/socket.io')) return next();
      res.sendFile(clientIndex);
    });
  }

  await new Promise<void>((resolve) => {
    httpServer.listen(port, () => resolve());
  });

  return {
    port,
    httpServer,
    io,
    roomManager,
    close: async () => {
      roomManager.shutdown();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  };
}

const isMain = process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isMain) {
  createGameServer().then(({ port }) => {
    console.log(`Wobble Wars server listening on http://localhost:${port}`);
  });
}

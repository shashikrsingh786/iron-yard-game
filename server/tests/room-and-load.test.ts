import assert from 'node:assert/strict';
import test from 'node:test';
import { io as createClient, type Socket } from 'socket.io-client';
import {
  allocatePlayersToLobbies,
  type ClientToServerEvents,
  type IntermissionPayload,
  type MatchEndPayload,
  type ServerToClientEvents,
  type WorldSnapshot
} from '@wobble/shared';
import { createGameServer } from '../src/index.js';
import { PhysicsWorld, ensureRapierInitialized } from '../src/physics/PhysicsWorld.js';

function connectClient(port: number): Promise<Socket<ServerToClientEvents, ClientToServerEvents>> {
  return new Promise((resolve, reject) => {
    const socket = createClient(`http://localhost:${port}`, {
      transports: ['websocket'],
      forceNew: true
    });
    socket.on('connect', () => resolve(socket));
    socket.on('connect_error', reject);
  });
}

test('Dynamic lobby allocator matches exact PRD distribution for 8..40 players', () => {
  const cases: Array<[number, number, Array<[number, number]>]> = [
    [8, 1, [[4, 4]]],
    [10, 1, [[5, 5]]],
    [11, 2, [[3, 3], [3, 2]]],
    [15, 2, [[4, 4], [4, 3]]],
    [20, 2, [[5, 5], [5, 5]]],
    [23, 3, [[4, 4], [4, 4], [4, 3]]],
    [27, 3, [[5, 4], [5, 4], [5, 4]]],
    [30, 3, [[5, 5], [5, 5], [5, 5]]],
    [40, 4, [[5, 5], [5, 5], [5, 5], [5, 5]]]
  ];

  for (const [count, expectedLobbies, expectedSplits] of cases) {
    const ids = Array.from({ length: count }, (_, i) => `p${i + 1}`);
    const res = allocatePlayersToLobbies(ids);
    assert.equal(res.lobbies.length, expectedLobbies, `Failed lobby count for ${count} players`);
    res.lobbies.forEach((l, idx) => {
      assert.equal(l.alphaCount, expectedSplits[idx][0], `Alpha count mismatch for ${count} lobby ${idx}`);
      assert.equal(l.bravoCount, expectedSplits[idx][1], `Bravo count mismatch for ${count} lobby ${idx}`);
      assert.ok(Math.abs(l.alphaCount - l.bravoCount) <= 1);
    });
  }
});

test('40-player (4 lobbies) global match, match locking, isolated snapshots, and reconnect', async () => {
  const srv = await createGameServer(0);
  const address = srv.httpServer.address();
  const port = typeof address === 'object' && address ? address.port : 3001;

  const clients: Array<Socket<ServerToClientEvents, ClientToServerEvents>> = [];
  try {
    const host = await connectClient(port);
    clients.push(host);

    const createRes = await new Promise<{ ok: boolean; room?: { code: string } }>((resolve) => {
      host.emit(
        'room:create',
        {
          playerName: 'HostOp',
          config: { teamAName: 'Avengers', teamBName: 'Destroyers', totalRounds: 3, roundDurationMin: 5 }
        },
        resolve
      );
    });
    assert.equal(createRes.ok, true);
    const code = createRes.room!.code;

    let p2Token = '';
    for (let i = 2; i <= 40; i++) {
      const c = await connectClient(port);
      clients.push(c);
      const joinRes = await new Promise<{ ok: boolean; reconnectToken?: string }>((resolve) => {
        c.emit('room:join', { roomCode: code, playerName: `Op${i}` }, resolve);
      });
      assert.equal(joinRes.ok, true);
      if (i === 2) p2Token = joinRes.reconnectToken!;
    }

    const hostSnapPromise = new Promise<WorldSnapshot>((resolve) => {
      host.once('match:snapshot', resolve);
    });
    const roundStarted = new Promise<void>((resolve) => {
      host.once('round:started', () => resolve());
    });
    host.emit('room:start');
    await roundStarted;

    // 41st player must be rejected once match is locked
    const lateClient = await connectClient(port);
    clients.push(lateClient);
    const lateRes = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      lateClient.emit('room:join', { roomCode: code, playerName: 'LateJoiner' }, resolve);
    });
    assert.equal(lateRes.ok, false);
    lateClient.disconnect();

    // Host's lobby snapshot should contain exactly 10 isolated players (not 40)
    const snap = await hostSnapPromise;
    assert.equal(snap.players.length, 10);
    assert.equal(snap.lobbyId, 'lobby-1');

    // Disconnect Op2 and reconnect with reconnectToken -> keeps original lobby-1 & team
    const op2 = clients[1];
    op2.disconnect();
    await new Promise((r) => setTimeout(r, 80));
    const op2Re = await connectClient(port);
    clients[1] = op2Re;
    const reRes = await new Promise<{ ok: boolean; room?: { players: Array<{ name: string; lobbyId: string; connected: boolean }> } }>((resolve) => {
      op2Re.emit('room:join', { roomCode: code, playerName: 'Op2', reconnectToken: p2Token }, resolve);
    });
    assert.equal(reRes.ok, true);
    const op2Info = reRes.room!.players.find((p) => p.name === 'Op2');
    assert.equal(op2Info?.connected, true);
    assert.equal(op2Info?.lobbyId, 'lobby-1');
  } finally {
    clients.forEach((c) => c.disconnect());
    await srv.close();
  }
});

test('Full multi-round lifecycle: Round 1 -> Intermission (Top 5) -> Round 2 -> Final Results', async () => {
  const srv = await createGameServer(0);
  const address = srv.httpServer.address();
  const port = typeof address === 'object' && address ? address.port : 3001;

  const host = await connectClient(port);
  const p2 = await connectClient(port);

  try {
    const createRes = await new Promise<{ ok: boolean; room?: { code: string } }>((resolve) => {
      host.emit(
        'room:create',
        {
          playerName: 'Shashi',
          config: { teamAName: 'Avengers', teamBName: 'Destroyers', totalRounds: 2, roundDurationMin: 0.05 }
        },
        resolve
      );
    });
    const code = createRes.room!.code;
    srv.roomManager.getRoom(code)!.intermissionDurationOverrideSec = 1;

    await new Promise((resolve) => {
      p2.emit('room:join', { roomCode: code, playerName: 'Gopal' }, resolve);
    });

    const intermissionPromise = new Promise<IntermissionPayload>((resolve) => {
      host.once('intermission:started', resolve);
    });
    const matchCompletedPromise = new Promise<MatchEndPayload>((resolve) => {
      host.once('match:completed', resolve);
    });

    host.emit('room:start');

    const inter = await intermissionPromise;
    assert.equal(inter.roundNumber, 1);
    assert.equal(inter.totalRounds, 2);
    assert.ok(Array.isArray(inter.topAssassins));

    const finalRes = await matchCompletedPromise;
    assert.equal(finalRes.totalRoundsPlayed, 2);
    assert.equal(finalRes.totalPlayers, 2);
    assert.equal(finalRes.leaderboard.length, 2);
    assert.equal(finalRes.config.teamAName, 'Avengers');
    assert.equal(finalRes.config.teamBName, 'Destroyers');
  } finally {
    host.disconnect();
    p2.disconnect();
    await srv.close();
  }
});

test('Hitscan damage, friendly-fire prevention, and 5s respawn reset', async () => {
  await ensureRapierInitialized();
  const physics = new PhysicsWorld();
  const alpha1 = physics.addPlayer('a1', 'alpha', 0, 6.0, 12, 0);
  const alpha2 = physics.addPlayer('a2', 'alpha', -4, 6.0, 12, 0);
  const bravo1 = physics.addPlayer('b1', 'bravo', 0, 6.0, 10, Math.PI);

  const eye = physics.getEyePosition(alpha1);
  const bPos = bravo1.body.translation();
  const dx = bPos.x - eye.x;
  const dz = bPos.z - eye.z;

  const bodyHit = physics.castWeaponRay(alpha1, eye.x, eye.y, eye.z, dx, bPos.y - eye.y, dz, 'rifle');
  assert.equal(bodyHit.hitPlayerId, 'b1');
  assert.equal(bodyHit.hitZone, 'body');
  assert.equal(bodyHit.damage, 16);

  const bHeadY = bPos.y - (0.46 + 0.28) + 1.64;
  const headHit = physics.castWeaponRay(alpha1, eye.x, bHeadY, eye.z, dx, 0, dz, 'rifle');
  assert.equal(headHit.hitPlayerId, 'b1');
  assert.equal(headHit.hitZone, 'head');
  assert.equal(headHit.damage, 28);

  const a2Pos = alpha2.body.translation();
  const ffHit = physics.castWeaponRay(alpha1, eye.x, eye.y - 0.3, eye.z, a2Pos.x - eye.x, 0, a2Pos.z - eye.z, 'rifle');
  assert.notEqual(ffHit.hitPlayerId, 'a2');

  // Verify respawn restores HP, ammo, and alive flag
  bravo1.hp = 0;
  bravo1.alive = false;
  physics.respawnPlayer(bravo1, 0, 6.0, -16, Math.PI);
  assert.equal(bravo1.alive, true);
  assert.equal(bravo1.hp, 150);
  assert.equal(bravo1.ammo.rifle, 30);
});

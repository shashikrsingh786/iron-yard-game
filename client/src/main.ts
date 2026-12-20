import './ui/styles.css';
import type { RoomJoinedResponse } from '@wobble/shared';
import { GameEngine } from './game/Game.js';
import { NetworkClient } from './network/NetworkClient.js';
import {
  clearRoomSession,
  loadRoomSession,
  type StoredRoomSession
} from './network/sessionStore.js';
import {
  clearRoomCodeFromUrl,
  extractRoomCode,
  loadCallsign,
  readRoomCodeFromUrl,
  saveCallsign
} from './ui/invite.js';
import { UIManager } from './ui/UIManager.js';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

const initialInviteCode = readRoomCodeFromUrl();
const savedCallsign = loadCallsign();
const storedSession = loadRoomSession();
const initialPlayerName = storedSession?.playerName ?? savedCallsign ?? undefined;

let ui: UIManager;
let engine: GameEngine;

const net = new NetworkClient({
  onRoomState: (room) => ui.setRoomState(room, net.playerId),
  onRoomError: (msg) => ui.setError(msg),
  onLobbyAssigned: (p) => {
    ui.setRoomState(p.room, net.playerId);
  },
  onRoundCountdown: (room) => {
    ui.setRoomState(room, net.playerId);
    ui.setScreen('lobby');
  },
  onRoundStarted: (room) => {
    ui.setRoomState(room, net.playerId);
    void showMatch(engine.prepareArena());
    engine.startOnlineRound(net.playerId ?? '', net.lobbyId, room.players);
  },
  onSnapshot: (snap) => engine.applySnapshot(snap),
  onShotConfirmed: (shot) => engine.handleShotConfirmed(shot),
  onKillFeed: (ev) => ui.pushKillFeed(ev),
  onRespawning: () => {
    engine.audio.playTakeDamage();
  },
  onRespawned: () => {},
  onPlayerLeft: (ev) => ui.pushSystemFeed(`${ev.playerName} disconnected`, ev.team),
  onIntermissionStarted: (payload) => {
    engine.returnToMenu();
    engine.audio.playRoundEnd();
    ui.showIntermission(payload);
  },
  onIntermissionTick: (sec) => ui.updateIntermissionTick(sec),
  onMatchCompleted: (payload) => {
    engine.returnToMenu();
    engine.audio.playRoundEnd();
    ui.showMatchEnd(payload);
  },
  onReturnedLobby: (room) => {
    ui.setRoomState(room, net.playerId);
    ui.setScreen('lobby');
  }
});

engine = new GameEngine(canvas, {
  onHudUpdate: (data) => ui.updateHud(data),
  onHitMarker: (headshot) => ui.triggerHitMarker(headshot),
  onTakeDamage: () => ui.triggerTakeDamage(),
  onKillFeed: (ev) => ui.pushKillFeed(ev),
  onPracticeCountdown: (seconds) => {
    if (seconds > 0) ui.updateIntermissionTick(seconds);
    else ui.setScreen('hud');
  },
  onRoundBanner: (p) => ui.showIntermission(p),
  onPauseToggle: () => ui.togglePause(),
  onInputModeChange: (isTouch) => ui?.setTouchMode(isTouch)
});
engine.attachNetwork(net);

async function showMatch(ready: Promise<void>): Promise<void> {
  ui.setScreen('loading');
  try {
    await ready;
    ui.finishLoading();
  } catch (err) {
    console.error('Match preparation failed', err);
    if (ui.roomState) net.leaveRoom();
    engine.returnToMenu();
    ui.roomState = null;
    ui.setScreen('menu');
    ui.setError('Arena unavailable. Check your connection and try again.');
  }
}

function restoreJoinedRoom(res: RoomJoinedResponse): void {
  if (!res.ok || !res.room || !res.playerId) return;

  const me = res.room.players.find((p) => p.id === res.playerId);
  if (me) net.lobbyId = me.lobbyId;

  ui.setRoomState(res.room, res.playerId);

  if (res.room.phase === 'playing' && me) {
    void showMatch(engine.prepareArena());
    engine.startOnlineRound(res.playerId, me.lobbyId, res.room.players);
  } else {
    // countdown and lobby render normally; intermission/match-end fall back to lobby.
    ui.setScreen('lobby');
  }
}

async function resumeStoredSession(session: StoredRoomSession): Promise<void> {
  const res = await net.joinRoom(session.roomCode, session.playerName, session.reconnectToken);
  if (!res.ok || !res.room || !res.playerId) {
    clearRoomSession();
    ui.setError(
      'Could not reconnect to your previous match. It may have ended or the session expired.'
    );
    return;
  }

  saveCallsign(session.playerName);
  clearRoomCodeFromUrl();
  restoreJoinedRoom(res);
}

async function joinRoomByCode(code: string, name: string): Promise<void> {
  const roomCode = extractRoomCode(code);
  if (!roomCode) {
    ui.setError('Enter a room code or paste an invite link.');
    return;
  }
  saveCallsign(name);

  const res = await net.joinRoom(roomCode, name);
  if (!res.ok || !res.room) {
    ui.setError(res.error ?? 'Failed to join room.');
    return;
  }

  clearRoomCodeFromUrl();
  restoreJoinedRoom(res);
}

ui = new UIManager(
  uiRoot,
  {
    onPlayPractice: async (name) => {
      saveCallsign(name);
      await showMatch(engine.startPractice(name));
    },
    onCreateRoom: async (name) => {
      const res = await net.createRoom(name);
      if (!res.ok || !res.room) {
        ui.setError(res.error ?? 'Failed to create room.');
        return;
      }
      saveCallsign(name);
      clearRoomCodeFromUrl();
      ui.setRoomState(res.room, res.playerId ?? null);
    },
    onJoinRoom: async (code, name) => {
      await joinRoomByCode(code, name);
    },
    onLeaveRoom: () => {
      net.leaveRoom();
      engine.returnToMenu();
      ui.roomState = null;
      ui.setScreen('menu');
    },
    onToggleReady: (ready) => net.setReady(ready),
    onUpdateConfig: (cfg) => net.updateConfig(cfg),
    onSwitchTeam: (team) => net.switchTeam(team),
    onStartMatch: () => net.startMatch(),
    onRematch: () => net.rematch(),
    onSettingsChanged: (sens, vol, muted) => {
      engine.setSensitivity(sens);
      engine.audio.volume = vol;
      engine.audio.muted = muted;
    },
    onExitMatch: () => {
      net.leaveRoom();
      engine.returnToMenu();
      ui.roomState = null;
      ui.setScreen('menu');
    },
    onTouchLook: (dx, dy) => engine.applyTouchLook(dx, dy),
    onTouchFireStart: () => engine.triggerTouchFireStart(),
    onTouchFireEnd: () => engine.triggerTouchFireEnd(),
    onTouchReload: () => engine.queueReload(),
    onTouchSwapWeapon: () => engine.swapWeapon(),
    onTouchSpectate: (dir) => engine.cycleSpectator(dir),
    onToggleFullscreen: () => engine.toggleFullscreen()
  },
  {
    playerName: initialPlayerName,
    inviteCode: initialInviteCode,
    touchMode: engine.isTouchMode()
  }
);
engine.setTouchInputState(ui.touchControls.state);

// Refresh/reload recovery: a stored tab session is the strongest resume path.
const canResumeStoredSession =
  storedSession !== null &&
  (!initialInviteCode || extractRoomCode(storedSession.roomCode) === initialInviteCode);

if (canResumeStoredSession && storedSession) {
  void resumeStoredSession(storedSession);
} else {
  if (storedSession) clearRoomSession();
  // First-time invite link: keep the existing one-click callsign flow.
  if (initialInviteCode && savedCallsign) {
    void joinRoomByCode(initialInviteCode, savedCallsign);
  }
}

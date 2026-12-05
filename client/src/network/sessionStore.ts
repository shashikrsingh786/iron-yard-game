const SESSION_KEY = 'iron-yard:room-session';

export interface StoredRoomSession {
  roomCode: string;
  playerId: string;
  reconnectToken: string;
  playerName: string;
  savedAt: number;
}

/** Per-tab session; survives refresh but does not leak into other tabs. */
export function saveRoomSession(session: Omit<StoredRoomSession, 'savedAt'>): void {
  try {
    window.sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({ ...session, savedAt: Date.now() })
    );
  } catch {
    // Storage can be unavailable (private mode, embedded frames).
  }
}

export function loadRoomSession(): StoredRoomSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<StoredRoomSession>;
    if (
      typeof parsed.roomCode !== 'string' ||
      typeof parsed.playerId !== 'string' ||
      typeof parsed.reconnectToken !== 'string' ||
      typeof parsed.playerName !== 'string' ||
      !parsed.roomCode ||
      !parsed.playerId ||
      !parsed.reconnectToken
    ) {
      return null;
    }

    return {
      roomCode: parsed.roomCode,
      playerId: parsed.playerId,
      reconnectToken: parsed.reconnectToken,
      playerName: parsed.playerName || 'Operator',
      savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0
    };
  } catch {
    return null;
  }
}

export function clearRoomSession(): void {
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore storage failures.
  }
}

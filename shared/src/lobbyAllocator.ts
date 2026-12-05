import { MAX_PLAYERS_PER_LOBBY, type TeamId } from './constants.js';

export interface LobbyAllocation {
  playerId: string;
  lobbyId: string;
  lobbyIndex: number;
  team: TeamId;
}

export interface LobbySummary {
  lobbyId: string;
  lobbyIndex: number;
  alphaCount: number;
  bravoCount: number;
  totalCount: number;
}

/**
 * Dynamically allocates players across `Math.ceil(N / 10)` technical lobbies
 * with even lobby sizes and |TeamA - TeamB| <= 1 inside every lobby.
 */
export function allocatePlayersToLobbies(playerIds: string[]): {
  assignments: LobbyAllocation[];
  lobbies: LobbySummary[];
} {
  const total = playerIds.length;
  if (total === 0) {
    return { assignments: [], lobbies: [] };
  }

  const lobbyCount = Math.max(1, Math.ceil(total / MAX_PLAYERS_PER_LOBBY));
  const baseSize = Math.floor(total / lobbyCount);
  const remainder = total % lobbyCount;

  const assignments: LobbyAllocation[] = [];
  const lobbies: LobbySummary[] = [];

  let cursor = 0;
  for (let i = 0; i < lobbyCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    const alphaTarget = Math.ceil(size / 2);
    const bravoTarget = Math.floor(size / 2);
    const lobbyId = `lobby-${i + 1}`;

    for (let j = 0; j < size; j++) {
      const playerId = playerIds[cursor++];
      const team: TeamId = j < alphaTarget ? 'alpha' : 'bravo';
      assignments.push({
        playerId,
        lobbyId,
        lobbyIndex: i,
        team
      });
    }

    lobbies.push({
      lobbyId,
      lobbyIndex: i,
      alphaCount: alphaTarget,
      bravoCount: bravoTarget,
      totalCount: size
    });
  }

  return { assignments, lobbies };
}

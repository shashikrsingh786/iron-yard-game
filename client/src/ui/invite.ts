const ROOM_QUERY_PARAM = 'room';
const CALLSIGN_STORAGE_KEY = 'iron-yard:callsign';
const MAX_CALLSIGN_LENGTH = 16;

/** Normalize a room code so links, pasted URLs and typed codes all behave the same. */
export function normalizeRoomCode(value: string | null | undefined): string {
  return (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Accept a bare room code, a full invite URL or a query fragment like `?room=ABC123`.
 * Invite links are generated from the current browser URL, so this also handles
 * deployments under a sub-path or a custom domain.
 */
export function extractRoomCode(raw: string | null | undefined): string {
  const value = (raw ?? '').trim();
  if (!value) return '';

  try {
    const parsed = new URL(value);
    const fromQuery = parsed.searchParams.get(ROOM_QUERY_PARAM);
    if (fromQuery) return normalizeRoomCode(fromQuery);
  } catch {
    // Not an absolute URL; try the query fragment below.
  }

  const queryMatch = value.match(/[?&]room=([^&#\s]+)/i);
  if (queryMatch) {
    let decoded = queryMatch[1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep the raw value if it is not valid percent-encoding.
    }
    return normalizeRoomCode(decoded);
  }

  return normalizeRoomCode(value);
}

/** Read the room code from the current page URL (e.g. `/play?room=ABC123`). */
export function readRoomCodeFromUrl(): string | null {
  try {
    const fromQuery = new URL(window.location.href).searchParams.get(ROOM_QUERY_PARAM);
    return extractRoomCode(fromQuery) || null;
  } catch {
    return null;
  }
}

/**
 * Build the shareable invite link from the current browser URL. The host, port,
 * protocol and any sub-path are taken from `window.location`, never hardcoded.
 */
export function buildInviteLink(roomCode: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set(ROOM_QUERY_PARAM, normalizeRoomCode(roomCode));
  url.hash = '';
  return url.toString();
}

/** Remove the invite parameter after it has been consumed so refreshes start clean. */
export function clearRoomCodeFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(ROOM_QUERY_PARAM)) return;
    url.searchParams.delete(ROOM_QUERY_PARAM);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // Ignore URL/history failures (e.g. sandboxed iframes).
  }
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the legacy path (some hosts block the async clipboard API).
    }
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange(0, textarea.value.length);
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!copied) throw new Error('Clipboard copy failed');
}

export function loadCallsign(): string | null {
  try {
    const value = window.localStorage
      .getItem(CALLSIGN_STORAGE_KEY)
      ?.trim()
      .slice(0, MAX_CALLSIGN_LENGTH);
    return value ? value : null;
  } catch {
    return null;
  }
}

export function saveCallsign(name: string): void {
  try {
    const value = name.trim().slice(0, MAX_CALLSIGN_LENGTH);
    if (value) window.localStorage.setItem(CALLSIGN_STORAGE_KEY, value);
  } catch {
    // Ignore storage failures (private mode, disabled storage).
  }
}

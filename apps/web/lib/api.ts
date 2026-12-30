import { API_BASE } from './env';

export interface CreateRoomResult {
  slug: string;
  host_token: string;
  expires_at: number;
}

export interface RoomMeta {
  slug: string;
  expires_at: number;
  consumed: number;
}

export interface TurnCred {
  urls: string[];
  username: string;
  credential: string;
  ttl: number;
}

export const NOT_A_SLUG = 'Use 3 to 32 lowercase letters, digits or hyphens, starting and ending with a letter or digit.';

export type CreateProblem = { at: 'link' | 'page'; title: string; text?: string | undefined };

export function createProblem(error: unknown): CreateProblem {
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? (error as { status?: unknown }).status
      : undefined;
  if (status === 409) return { at: 'link', title: 'That name is taken. Try another one.' };
  if (status === 400) return { at: 'link', title: NOT_A_SLUG };
  if (status === 429) {
    return { at: 'page', title: 'Too many new rooms from this network', text: 'Try again in a minute.' };
  }
  if (error instanceof TypeError && status === undefined) {
    return { at: 'page', title: 'Can’t reach openMeet right now', text: 'Check your connection and try again.' };
  }
  return { at: 'page', title: 'Could not create the room', text: 'Try again.' };
}

export async function createRoom(name?: string): Promise<CreateRoomResult> {
  const res = await fetch(`${API_BASE}/api/rooms`, {
    method: 'POST',
    credentials: 'include',
    ...(name !== undefined && {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  });
  if (res.status !== 201) {
    throw Object.assign(new Error(`createRoom failed: ${res.status}`), { status: res.status });
  }
  return (await res.json()) as CreateRoomResult;
}

export interface Sponsor {
  name: string;
  url: string | null;
  logo: string | null;
}

export interface SponsorsResponse {
  checkoutUrl: string | null;
  sponsors: Sponsor[];
}

export async function getSponsors(): Promise<SponsorsResponse> {
  const res = await fetch(`${API_BASE}/api/sponsors`);
  if (!res.ok) {
    throw new Error(`getSponsors failed: ${res.status}`);
  }
  return (await res.json()) as SponsorsResponse;
}

export async function getRoom(slug: string): Promise<RoomMeta | null> {
  const res = await fetch(`${API_BASE}/api/rooms/${slug}`, { credentials: 'include' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`getRoom failed: ${res.status}`);
  return (await res.json()) as RoomMeta;
}

export async function patchRecording(
  id: string,
  fields: { total_bytes?: number; last_offset?: number; sha256?: string; status?: string },
  hostToken?: string
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Cross-origin deploys can't send the cookie; present the host_token as a bearer.
  if (hostToken) headers.Authorization = `Bearer ${hostToken}`;
  const res = await fetch(`${API_BASE}/api/recordings/${id}`, {
    method: 'PATCH',
    credentials: 'include',
    headers,
    body: JSON.stringify(fields),
  });
  if (!res.ok) throw new Error(`patchRecording failed: ${res.status}`);
}

export async function getTurnCred(slug: string): Promise<TurnCred> {
  const res = await fetch(`${API_BASE}/api/turn-cred`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slug }),
  });
  if (!res.ok) throw new Error(`getTurnCred failed: ${res.status}`);
  return (await res.json()) as TurnCred;
}

import type { Invite, Welcome } from '../../../backend/src/protocol.ts';

/** The message can be shown to the user. */
export class ApiError extends Error {}

async function call<T>(path: string, body?: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    throw new ApiError('Could not reach the host computer. Check that both are on the same Wi-Fi.');
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(answer.error || 'Something went wrong. Try again.');
  return answer as T;
}

export const getWelcome = () => call<Welcome>('/api/welcome');
export const openSession = () => call<object>('/api/session', {});
export const joinWithPin = (pin: string) => call<object>('/api/join', { pin });
export const getInvite = () => call<Invite>('/api/invite');

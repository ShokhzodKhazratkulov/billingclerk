export interface AuthSessionIdentity {
  userId: string;
  sessionId: string;
}

export type AuthSessionState =
  | {
      status: 'authenticated';
      identity: AuthSessionIdentity;
      error: null;
    }
  | {
      status: 'error';
      identity: null;
      error: Error;
    }
  | {
      status: 'pending' | 'signed-out';
      identity: null;
      error: null;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function getAuthSessionIdentity(
  data: unknown
): AuthSessionIdentity | null {
  if (!isRecord(data)) return null;

  const { session, user } = data;
  if (!isRecord(user) || !isRecord(session)) return null;

  const userId = user.id;
  const sessionId = session.id;
  if (!isNonBlankString(userId) || !isNonBlankString(sessionId)) return null;

  return { userId, sessionId };
}

export function resolveAuthSessionState(
  data: unknown,
  error: unknown,
  isPending: boolean
): AuthSessionState {
  const identity = getAuthSessionIdentity(data);
  if (identity) {
    return { status: 'authenticated', identity, error: null };
  }
  if (isPending) {
    return { status: 'pending', identity: null, error: null };
  }
  if (error !== null && error !== undefined) {
    return {
      status: 'error',
      identity: null,
      error:
        error instanceof Error
          ? error
          : new Error('Authentication check failed.'),
    };
  }
  return { status: 'signed-out', identity: null, error: null };
}

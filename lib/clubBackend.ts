import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import config from '../firebase-applet-config.json';
import { ApiHttpError } from './formationAnalyzer';

const BOOTSTRAPPED_ADMIN_EMAIL = 'mohsenghodrat2@gmail.com';
const TOKEN_APP_NAME = 'club-token-verifier';

// Lightweight in-memory fallback rate limiter (used when Admin Firestore isn't configured)
const localRateLimits = new Map<string, { windowStart: number; count: number }>();

function parseServiceAccountJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.private_key === 'string') {
      parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
    }
    return parsed;
  } catch {
    throw new ApiHttpError(500, 'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }
}

function getTokenVerifierApp(): App {
  const existing = getApps().find((app) => app.name === TOKEN_APP_NAME || app.name === '[DEFAULT]');
  if (existing) return existing;
  return initializeApp({ projectId: config.projectId }, TOKEN_APP_NAME);
}

export function clubApp(): App {
  const existing = getApps().find((app) => app.name === '[DEFAULT]');
  if (existing) return existing;
  const credentials = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!credentials) throw new ApiHttpError(503, 'Club backend is unavailable.');
  const serviceAccount = parseServiceAccountJson(credentials);
  return initializeApp({ credential: cert(serviceAccount), projectId: config.projectId });
}

export function clubDb() {
  return getFirestore(clubApp(), config.firestoreDatabaseId);
}

function extractBearerToken(header: string | null | undefined): string {
  if (!header?.startsWith('Bearer ') || header.length > 8200) {
    throw new ApiHttpError(401, 'Please sign in.');
  }
  const token = header.slice(7).trim();
  if (!token) {
    throw new ApiHttpError(401, 'Please sign in.');
  }
  return token;
}

export async function requireClubIdentity(header: string | null | undefined): Promise<DecodedIdToken> {
  const token = extractBearerToken(header);
  const auth = getAuth(clubApp());
  const identity = await auth.verifyIdToken(token, true).catch(() => {
    throw new ApiHttpError(401, 'Please sign in again.');
  });
  if (!identity.email_verified) throw new ApiHttpError(403, 'Verify your email first.');
  return identity;
}

async function firestoreDocExistsWithUserToken(
  collection: 'admins' | 'managers',
  uid: string,
  idToken: string
): Promise<boolean> {
  const projectId = process.env.FIREBASE_PROJECT_ID || config.projectId;
  const databaseId = process.env.FIREBASE_DATABASE_ID || config.firestoreDatabaseId || '(default)';
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(databaseId)}/documents/${collection}/${encodeURIComponent(uid)}`;

  const resp = await fetch(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (resp.status === 200) return true;
  if (resp.status === 404) return false;
  return false;
}

function enforceLocalRateLimit(uid: string) {
  const now = Date.now();
  const windowStart = Math.floor(now / 3_600_000) * 3_600_000;
  const prev = localRateLimits.get(uid);
  const count = prev && prev.windowStart === windowStart ? prev.count : 0;
  if (count >= 10) {
    throw new ApiHttpError(429, 'Formation limit reached. Try again next hour.');
  }
  localRateLimits.set(uid, { windowStart, count: count + 1 });
}

export async function requireFormationManager(header: string | null | undefined) {
  const token = extractBearerToken(header);

  // Verify the Firebase ID token locally using projectId (works with or without a service account)
  const verifierApp = getTokenVerifierApp();
  const identity = await getAuth(verifierApp)
    .verifyIdToken(token)
    .catch(() => {
      throw new ApiHttpError(401, 'Please sign in again.');
    });

  if (!identity.email_verified) {
    throw new ApiHttpError(403, 'Verify your email first.');
  }

  const isBootstrappedAdmin =
    typeof identity.email === 'string' &&
    identity.email.trim().toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL;

  if (!isBootstrappedAdmin) {
    // Check admins/{uid} and managers/{uid} via Firestore REST API using the caller's verified token
    const [isAdminDoc, isManagerDoc] = await Promise.all([
      firestoreDocExistsWithUserToken('admins', identity.uid, token),
      firestoreDocExistsWithUserToken('managers', identity.uid, token),
    ]);
    if (!isAdminDoc && !isManagerDoc) {
      throw new ApiHttpError(403, 'Manager access required.');
    }
  }

  // Enforce hourly rate limit (use Admin Firestore if configured, otherwise in-memory fallback)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const db = clubDb();
      const limitRef = db.doc(`formation_limits/${identity.uid}`);
      await db.runTransaction(async (transaction) => {
        const previous = await transaction.get(limitRef);
        const now = Date.now();
        const windowStart = Math.floor(now / 3_600_000) * 3_600_000;
        const count = previous.get('windowStart') === windowStart ? Number(previous.get('count')) : 0;
        if (count >= 10) throw new ApiHttpError(429, 'Formation limit reached. Try again next hour.');
        transaction.set(limitRef, { windowStart, count: count + 1 });
      });
      return;
    } catch (err) {
      if (err instanceof ApiHttpError) throw err;
      // Fall back to local rate limit if Admin Firestore is temporarily unavailable
      console.warn('Admin Firestore rate-limit check failed, using local fallback:', err);
    }
  }

  enforceLocalRateLimit(identity.uid);
}

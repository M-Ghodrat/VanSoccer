import { deleteDoc, deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  MAX_PLAYER_BUSINESSES,
  normalizeSafeHttpUrl,
  normalizeSafeImageUrl,
  type PlayerBusinessInfo,
} from '../types';
import { formatPhoneNumber } from './phone';

export function makeBusinessId(): string {
  return `biz_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function sanitizePlayerBusinessEntry(biz: PlayerBusinessInfo): PlayerBusinessInfo {
  const safeId =
    biz.id && /^[a-zA-Z0-9_-]{1,64}$/.test(biz.id) ? biz.id : makeBusinessId();
  const safeUrl = biz.website ? normalizeSafeHttpUrl(String(biz.website)) : '';
  const safeLogo = biz.logoUrl ? normalizeSafeImageUrl(String(biz.logoUrl)) : '';
  return {
    id: safeId,
    businessName: String(biz.businessName || '').trim().slice(0, 80),
    category: String(biz.category || '').trim().slice(0, 50),
    tagline: String(biz.tagline || '').trim().slice(0, 160),
    phone: formatPhoneNumber(String(biz.phone || '')).slice(0, 30),
    website: safeUrl,
    address: String(biz.address || '').trim().slice(0, 120),
    logoUrl: safeLogo,
    allowPromotion: biz.allowPromotion !== false,
  };
}

export async function savePlayerBusinesses(
  uid: string,
  businesses: PlayerBusinessInfo[],
  hadPrivateBusinesses = true
) {
  // Ensure the cached Firebase Auth JWT reflects email_verified: true before writing
  try {
    const current = auth.currentUser;
    if (current) {
      const tokenResult = await current.getIdTokenResult();
      if (tokenResult.claims.email_verified !== true) {
        await current.getIdToken(true);
      }
    }
  } catch {
    // Non-fatal; proceed with write
  }

  const sanitized = businesses
    .map(sanitizePlayerBusinessEntry)
    .filter((entry) => entry.businessName.length > 0)
    .slice(0, MAX_PLAYER_BUSINESSES);

  const publicBusinesses = sanitized.filter((entry) => entry.allowPromotion);
  const privateBusinesses = sanitized.filter((entry) => !entry.allowPromotion);

  // 1. Update public promotional businesses on players/{uid}
  try {
    await updateDoc(doc(db, 'players', uid), {
      businesses: publicBusinesses,
      business: deleteField(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `players/${uid}`);
  }

  // 2. Sync non-promotional businesses on player_business_private/{uid} only when needed
  if (privateBusinesses.length > 0) {
    try {
      await setDoc(doc(db, 'player_business_private', uid), {
        businesses: privateBusinesses,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `player_business_private/${uid}`);
    }
  } else if (hadPrivateBusinesses) {
    try {
      await deleteDoc(doc(db, 'player_business_private', uid));
    } catch {
      // If doc doesn't exist or can't be deleted, try setting empty list
      try {
        await setDoc(doc(db, 'player_business_private', uid), {
          businesses: [],
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `player_business_private/${uid}`);
      }
    }
  }
}

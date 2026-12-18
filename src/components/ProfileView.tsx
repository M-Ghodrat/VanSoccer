import { savePlayerBusinesses } from '../utils/playerBusinesses';
import React, { useEffect, useMemo, useState } from 'react';
import { deleteUser, EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup, User } from 'firebase/auth';
import { doc, onSnapshot, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  Briefcase,
  Camera,
  CheckCircle2,
  Clock,
  Crop,
  ExternalLink,
  ImagePlus,
  Lock,
  MapPin,
  Pencil,
  Phone,
  Plus,
  Save,
  Trash2,
  User as UserIcon,
  X,
} from 'lucide-react';
import { BOOTSTRAPPED_ADMIN_EMAIL, db, handleFirestoreError, OperationType } from '../firebase';
import {
  computeOverallFromSkills,
  getPlayerBusinesses,
  isPlayerTechnicalCommittee,
  MAX_PLAYER_BUSINESSES,
  normalizeSafeHttpUrl,
  normalizeSafeImageUrl,
  PlayerBusinessInfo,
  PlayerPhotoSubmission,
  PlayerPrivateInfo,
  PlayerProfile,
  POSITION_LABELS,
  RADAR_STAT_KEYS,
  RADAR_STAT_META,
  RadarStatKey,
  SOCCER_POSITIONS,
} from '../types';
import { calculateAgeFromDob } from '../utils/clubUtils';
import { compressBrandImageFile } from '../utils/imageUpload';
import { formatPhoneNumber } from '../utils/phone';
import { claimUsername, isUsernameAvailable, validateUsername } from '../utils/usernameAuth';
import { BusinessCategorySelect } from './BusinessCategorySelect';
import { CircularPhotoCropper, CroppedPhotoResult } from './CircularPhotoCropper';

function makeBusinessId(): string {
  return `biz_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeBusinessEntry(biz: PlayerBusinessInfo): PlayerBusinessInfo {
  const safeId =
    biz.id && /^[a-zA-Z0-9_-]{1,64}$/.test(biz.id) ? biz.id : makeBusinessId();
  const safeUrl = biz.website ? normalizeSafeHttpUrl(biz.website) : '';
  const safeLogo = biz.logoUrl ? normalizeSafeImageUrl(biz.logoUrl) : '';
  return {
    id: safeId,
    businessName: biz.businessName.trim().slice(0, 80),
    category: (biz.category || '').trim().slice(0, 50),
    tagline: (biz.tagline || '').trim().slice(0, 160),
    phone: formatPhoneNumber(biz.phone),
    website: safeUrl,
    address: (biz.address || '').trim().slice(0, 120),
    logoUrl: safeLogo,
    allowPromotion: biz.allowPromotion !== false,
  };
}

interface ProfileViewProps {
  user: User;
  profile: PlayerProfile | null;
  privateInfo: PlayerPrivateInfo | null;
  photoSubmission: PlayerPhotoSubmission | null;
  isOnboarding: boolean;
  onProfileSaved?: () => void;
}

export const ProfileView: React.FC<ProfileViewProps> = ({
  user,
  profile,
  privateInfo,
  photoSubmission,
  isOnboarding,
  onProfileSaved,
}) => {
  const [firstName, setFirstName] = useState(profile?.firstName || '');
  const [lastName, setLastName] = useState(profile?.lastName || '');
  const [username, setUsername] = useState(profile?.username || '');
  const [dob, setDob] = useState(privateInfo?.dob || '');
  const [phone, setPhone] = useState(formatPhoneNumber(privateInfo?.phone || ''));
  const [email, setEmail] = useState(privateInfo?.email || user.email || '');
  const [emergencyContact, setEmergencyContact] = useState(formatPhoneNumber(privateInfo?.emergencyContact || ''));
  const [pos1, setPos1] = useState(profile?.favoritePositions?.[0] || 'CM');
  const [pos2, setPos2] = useState(profile?.favoritePositions?.[1] || 'CDM');
  const [pos3, setPos3] = useState(profile?.favoritePositions?.[2] || 'CB');
  const [selfSkillStrs, setSelfSkillStrs] = useState<Record<RadarStatKey, string>>({
    attack: String(profile?.selfSkills?.attack ?? 60),
    technique: String(profile?.selfSkills?.technique ?? 60),
    stamina: String(profile?.selfSkills?.stamina ?? 60),
    defense: String(profile?.selfSkills?.defense ?? 60),
    speed: String(profile?.selfSkills?.speed ?? 60),
    physics: String(profile?.selfSkills?.physics ?? 60),
  });

  const parsedSelfSkills = useMemo(() => {
    const parse = (raw: string): number | null => {
      if (raw.trim() === '') return null;
      const n = Number(raw);
      if (Number.isNaN(n)) return null;
      return Math.max(0, Math.min(100, Math.round(n)));
    };
    return {
      attack: parse(selfSkillStrs.attack),
      technique: parse(selfSkillStrs.technique),
      stamina: parse(selfSkillStrs.stamina),
      defense: parse(selfSkillStrs.defense),
      speed: parse(selfSkillStrs.speed),
      physics: parse(selfSkillStrs.physics),
    };
  }, [selfSkillStrs]);

  const selfOverallPreview = useMemo(() => {
    const vals = RADAR_STAT_KEYS.map((k) => parsedSelfSkills[k]);
    if (vals.some((v) => v === null)) return null;
    return computeOverallFromSkills({
      attack: parsedSelfSkills.attack!,
      technique: parsedSelfSkills.technique!,
      stamina: parsedSelfSkills.stamina!,
      defense: parsedSelfSkills.defense!,
      speed: parsedSelfSkills.speed!,
      physics: parsedSelfSkills.physics!,
    });
  }, [parsedSelfSkills]);

  const [pendingPhotoPreview, setPendingPhotoPreview] = useState<string>(
    photoSubmission?.pendingPhotoData || ''
  );
  const [pendingPitchPhotoPreview, setPendingPitchPhotoPreview] = useState<string>(
    photoSubmission?.pendingPitchPhotoData || ''
  );
  const [pendingSkinTone, setPendingSkinTone] = useState<string>(
    photoSubmission?.pitchSkinTone || profile?.pitchSkinTone || ''
  );
  const [photoDirty, setPhotoDirty] = useState(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [isEditing, setIsEditing] = useState(isOnboarding);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleting, setDeleting] = useState(false);

  // Optional Business Info (supports multiple businesses, editable in Profile after registration)
  const [privateBusinesses, setPrivateBusinesses] = useState<PlayerBusinessInfo[] | null>(null);
  useEffect(() => onSnapshot(doc(db, 'player_business_private', user.uid), (snapshot) => {
    setPrivateBusinesses(snapshot.data()?.businesses ?? []);
  }, (error) => setError(error.message)), [user.uid]);
  const savedBusinesses = useMemo(() => getPlayerBusinesses({
    businesses: [...getPlayerBusinesses(profile), ...(privateBusinesses ?? [])],
  }), [profile, privateBusinesses]);
  const [editingBusinessIndex, setEditingBusinessIndex] = useState<number | 'new' | null>(null);
  const [savingBusiness, setSavingBusiness] = useState(false);
  const [bizId, setBizId] = useState('');
  const [bizName, setBizName] = useState('');
  const [bizCategory, setBizCategory] = useState('');
  const [bizTagline, setBizTagline] = useState('');
  const [bizPhone, setBizPhone] = useState('');
  const [bizWebsite, setBizWebsite] = useState('');
  const [bizAddress, setBizAddress] = useState('');
  const [bizLogoUrl, setBizLogoUrl] = useState('');
  const [uploadingBizLogoKey, setUploadingBizLogoKey] = useState<number | 'form' | null>(null);
  const [bizAllowPromotion, setBizAllowPromotion] = useState(true);

  useEffect(() => {
    if (profile) {
      setFirstName(profile.firstName);
      setLastName(profile.lastName);
      if (profile.username) setUsername(profile.username);
      setPos1(profile.favoritePositions[0] || 'CM');
      setPos2(profile.favoritePositions[1] || 'CDM');
      setPos3(profile.favoritePositions[2] || 'CB');
    }
  }, [profile]);

  useEffect(() => {
    if (privateInfo) {
      setDob(privateInfo.dob);
      setPhone(formatPhoneNumber(privateInfo.phone));
      setEmail(privateInfo.email);
      setEmergencyContact(formatPhoneNumber(privateInfo.emergencyContact));
    }
  }, [privateInfo]);

  useEffect(() => {
    if (photoSubmission && !photoDirty) {
      setPendingPhotoPreview(photoSubmission.pendingPhotoData);
      setPendingPitchPhotoPreview(photoSubmission.pendingPitchPhotoData || '');
      if (photoSubmission.pitchSkinTone !== undefined) {
        setPendingSkinTone(photoSubmission.pitchSkinTone);
      }
    }
  }, [photoSubmission, photoDirty]);

  useEffect(() => {
    if (profile?.photoStatus === 'approved') {
      setPendingPhotoPreview('');
      setPendingPitchPhotoPreview('');
      setPendingSkinTone(profile.pitchSkinTone || '');
      setPhotoDirty(false);
      setSuccessMsg((prev) =>
        prev && prev.toLowerCase().includes('approval') ? null : prev
      );
    }
  }, [profile?.photoStatus, profile?.pitchSkinTone]);

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [cropperState, setCropperState] = useState<{
    profileSrc: string;
    fieldSrc: string;
    activePanel: 'profile' | 'field';
  } | null>(null);
  const [photoSaveError, setPhotoSaveError] = useState<string | null>(null);

  const effectivePhotoStatus = profile?.photoStatus || 'none';
  const displayAvatar =
    effectivePhotoStatus === 'approved' && !photoDirty
      ? profile?.approvedPhotoUrl || pendingPhotoPreview || ''
      : pendingPhotoPreview || profile?.approvedPhotoUrl || '';
  const displayPitchAvatar =
    effectivePhotoStatus === 'approved' && !photoDirty
      ? profile?.approvedPitchPhotoUrl || pendingPitchPhotoPreview || ''
      : pendingPitchPhotoPreview || profile?.approvedPitchPhotoUrl || '';

  const handlePhotoChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    slot: 'profile' | 'field'
  ) => {
    const file = e.target.files?.[0];
    // Reset input value so re-selecting the same image still triggers onChange
    e.target.value = '';
    if (!file) return;
    setError(null);
    setSuccessMsg(null);

    const reader = new FileReader();
    reader.onerror = () => setError('Could not read the selected image file.');
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCropperState({
          profileSrc: slot === 'profile' ? reader.result : displayAvatar,
          fieldSrc: slot === 'field' ? reader.result : displayPitchAvatar,
          activePanel: slot,
        });
      } else {
        setError('Invalid image file.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleConfirmCroppedPhoto = async ({
    profilePhotoDataUrl,
    pitchPhotoDataUrl,
    skinTone,
  }: CroppedPhotoResult) => {
    setError(null);
    setPhotoSaveError(null);
    setSuccessMsg(null);
    setUploadingPhoto(true);
    try {
      const nextProfilePhoto = profilePhotoDataUrl || pendingPhotoPreview;
      const nextPitchPhoto = pitchPhotoDataUrl || pendingPitchPhotoPreview;
      if (profilePhotoDataUrl) setPendingPhotoPreview(profilePhotoDataUrl);
      if (pitchPhotoDataUrl) setPendingPitchPhotoPreview(pitchPhotoDataUrl);
      setPendingSkinTone(skinTone);

      if (profile) {
        const finalProfileData =
          profilePhotoDataUrl || pendingPhotoPreview || profile.approvedPhotoUrl || pitchPhotoDataUrl;
        const finalPitchData =
          pitchPhotoDataUrl ||
          pendingPitchPhotoPreview ||
          profile.approvedPitchPhotoUrl ||
          finalProfileData;
        const batch = writeBatch(db);
        if (profile.role === 'admin') {
          batch.update(doc(db, 'players', user.uid), {
            approvedPhotoUrl: finalProfileData,
            approvedPitchPhotoUrl: finalPitchData,
            pitchSkinTone: skinTone,
            photoStatus: 'approved',
            updatedAt: serverTimestamp(),
          });
          if (photoSubmission && photoSubmission.status === 'pending') {
            batch.update(doc(db, 'player_photos', user.uid), {
              status: 'approved',
              rejectionReason: '',
            });
          }
          await batch.commit();
          setPhotoDirty(false);
          setSuccessMsg('Photos saved and updated across your profile and pitch view.');
        } else {
          batch.set(doc(db, 'player_photos', user.uid), {
            uid: user.uid,
            pendingPhotoData: finalProfileData,
            pendingPitchPhotoData: finalPitchData,
            pitchSkinTone: skinTone,
            status: 'pending',
            rejectionReason: '',
            submittedAt: serverTimestamp(),
          });
          batch.update(doc(db, 'players', user.uid), {
            photoStatus: 'pending',
            updatedAt: serverTimestamp(),
          });
          await batch.commit();
          setPhotoDirty(false);
          setSuccessMsg('Photos saved and sent to admin approval queue.');
        }
      } else {
        if (nextProfilePhoto || nextPitchPhoto) {
          setPhotoDirty(true);
        }
      }
      setCropperState(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to upload photo.';
      setPhotoSaveError(msg);
      setError(msg);
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    if (!firstName.trim() || !lastName.trim()) {
      setError('First name and surname are required.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      setError('Please enter a valid date of birth.');
      return;
    }
    if (phone.replace(/\D/g, '').length !== 10 || emergencyContact.replace(/\D/g, '').length !== 10) {
      setError('Phone and emergency phone must be 10 digits (xxx-xxx-xxxx).');
      return;
    }
    if (new Set([pos1, pos2, pos3]).size < 3) {
      setError('Please choose 3 distinct favorite positions.');
      return;
    }

    if (!profile) {
      for (const key of RADAR_STAT_KEYS) {
        const val = parsedSelfSkills[key];
        if (val === null || val < 0 || val > 100) {
          setError(`Please enter your ${RADAR_STAT_META[key].label} skill level (0–100).`);
          return;
        }
      }
    }

    const cleanUsername = username.trim().toLowerCase();
    if (cleanUsername) {
      const uVal = validateUsername(cleanUsername);
      if (!uVal.valid) {
        setError(uVal.error || 'Invalid username.');
        return;
      }
    }

    setSaving(true);
    const computedAge = calculateAgeFromDob(dob);
    const nextPhotoStatus = photoDirty
      ? 'pending'
      : profile?.photoStatus || (pendingPhotoPreview ? 'pending' : 'none');

    try {
      if (cleanUsername) {
        const avail = await isUsernameAvailable(cleanUsername, user.uid);
        if (!avail) {
          setError('That personal username is already taken by another member.');
          setSaving(false);
          return;
        }
        await claimUsername(cleanUsername, email.trim() || user.email || '', user.uid);
      }

      const isBootstrapAdmin = user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

      const batch = writeBatch(db);

      if (!profile) {
        const initialSkills = {
          attack: parsedSelfSkills.attack!,
          technique: parsedSelfSkills.technique!,
          stamina: parsedSelfSkills.stamina!,
          defense: parsedSelfSkills.defense!,
          speed: parsedSelfSkills.speed!,
          physics: parsedSelfSkills.physics!,
        };
        batch.set(doc(db, 'players', user.uid), {
          uid: user.uid,
          firstName: firstName.trim().slice(0, 60),
          lastName: lastName.trim().slice(0, 60),
          ...(cleanUsername ? { username: cleanUsername } : {}),
          age: computedAge,
          favoritePositions: [pos1, pos2, pos3],
          selfSkills: {
            ...initialSkills,
            overall: computeOverallFromSkills(initialSkills),
          },
          photoStatus: photoDirty ? 'pending' : 'none',
          approvedPhotoUrl: '',
          role: isBootstrapAdmin ? 'admin' : 'player',
          appearances: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(doc(db, 'players', user.uid), {
          firstName: firstName.trim().slice(0, 60),
          lastName: lastName.trim().slice(0, 60),
          ...(cleanUsername ? { username: cleanUsername } : {}),
          age: computedAge,
          favoritePositions: [pos1, pos2, pos3],
          photoStatus: photoDirty ? 'pending' : profile.photoStatus,
          updatedAt: serverTimestamp(),
        });
      }

      batch.set(doc(db, 'player_private', user.uid), {
        uid: user.uid,
        email: email.trim().slice(0, 120),
        dob,
        phone: phone.trim().slice(0, 30),
        emergencyContact: emergencyContact.trim().slice(0, 30),
        updatedAt: serverTimestamp(),
      });

      if (photoDirty && (pendingPhotoPreview || pendingPitchPhotoPreview)) {
        const finalProfileData = pendingPhotoPreview || pendingPitchPhotoPreview;
        const finalPitchData = pendingPitchPhotoPreview || pendingPhotoPreview;
        batch.set(doc(db, 'player_photos', user.uid), {
          uid: user.uid,
          pendingPhotoData: finalProfileData,
          pendingPitchPhotoData: finalPitchData,
          pitchSkinTone: pendingSkinTone,
          status: 'pending',
          rejectionReason: '',
          submittedAt: serverTimestamp(),
        });
      }

      try {
        await batch.commit();
        setPhotoDirty(false);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `players/${user.uid}`);
      }

      setSuccessMsg(
        nextPhotoStatus === 'pending'
          ? 'Profile saved. Your uploaded photo is pending admin approval.'
          : 'Profile saved successfully.'
      );
      onProfileSaved?.();
      if (!isOnboarding) setIsEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const openAddBusiness = () => {
    if (savedBusinesses.length >= MAX_PLAYER_BUSINESSES) {
      setError(`You can add up to ${MAX_PLAYER_BUSINESSES} businesses.`);
      return;
    }
    setError(null);
    setSuccessMsg(null);
    setBizId(makeBusinessId());
    setBizName('');
    setBizCategory('');
    setBizTagline('');
    setBizPhone('');
    setBizWebsite('');
    setBizAddress('');
    setBizLogoUrl('');
    setBizAllowPromotion(true);
    setEditingBusinessIndex('new');
  };

  const openEditBusiness = (index: number) => {
    const target = savedBusinesses[index];
    if (!target) return;
    setError(null);
    setSuccessMsg(null);
    setBizId(target.id || makeBusinessId());
    setBizName(target.businessName || '');
    setBizCategory(target.category || '');
    setBizTagline(target.tagline || '');
    setBizPhone(formatPhoneNumber(target.phone || ''));
    setBizWebsite(target.website || '');
    setBizAddress(target.address || '');
    setBizLogoUrl(target.logoUrl || '');
    setBizAllowPromotion(target.allowPromotion !== false);
    setEditingBusinessIndex(index);
  };

  const closeBusinessForm = () => {
    setEditingBusinessIndex(null);
    setError(null);
  };

  const persistBusinesses = async (nextList: PlayerBusinessInfo[]) => {
    const sanitized = nextList
      .slice(0, MAX_PLAYER_BUSINESSES)
      .map(sanitizeBusinessEntry)
      .filter((b) => b.businessName.length > 0);

    if (privateBusinesses === null) throw new Error('Business details are still loading.');
    await savePlayerBusinesses(user.uid, sanitized, privateBusinesses.length > 0);
  };

  const handleUploadBizLogo = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    setUploadingBizLogoKey('form');
    try {
      const dataUrl = await compressBrandImageFile(file, 220);
      setBizLogoUrl(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not process logo image.');
    } finally {
      setUploadingBizLogoKey(null);
    }
  };

  const handleQuickUploadBizLogo = async (
    index: number,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const target = savedBusinesses[index];
    if (!file || !profile || !target) return;
    setError(null);
    setSuccessMsg(null);
    setUploadingBizLogoKey(index);
    try {
      const dataUrl = await compressBrandImageFile(file, 220);
      const safeLogo = normalizeSafeImageUrl(dataUrl);
      const nextList = savedBusinesses.map((b, idx) =>
        idx === index ? { ...b, logoUrl: safeLogo } : b
      );
      await persistBusinesses(nextList);
      setSuccessMsg(`Logo updated for ${target.businessName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload business logo.');
    } finally {
      setUploadingBizLogoKey(null);
    }
  };

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || editingBusinessIndex === null) return;
    setError(null);
    setSuccessMsg(null);

    const cleanName = bizName.trim().slice(0, 80);
    if (!cleanName) {
      setError('Business name is required.');
      return;
    }

    const normalizedTargetName = cleanName.toLowerCase();
    const hasDuplicateName = savedBusinesses.some((b, idx) => {
      if (editingBusinessIndex !== 'new' && idx === editingBusinessIndex) return false;
      return b.businessName.trim().toLowerCase() === normalizedTargetName;
    });
    if (hasDuplicateName) {
      setError(`You already have a business named "${cleanName}". Please choose a distinct name.`);
      return;
    }

    const rawUrl = bizWebsite.trim();
    const safeUrl = rawUrl ? normalizeSafeHttpUrl(rawUrl) : '';
    if (rawUrl && !safeUrl) {
      setError('Please enter a valid website URL (e.g. https://example.com).');
      return;
    }

    if (editingBusinessIndex === 'new' && savedBusinesses.length >= MAX_PLAYER_BUSINESSES) {
      setError(`You can add up to ${MAX_PLAYER_BUSINESSES} businesses.`);
      return;
    }

    const safeLogo = bizLogoUrl ? normalizeSafeImageUrl(bizLogoUrl) : '';

    setSavingBusiness(true);
    try {
      const entry: PlayerBusinessInfo = sanitizeBusinessEntry({
        id: bizId || makeBusinessId(),
        businessName: cleanName,
        category: bizCategory,
        tagline: bizTagline,
        phone: bizPhone,
        website: safeUrl,
        address: bizAddress,
        logoUrl: safeLogo,
        allowPromotion: bizAllowPromotion,
      });

      const nextList =
        editingBusinessIndex === 'new'
          ? [...savedBusinesses, entry]
          : savedBusinesses.map((b, idx) => (idx === editingBusinessIndex ? entry : b));

      await persistBusinesses(nextList);
      setEditingBusinessIndex(null);
      setSuccessMsg(
        editingBusinessIndex === 'new'
          ? `Added "${entry.businessName}".`
          : `Updated "${entry.businessName}".`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save business info.');
    } finally {
      setSavingBusiness(false);
    }
  };

  const handleDeleteBusiness = async (index: number) => {
    const target = savedBusinesses[index];
    if (!profile || !target) return;
    setError(null);
    setSuccessMsg(null);
    setSavingBusiness(true);
    try {
      const nextList = savedBusinesses.filter((_, idx) => idx !== index);
      await persistBusinesses(nextList);
      if (editingBusinessIndex === index) {
        setEditingBusinessIndex(null);
      } else if (typeof editingBusinessIndex === 'number' && editingBusinessIndex > index) {
        setEditingBusinessIndex(editingBusinessIndex - 1);
      }
      setSuccessMsg(`Removed "${target.businessName}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove business info.');
    } finally {
      setSavingBusiness(false);
    }
  };

  const handleDeleteAccount = async () => {
    setError(null);
    setDeleting(true);
    try {
      const hasPasswordProvider = user.providerData.some((p) => p.providerId === 'password');
      if (hasPasswordProvider) {
        if (!deletePassword) throw new Error('Enter your password to confirm deletion.');
        const credential = EmailAuthProvider.credential(user.email || '', deletePassword);
        await reauthenticateWithCredential(user, credential);
      } else {
        await reauthenticateWithPopup(user, new GoogleAuthProvider());
      }

      const batch = writeBatch(db);
      for (const collection of ['player_photos', 'player_private', 'player_business_private', 'members', 'players']) {
        batch.delete(doc(db, collection, user.uid));
      }
      await batch.commit();
      await deleteUser(user);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        setError('For security, please enter your password above to confirm account deletion.');
      } else {
        setError(err instanceof Error ? err.message : 'Could not delete account.');
      }
    } finally {
      setDeleting(false);
    }
  };

  const hasProfilePhoto = Boolean(displayAvatar);
  const hasSportPhoto = Boolean(displayPitchAvatar);

  return (
    <div className="max-w-3xl mx-auto space-y-5">
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          {isOnboarding ? 'Registration' : 'Profile'}
        </h1>
        {!isOnboarding && profile && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setIsEditing((v) => !v);
                setError(null);
                setSuccessMsg(null);
              }}
              title={isEditing ? 'Cancel edit' : 'Edit profile'}
              aria-label={isEditing ? 'Cancel edit' : 'Edit profile'}
              className={`p-2 rounded-lg border transition-colors ${
                isEditing
                  ? 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {isEditing ? <X className="w-4 h-4" /> : <Pencil className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm((v) => !v)}
              title="Delete account"
              aria-label="Delete account"
              className={`p-2 rounded-lg border transition-colors ${
                showDeleteConfirm
                  ? 'border-red-300 bg-red-50 text-red-700'
                  : 'border-slate-200 bg-white text-slate-500 hover:text-red-700 hover:border-red-200 hover:bg-red-50'
              }`}
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* Compact Photo Status Banner */}
      {effectivePhotoStatus !== 'approved' && (
        <div
          className={`px-3.5 py-2.5 rounded-xl border flex items-center gap-2.5 text-xs ${
            photoDirty && hasProfilePhoto && hasSportPhoto
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {photoDirty && hasProfilePhoto && hasSportPhoto ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          )}
          <span>
            {photoDirty && hasProfilePhoto && hasSportPhoto
              ? 'Both photos ready — click Complete below to save your profile.'
              : photoDirty && (hasProfilePhoto || hasSportPhoto)
                ? `1 of 2 photos ready — please also upload your ${hasProfilePhoto ? 'Sport photo' : 'Profile photo'}.`
                : effectivePhotoStatus === 'pending'
                  ? 'Photos pending admin approval.'
                  : effectivePhotoStatus === 'rejected'
                    ? `Photos declined${photoSubmission?.rejectionReason ? `: ${photoSubmission.rejectionReason}` : '.'}`
                    : 'Please upload 2 photos below: a Profile photo (can be formal) and a Sport photo for the field.'}
          </span>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
          {error}
        </div>
      )}

      {successMsg && (
        <div className="px-3.5 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Collapsible Account Deletion Confirmation (Closed by Default) */}
      {showDeleteConfirm && !isOnboarding && (
        <div className="bg-white border border-red-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs font-semibold text-red-800">Permanently delete account?</span>
          <div className="flex flex-wrap items-center gap-2">
            {user.providerData.some((p) => p.providerId === 'password') && (
              <input
                type="password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Password"
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs"
              />
            )}
            <button
              type="button"
              onClick={handleDeleteAccount}
              disabled={deleting}
              className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap disabled:opacity-60"
            >
              {deleting ? '...' : 'Confirm'}
            </button>
            <button
              type="button"
              onClick={() => setShowDeleteConfirm(false)}
              aria-label="Cancel delete"
              className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Minimal Read-Only Summary View (Default when not onboarding & not editing) */}
      {!isOnboarding && !isEditing && profile ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-5 flex items-center justify-between gap-4 border-b border-slate-100">
            <div className="flex items-center gap-4 min-w-0">
              <div className="relative w-16 h-16 rounded-full bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
                {displayAvatar ? (
                  <img
                    src={displayAvatar}
                    alt={`${profile.firstName} ${profile.lastName}`}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <UserIcon className="w-7 h-7 text-slate-400" />
                )}
              </div>
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-slate-900 truncate">
                  {profile.firstName} {profile.lastName}
                </h2>
                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5 capitalize">
                  <span>{profile.role}</span>
                  {isPlayerTechnicalCommittee(profile) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-sky-700 font-semibold normal-case">
                        Technical Committee
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">Age {profile.age}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">{profile.appearances} apps</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <label
                title="Upload profile photo (formal)"
                className="px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Camera className="w-3.5 h-3.5 text-emerald-700" />
                <span className="hidden sm:inline">Profile</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={uploadingPhoto}
                  onChange={(e) => handlePhotoChange(e, 'profile')}
                  className="hidden"
                />
              </label>
              <label
                title="Upload sport photo (field)"
                className="px-2.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Camera className="w-3.5 h-3.5 text-sky-700" />
                <span className="hidden sm:inline">Sport</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={uploadingPhoto}
                  onChange={(e) => handlePhotoChange(e, 'field')}
                  className="hidden"
                />
              </label>
              {(displayAvatar || displayPitchAvatar) && (
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() =>
                    setCropperState({
                      profileSrc: displayAvatar,
                      fieldSrc: displayPitchAvatar,
                      activePanel: displayAvatar ? 'profile' : 'field',
                    })
                  }
                  title="Crop & adjust both photos"
                  aria-label="Crop and adjust both photos"
                  className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 transition-colors disabled:opacity-50"
                >
                  <Crop className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          <div className="grid sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 text-xs">
            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Username</span>
                <span className="font-mono font-semibold text-slate-900">
                  {profile.username || '—'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Positions</span>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {profile.favoritePositions.join(' / ')}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Email</span>
                <span className="font-medium text-slate-900 truncate">{email || '—'}</span>
              </div>
            </div>

            <div className="p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Phone</span>
                <span className="font-mono-tabular font-medium text-slate-900">{formatPhoneNumber(phone) || '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-slate-500">Emergency</span>
                <span className="font-mono-tabular font-medium text-slate-900">{formatPhoneNumber(emergencyContact) || '—'}</span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSaveProfile} className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
          {/* 2-Photo Upload Section: Profile (formal) + Sport (field) */}
          <div className="space-y-3 pb-5 border-b border-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Photos (2)</h2>
                {effectivePhotoStatus === 'approved' && !photoDirty && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Approved
                  </span>
                )}
                {(effectivePhotoStatus === 'pending' || photoDirty) && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700">
                    <Clock className="w-3.5 h-3.5" /> {photoDirty ? 'Ready' : 'Pending'}
                  </span>
                )}
              </div>
              {(displayAvatar || displayPitchAvatar) && (
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() =>
                    setCropperState({
                      profileSrc: displayAvatar,
                      fieldSrc: displayPitchAvatar,
                      activePanel: displayAvatar ? 'profile' : 'field',
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition-colors disabled:opacity-50"
                >
                  <Crop className="w-3.5 h-3.5" />
                  Adjust Both
                </button>
              )}
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              {/* Slot 1: Profile Photo (can be formal) */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-full bg-slate-100 border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
                    {displayAvatar ? (
                      <img
                        src={displayAvatar}
                        alt="Profile photo preview"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <UserIcon className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">1. Profile Photo</div>
                    <div className="text-[11px] text-slate-500">Can be formal</div>
                  </div>
                </div>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer shrink-0 transition-colors">
                  <Camera className="w-3.5 h-3.5 text-emerald-700" />
                  {uploadingPhoto ? '...' : displayAvatar ? 'Change' : 'Upload'}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={uploadingPhoto}
                    onChange={(e) => handlePhotoChange(e, 'profile')}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Slot 2: Sport Photo (sport theme for field) */}
              <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 bg-slate-50/60">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-12 h-12 rounded-lg pitch-stripes border border-slate-200 overflow-hidden flex items-end justify-center shrink-0">
                    {displayPitchAvatar ? (
                      <img
                        src={displayPitchAvatar}
                        alt="Sport field photo preview"
                        className="w-full h-full object-contain object-bottom"
                      />
                    ) : (
                      <UserIcon className="w-5 h-5 text-white/75 mb-3" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-900">2. Sport Photo</div>
                    <div className="text-[11px] text-slate-500">Sport-themed for field</div>
                  </div>
                </div>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer shrink-0 transition-colors">
                  <Camera className="w-3.5 h-3.5 text-sky-700" />
                  {uploadingPhoto ? '...' : displayPitchAvatar ? 'Change' : 'Upload'}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={uploadingPhoto}
                    onChange={(e) => handlePhotoChange(e, 'field')}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Personal & Emergency Details */}
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Name *</label>
              <input
                type="text"
                required
                maxLength={60}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
                placeholder="Marcus"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Surname *</label>
              <input
                type="text"
                required
                maxLength={60}
                value={lastName}
                onChange={(e) => setLastName(e.target.value)}
                placeholder="Chen"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Personal Username <span className="font-normal text-slate-500">(optional — use to sign in instead of email)</span>
              </label>
              <input
                type="text"
                maxLength={24}
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_.-]/g, ''))}
                placeholder="ali"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Date of Birth *</label>
              <input
                type="date"
                required
                value={dob}
                onChange={(e) => setDob(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono-tabular focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Email *</label>
              <input
                type="email"
                required
                maxLength={120}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Phone *</label>
              <input
                type="tel"
                required
                maxLength={12}
                value={phone}
                onChange={(e) => setPhone(formatPhoneNumber(e.target.value))}
                placeholder="604-555-0142"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono-tabular focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Emergency Phone *</label>
              <input
                type="tel"
                required
                maxLength={12}
                value={emergencyContact}
                onChange={(e) => setEmergencyContact(formatPhoneNumber(e.target.value))}
                placeholder="604-555-0199"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono-tabular focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>
          </div>

          {/* Favorite 3 Positions */}
          <div className="space-y-3 pt-2 border-t border-slate-100">
            <h3 className="text-xs font-semibold text-slate-700">Top 3 Positions</h3>
            <div className="grid sm:grid-cols-3 gap-3">
              {[
                { label: '1st', value: pos1, setter: setPos1 },
                { label: '2nd', value: pos2, setter: setPos2 },
                { label: '3rd', value: pos3, setter: setPos3 },
              ].map((slot) => (
                <div key={slot.label}>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">{slot.label}</label>
                  <select
                    value={slot.value}
                    onChange={(e) => slot.setter(e.target.value)}
                    className="w-full px-2.5 py-2 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  >
                    {SOCCER_POSITIONS.map((p) => (
                      <option key={p} value={p}>
                        {p} — {POSITION_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          {/* Initial Self-Assessed 6 Skill Levels (Onboarding Only — Locked After Registration) */}
          {!profile && (
            <div className="space-y-3 pt-4 border-t border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-slate-800">
                    Your 6 Skill Levels (0–100) *
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1">
                    <Lock className="w-3 h-3 text-slate-400 shrink-0" />
                    <span>
                      Overall is calculated automatically as the average. Player cards are locked after registration and updated by the Technical Committee.
                    </span>
                  </p>
                </div>
                <div className="px-3 py-1.5 rounded-lg bg-slate-900 text-white flex items-center gap-2 shrink-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
                    Overall (Avg)
                  </span>
                  <span className="font-mono-tabular text-base font-extrabold text-emerald-400">
                    {selfOverallPreview !== null ? selfOverallPreview : '—'}
                  </span>
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                {RADAR_STAT_KEYS.map((key) => {
                  const meta = RADAR_STAT_META[key];
                  const valNum = parsedSelfSkills[key];
                  return (
                    <div
                      key={key}
                      className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`self-skill-${key}`}
                          className="text-xs font-semibold text-slate-800"
                        >
                          {meta.label}{' '}
                          <span className="font-mono-tabular text-[10px] font-bold text-slate-400">
                            {meta.short}
                          </span>
                        </label>
                        <input
                          id={`self-skill-${key}`}
                          type="number"
                          required
                          min={0}
                          max={100}
                          step={1}
                          value={selfSkillStrs[key]}
                          onChange={(e) => {
                            const next = e.target.value;
                            if (next === '' || (/^\d{0,3}$/.test(next) && Number(next) <= 100)) {
                              setSelfSkillStrs((prev) => ({ ...prev, [key]: next }));
                            }
                          }}
                          className="w-14 px-2 py-1 rounded-md border border-slate-300 bg-white text-xs font-mono-tabular font-bold text-center text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={valNum ?? 60}
                        aria-label={`${meta.label} skill level`}
                        onChange={(e) =>
                          setSelfSkillStrs((prev) => ({ ...prev, [key]: e.target.value }))
                        }
                        className="w-full accent-emerald-700 cursor-pointer"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
            {!isOnboarding && (
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold transition-colors inline-flex items-center gap-1.5 disabled:opacity-60 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Saving...' : isOnboarding ? 'Complete' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {/* Optional Business Info Section (Supports multiple businesses in Profile after registration) */}
      {!isOnboarding && profile && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Briefcase className="w-4 h-4 text-emerald-700 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-900">
                {savedBusinesses.length > 1 ? 'Businesses' : 'Business'}
              </h2>
              {savedBusinesses.length > 0 && (
                <span className="text-[11px] font-mono-tabular text-slate-400">
                  {savedBusinesses.length}/{MAX_PLAYER_BUSINESSES}
                </span>
              )}
            </div>

            {editingBusinessIndex === null ? (
              savedBusinesses.length < MAX_PLAYER_BUSINESSES && (
                <button
                  type="button"
                  onClick={openAddBusiness}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {savedBusinesses.length > 0 ? 'Add Another' : 'Add Business'}
                </button>
              )
            ) : (
              <button
                type="button"
                onClick={closeBusinessForm}
                aria-label="Cancel business edit"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {(() => {
            const renderBusinessForm = (mode: 'new' | number) => (
              <form
                onSubmit={handleSaveBusiness}
                className="p-5 space-y-4 bg-slate-50/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-700">
                    {mode === 'new' ? 'New Business' : 'Edit Business'}
                  </span>
                </div>

                {/* Business Logo / Image Upload */}
                <div className="flex flex-wrap items-center gap-3 pb-3 border-b border-slate-200/80">
                  <div className="w-14 h-14 rounded-lg bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center p-1">
                    {bizLogoUrl && normalizeSafeImageUrl(bizLogoUrl) ? (
                      <img
                        src={normalizeSafeImageUrl(bizLogoUrl)}
                        alt="Business logo"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <ImagePlus className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5 cursor-pointer transition-colors">
                      <ImagePlus className="w-3.5 h-3.5 text-emerald-700" />
                      {uploadingBizLogoKey === 'form'
                        ? 'Processing...'
                        : bizLogoUrl
                          ? 'Change Logo'
                          : 'Upload Logo'}
                      <input
                        type="file"
                        accept="image/*"
                        disabled={uploadingBizLogoKey !== null}
                        onChange={handleUploadBizLogo}
                        className="hidden"
                      />
                    </label>
                    {bizLogoUrl && (
                      <button
                        type="button"
                        onClick={() => setBizLogoUrl('')}
                        className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Business Name *
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={80}
                      value={bizName}
                      onChange={(e) => setBizName(e.target.value)}
                      placeholder="Business name"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Category
                    </label>
                    <BusinessCategorySelect
                      value={bizCategory}
                      onChange={setBizCategory}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Description / Member Offer
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={bizTagline}
                    onChange={(e) => setBizTagline(e.target.value)}
                    placeholder="Short description or discount for club members"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                  />
                </div>

                <div className="grid sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Business Phone
                    </label>
                    <input
                      type="tel"
                      maxLength={12}
                      value={bizPhone}
                      onChange={(e) => setBizPhone(formatPhoneNumber(e.target.value))}
                      placeholder="604-555-0142"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-mono-tabular focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Website / Social
                    </label>
                    <input
                      type="text"
                      maxLength={300}
                      value={bizWebsite}
                      onChange={(e) => setBizWebsite(e.target.value)}
                      placeholder="https://..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      City / Address
                    </label>
                    <input
                      type="text"
                      maxLength={120}
                      value={bizAddress}
                      onChange={(e) => setBizAddress(e.target.value)}
                      placeholder="North Vancouver"
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={bizAllowPromotion}
                    onChange={(e) => setBizAllowPromotion(e.target.checked)}
                    className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                  />
                  <span>Allow featuring in club ads & announcements</span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200/80">
                  <div>
                    {typeof mode === 'number' && (
                      <button
                        type="button"
                        disabled={savingBusiness}
                        onClick={() => handleDeleteBusiness(mode)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-700 hover:bg-rose-50 inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Remove
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={closeBusinessForm}
                      className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={savingBusiness || uploadingBizLogoKey !== null}
                      className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingBusiness ? 'Saving...' : mode === 'new' ? 'Add Business' : 'Save'}
                    </button>
                  </div>
                </div>
              </form>
            );

            return (
              <div className="divide-y divide-slate-100">
                {editingBusinessIndex === 'new' && renderBusinessForm('new')}

                {savedBusinesses.length === 0 && editingBusinessIndex === null && (
                  <div className="px-5 py-4 flex items-center justify-between gap-3 text-xs text-slate-500">
                    <span>No business info added yet.</span>
                  </div>
                )}

                {savedBusinesses.map((biz, idx) => {
                  if (editingBusinessIndex === idx) {
                    return <div key={biz.id || `biz_${idx}`}>{renderBusinessForm(idx)}</div>;
                  }

                  const safeLogo = biz.logoUrl ? normalizeSafeImageUrl(biz.logoUrl) : '';
                  const safeWeb = biz.website ? normalizeSafeHttpUrl(biz.website) : '';
                  const isUploadingThisLogo = uploadingBizLogoKey === idx;

                  return (
                    <div key={biz.id || `biz_${idx}`} className="p-5 space-y-3 text-xs">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="w-14 h-14 rounded-lg bg-slate-50 border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center p-1">
                            {safeLogo ? (
                              <img
                                src={safeLogo}
                                alt={biz.businessName}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-contain"
                              />
                            ) : (
                              <ImagePlus className="w-5 h-5 text-slate-400" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-slate-900">
                                {biz.businessName}
                              </span>
                              {biz.category && (
                                <>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="text-slate-500">{biz.category}</span>
                                </>
                              )}
                            </div>
                            {biz.tagline && (
                              <p className="text-slate-600 mt-0.5">{biz.tagline}</p>
                            )}
                            <div className="flex flex-wrap items-center gap-3 mt-1.5">
                              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 cursor-pointer">
                                <ImagePlus className="w-3.5 h-3.5" />
                                {isUploadingThisLogo
                                  ? 'Uploading...'
                                  : safeLogo
                                    ? 'Change Logo'
                                    : 'Upload Logo'}
                                <input
                                  type="file"
                                  accept="image/*"
                                  disabled={uploadingBizLogoKey !== null}
                                  onChange={(e) => handleQuickUploadBizLogo(idx, e)}
                                  className="hidden"
                                />
                              </label>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <span
                                className={`font-medium ${
                                  biz.allowPromotion ? 'text-emerald-700' : 'text-slate-400'
                                }`}
                              >
                                {biz.allowPromotion ? 'Featured eligible' : 'Private'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={savingBusiness}
                            onClick={() => openEditBusiness(idx)}
                            title="Edit business"
                            aria-label={`Edit ${biz.businessName}`}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-slate-900 transition-colors disabled:opacity-50"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={savingBusiness}
                            onClick={() => handleDeleteBusiness(idx)}
                            title="Remove business"
                            aria-label={`Remove ${biz.businessName}`}
                            className="p-1.5 rounded-lg border border-slate-200 bg-white hover:bg-rose-50 hover:border-rose-200 text-slate-500 hover:text-rose-700 transition-colors disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {(biz.phone || safeWeb || biz.address) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-2 border-t border-slate-100 text-slate-600">
                          {biz.phone && (
                            <span className="inline-flex items-center gap-1.5 font-mono-tabular">
                              <Phone className="w-3.5 h-3.5 text-slate-400" />
                              {formatPhoneNumber(biz.phone)}
                            </span>
                          )}
                          {biz.address && (
                            <span className="inline-flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-slate-400" />
                              {biz.address}
                            </span>
                          )}
                          {safeWeb && (
                            <a
                              href={safeWeb}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                              {biz.website.replace(/^https?:\/\//i, '')}
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>
      )}
      {/* Interactive Dual-Photo Crop & Zoom Modal (Left = Profile, Right = Field/Sport) */}
      {cropperState && (
        <CircularPhotoCropper
          key={`${cropperState.activePanel}_${cropperState.profileSrc.slice(-16)}_${cropperState.fieldSrc.slice(-16)}`}
          profileImageSrc={cropperState.profileSrc}
          fieldImageSrc={cropperState.fieldSrc}
          initialActivePanel={cropperState.activePanel}
          busy={uploadingPhoto}
          confirmLabel={profile ? 'Save & Upload Photos' : 'Apply Photos'}
          initialSkinTone={pendingSkinTone || undefined}
          externalError={photoSaveError}
          onCancel={() => {
            if (!uploadingPhoto) {
              setPhotoSaveError(null);
              setCropperState(null);
            }
          }}
          onConfirm={handleConfirmCroppedPhoto}
        />
      )}
    </div>
  );
};

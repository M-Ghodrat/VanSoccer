import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { onIdTokenChanged, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Archive,
  Award,
  BarChart3,
  BellRing,
  BookOpen,
  Briefcase,
  CalendarCheck,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  DollarSign,
  Loader2,
  LogOut,
  Megaphone,
  Menu,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  Scale,
  Settings,
  Shield,
  X,
} from 'lucide-react';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  ClubNotification,
  ClubPayment,
  ClubSettings,
  DEFAULT_RIBBON_CONFIG,
  DropInMatch,
  getPlayerBusinesses,
  isPlayerTechnicalCommittee,
  MatchVote,
  PaymentSenderAlias,
  PlayerPhotoSubmission,
  PlayerPrivateInfo,
  PlayerProfile,
  PlayerRating,
  RibbonConfig,
} from './types';
import {
  DEFAULT_CLUB_SETTINGS,
  DEFAULT_MAX_PLAYERS,
  DEFAULT_MONTHLY_FEE,
  formatMatchDisplayTitle,
  getAttendanceWindow,
  getMonthKey,
  isRedundantMatchTitle,
  partitionAttendingVotes,
} from './utils/clubUtils';
import { isTestPlayerUid } from './utils/testPlayers';
import { AuthGate } from './components/AuthGate';
import { MatchdayView } from './components/MatchdayView';
import { MatchesView } from './components/MatchesView';
import { StatsView } from './components/StatsView';
import { ClubRibbon } from './components/ClubRibbon';
import { ClubBrandMark } from './components/ClubBrandMark';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';
import {
  clearGmailAccessToken,
  fetchGmailFullMessagesPage,
  getGmailAccessToken,
  subscribeGmailToken,
} from './utils/gmailAuth';
import {
  ExtractedEmailPayment,
  extractPaymentFromGmailDetail,
} from './utils/gmailPayments';
import { formatPhoneNumber } from './utils/phone';

const ProfileView = lazy(() => import('./components/ProfileView').then((module) => ({ default: module.ProfileView })));
const ManagerHub = lazy(() => import('./components/ManagerHub').then((module) => ({ default: module.ManagerHub })));
const AdminHub = lazy(() => import('./components/AdminHub').then((module) => ({ default: module.AdminHub })));
const PaymentsHub = lazy(() => import('./components/PaymentsHub').then((module) => ({ default: module.PaymentsHub })));
const RibbonManager = lazy(() => import('./components/RibbonManager').then((module) => ({ default: module.RibbonManager })));
const PlayerRatingDeck = lazy(() => import('./components/PlayerRatingDeck').then((module) => ({ default: module.PlayerRatingDeck })));
const ClubRulesView = lazy(() => import('./components/ClubRulesView').then((module) => ({ default: module.ClubRulesView })));
const BusinessDirectoryView = lazy(() => import('./components/BusinessDirectoryView').then((module) => ({ default: module.BusinessDirectoryView })));

type AppTab =
  | 'lineup'
  | 'matchday'
  | 'matches'
  | 'stats'
  | 'directory'
  | 'education'
  | 'news'
  | 'conduct'
  | 'ratings'
  | 'payments'
  | 'setting'
  | 'admin'
  | 'ribbon'
  | 'profile';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('matchday');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const hasSetInitialRoleTabRef = useRef(false);

  const [myProfile, setMyProfile] = useState<PlayerProfile | null>(null);
  const [profileLoaded, setProfileLoaded] = useState(false);
  const [myPrivateInfo, setMyPrivateInfo] = useState<PlayerPrivateInfo | null>(null);
  const [myPhotoSubmission, setMyPhotoSubmission] = useState<PlayerPhotoSubmission | null>(null);

  const [settings, setSettings] = useState<ClubSettings>({
    ...DEFAULT_CLUB_SETTINGS,
    updatedBy: 'system',
  });
  const [ribbonConfig, setRibbonConfig] = useState<RibbonConfig>(DEFAULT_RIBBON_CONFIG);
  const [ribbonHasUnsavedChanges, setRibbonHasUnsavedChanges] = useState(false);
  const [pendingTabTarget, setPendingTabTarget] = useState<AppTab | null>(null);
  const [applyingBeforeLeave, setApplyingBeforeLeave] = useState(false);
  const ribbonApplyHandlerRef = useRef<(() => Promise<boolean>) | null>(null);
  const [players, setPlayers] = useState<PlayerProfile[]>([]);
  const [matches, setMatches] = useState<DropInMatch[]>([]);
  const [payments, setPayments] = useState<ClubPayment[]>([]);
  const [paymentsLoaded, setPaymentsLoaded] = useState(false);
  const [activeMatchVotes, setActiveMatchVotes] = useState<MatchVote[]>([]);
  const [ratings, setRatings] = useState<PlayerRating[]>([]);
  const [allPrivateInfos, setAllPrivateInfos] = useState<PlayerPrivateInfo[]>([]);
  const [paymentAliases, setPaymentAliases] = useState<PaymentSenderAlias[]>([]);
  const [allPhotoSubmissions, setAllPhotoSubmissions] = useState<PlayerPhotoSubmission[]>([]);
  const [notifications, setNotifications] = useState<ClubNotification[]>([]);

  const [isAdminFlag, setIsAdminFlag] = useState(false);
  const [isManagerFlag, setIsManagerFlag] = useState(false);
  const [isTechCommitteeFlag, setIsTechCommitteeFlag] = useState(false);
  const lastAuthUid = useRef<string | null>(null);
  const [memberUid, setMemberUid] = useState<string | null>(null);
  const [membershipCheckedUid, setMembershipCheckedUid] = useState<string | null>(null);
  const [gmailAccessToken, setGmailAccessToken] = useState<string | null>(() =>
    getGmailAccessToken()
  );
  const [cachedEmailReceipts, setCachedEmailReceipts] = useState<ExtractedEmailPayment[]>([]);
  const lastReceiptPollRef = useRef<number>(0);

  // Auth + ID token listener (tracks emailVerified transitions cleanly)
  useEffect(() => {
    const unsub = onIdTokenChanged(auth, async (firebaseUser) => {
      const uid = firebaseUser?.uid ?? null;
      const userChanged = uid !== lastAuthUid.current;
      lastAuthUid.current = uid;
      setUser(firebaseUser);
      const verified = Boolean(firebaseUser?.emailVerified);
      setIsEmailVerified(verified);
      setAuthReady(true);

      if (userChanged || !firebaseUser || !verified) {
        setMyProfile(null);
        setProfileLoaded(false);
        setPaymentsLoaded(false);
        setMemberUid(null);
        setMembershipCheckedUid(null);
        setIsAdminFlag(false);
        setIsManagerFlag(false);
        setIsTechCommitteeFlag(false);
      }
      if (!firebaseUser || !verified) return;

      // Ensure cached JWT actually reflects email_verified: true for Firestore rules
      try {
        const tokenResult = await firebaseUser.getIdTokenResult();
        if (tokenResult.claims.email_verified !== true) {
          await firebaseUser.getIdToken(true);
        }
      } catch {
        // Non-fatal; Firestore writes will also refresh on retry if needed
      }

      // Bootstrap admin grant document for runtime admin email
      if (firebaseUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
        try {
          const adminDocRef = doc(db, 'admins', firebaseUser.uid);
          const snap = await getDoc(adminDocRef);
          if (!snap.exists()) {
            await setDoc(adminDocRef, {
              uid: firebaseUser.uid,
              email: firebaseUser.email,
              grantedBy: 'bootstrap',
              createdAt: serverTimestamp(),
            });
          }
          setIsAdminFlag(true);
          setIsManagerFlag(true);
        } catch {
          setIsAdminFlag(true);
          setIsManagerFlag(true);
        }
      }
    });
    return () => unsub();
  }, []);

  // Core user + club subscriptions (only when signed in & verified)
  useEffect(() => {
    if (!user || !isEmailVerified) return;

    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'players', user.uid),
        (snap) => {
          setMyProfile(snap.exists() ? (snap.data() as PlayerProfile) : null);
          setProfileLoaded(true);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `players/${user.uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'player_private', user.uid),
        (snap) => {
          if (snap.exists()) {
            const raw = snap.data() as PlayerPrivateInfo;
            setMyPrivateInfo({
              ...raw,
              phone: formatPhoneNumber(raw.phone),
              emergencyContact: formatPhoneNumber(raw.emergencyContact),
            });
          } else {
            setMyPrivateInfo(null);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, `player_private/${user.uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'player_photos', user.uid),
        (snap) => {
          setMyPhotoSubmission(snap.exists() ? (snap.data() as PlayerPhotoSubmission) : null);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `player_photos/${user.uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'admins', user.uid),
        (snap) => {
          const bootstrap = user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
          setIsAdminFlag(snap.exists() || bootstrap);
        },
        () => {
          const bootstrap = user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
          setIsAdminFlag(bootstrap);
        }
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'managers', user.uid),
        (snap) => {
          setIsManagerFlag(snap.exists());
        },
        () => setIsManagerFlag(false)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'technical_committee', user.uid),
        (snap) => {
          setIsTechCommitteeFlag(snap.exists());
        },
        () => setIsTechCommitteeFlag(false)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'members', user.uid),
        (snap) => {
          setMemberUid(snap.exists() ? user.uid : null);
          setMembershipCheckedUid(user.uid);
        },
        () => {
          setMemberUid(null);
          setMembershipCheckedUid(user.uid);
        }
      )
    );

    return () => unsubs.forEach((unsubscribe) => unsubscribe());
  }, [user, isEmailVerified]);

  const isBootstrappedAdmin = Boolean(
    user?.email && user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );

  const effectiveRole: 'admin' | 'manager' | 'player' =
    isAdminFlag || isBootstrappedAdmin
      ? 'admin'
      : isManagerFlag
        ? 'manager'
        : 'player';

  const isManagerOrAdmin = effectiveRole === 'manager' || effectiveRole === 'admin';
  const isAdmin = effectiveRole === 'admin';
  const isTechnicalCommittee = isManagerOrAdmin || isTechCommitteeFlag;

  const isApprovedMember = Boolean(
    user && isEmailVerified && (memberUid === user.uid || isManagerOrAdmin || isTechnicalCommittee)
  );

  useEffect(() => {
    setPaymentsLoaded(false);
    setPayments([]);
    setRatings([]);
    if (!user || !isApprovedMember) return;
    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'settings', 'clubConfig'),
        (snap) => {
          if (snap.exists()) {
            setSettings(snap.data() as ClubSettings);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'settings/clubConfig')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'ribbon', 'config'),
        (snap) => {
          if (snap.exists()) {
            const raw = snap.data() as RibbonConfig;
            setRibbonConfig({
              ...raw,
              items: Array.isArray(raw.items)
                ? raw.items.map((item) => ({
                    ...item,
                    phone: item.phone ? formatPhoneNumber(item.phone) : item.phone,
                  }))
                : DEFAULT_RIBBON_CONFIG.items,
            });
          } else {
            setRibbonConfig(DEFAULT_RIBBON_CONFIG);
          }
        },
        (err) => handleFirestoreError(err, OperationType.GET, 'ribbon/config')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'players'), where('role', 'in', ['player', 'manager', 'admin'])),
        (snap) => {
          setPlayers(snap.docs.map((d) => d.data() as PlayerProfile));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'players')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'matches'), where('status', 'in', ['open', 'locked', 'completed'])),
        (snap) => {
          const items = snap.docs.map((d) => d.data() as DropInMatch);
          items.sort((a, b) => {
            const ta = (a.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
            const tb = (b.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
            return tb - ta;
          });
          setMatches(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'matches')
      )
    );

    unsubs.push(
      onSnapshot(
        isManagerOrAdmin
          ? collection(db, 'payments')
          : query(collection(db, 'payments'), where('uid', '==', user.uid)),
        (snap) => {
          setPayments(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<ClubPayment, 'id'>),
            }))
          );
          setPaymentsLoaded(true);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'payments')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'notifications'), where('recipientUid', '==', user.uid)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ClubNotification, 'id'>),
          }));
          items.sort((a, b) => {
            const ta = (a.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
            const tb = (b.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
            return tb - ta;
          });
          setNotifications(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'player_ratings'), where('skill', '>=', 0), where('skill', '<=', 100)),
        (snap) => {
          setRatings(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<PlayerRating, 'id'>),
            }))
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'player_ratings')
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [user, isApprovedMember, isManagerOrAdmin]);

  // Manager/Admin privileged subscriptions
  useEffect(() => {
    if (!user || !isEmailVerified || !isManagerOrAdmin) {
      setAllPrivateInfos([]);
      setPaymentAliases([]);
      setAllPhotoSubmissions([]);
      return;
    }

    const unsubs: (() => void)[] = [];

    unsubs.push(
      onSnapshot(
        query(collection(db, 'payment_aliases'), where('uid', '>', '')),
        (snap) => {
          setPaymentAliases(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<PaymentSenderAlias, 'id'>),
            }))
          );
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'payment_aliases')
      )
    );

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'player_private'), where('uid', '>', '')),
          (snap) => {
            setAllPrivateInfos(
              snap.docs.map((d) => {
                const raw = d.data() as PlayerPrivateInfo;
                return {
                  ...raw,
                  phone: formatPhoneNumber(raw.phone),
                  emergencyContact: formatPhoneNumber(raw.emergencyContact),
                };
              })
            );
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'player_private')
        )
      );

      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'player_photos'),
            where('status', '==', 'pending')
          ),
          (snap) => {
            setAllPhotoSubmissions(snap.docs.map((d) => d.data() as PlayerPhotoSubmission));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'player_photos')
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [user, isEmailVerified, isManagerOrAdmin, isAdmin]);

  const activeMatch = useMemo(
    () => matches.find((m) => m.status === 'open' || m.status === 'locked') || null,
    [matches]
  );

  const completedMatches = useMemo(
    () =>
      matches
        .filter((m) => m.status === 'completed')
        .sort((a, b) => new Date(b.kickoffIso).getTime() - new Date(a.kickoffIso).getTime()),
    [matches]
  );

  // Active match votes listener
  useEffect(() => {
    if (!user || !isApprovedMember || !activeMatch) {
      setActiveMatchVotes([]);
      return;
    }

    const unsub = onSnapshot(
      query(
        collection(db, 'matches', activeMatch.id, 'votes'),
        where('matchId', '==', activeMatch.id)
      ),
      (snap) => {
        setActiveMatchVotes(snap.docs.map((d) => d.data() as MatchVote));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `matches/${activeMatch.id}/votes`)
    );

    return () => unsub();
  }, [user, isApprovedMember, activeMatch]);

  const playersById = useMemo(() => new Map(players.map((p) => [p.uid, p])), [players]);
  const myVoteOnActiveMatch = useMemo(
    () => (user ? activeMatchVotes.find((v) => v.uid === user.uid) || null : null),
    [activeMatchVotes, user]
  );

  const pendingPhotosCount = useMemo(() => {
    if (!isAdmin) return 0;
    const pendingInSubmissions = allPhotoSubmissions.filter((s) => s.status === 'pending');
    const orphanedPending = players.filter(
      (p) =>
        p.photoStatus === 'pending' &&
        !pendingInSubmissions.some((sub) => sub.uid === p.uid)
    );
    return pendingInSubmissions.length + orphanedPending.length;
  }, [isAdmin, allPhotoSubmissions, players]);

  // Track Gmail token and background-check new payment emails for managers/admins
  useEffect(() => {
    return subscribeGmailToken((token) => {
      setGmailAccessToken(token);
      if (!token) {
        setCachedEmailReceipts([]);
      }
    });
  }, []);

  useEffect(() => {
    if (!user || !isEmailVerified || !isManagerOrAdmin || !gmailAccessToken) return;
    let cancelled = false;
    const fee = settings.monthlyFee ?? DEFAULT_MONTHLY_FEE;

    const pollReceipts = async (force = false) => {
      const now = Date.now();
      if (!force && now - lastReceiptPollRef.current < 25_000) return;
      lastReceiptPollRef.current = now;
      try {
        const res = await fetchGmailFullMessagesPage(gmailAccessToken, { maxResults: 25 });
        if (cancelled) return;
        const parsed = res.messages.map((detail) => extractPaymentFromGmailDetail(detail, fee));
        setCachedEmailReceipts(parsed);
      } catch {
        // Silent background check; token expiration is handled by gmailAuth listener
      }
    };

    void pollReceipts(true);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollReceipts(false);
      }
    }, 90_000);
    const onFocus = () => void pollReceipts(false);
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
    };
  }, [user, isEmailVerified, isManagerOrAdmin, gmailAccessToken, settings.monthlyFee]);

  const importedPaymentMsgIds = useMemo(() => {
    const set = new Set<string>();
    for (const pay of payments) {
      if (pay.paid && pay.gmailMessageId) {
        set.add(pay.gmailMessageId);
      }
    }
    return set;
  }, [payments]);

  const newEmailPaymentCount = useMemo(() => {
    if (!isManagerOrAdmin || !gmailAccessToken) return 0;
    return cachedEmailReceipts.filter(
      (r) => r.isPayment && !importedPaymentMsgIds.has(r.messageId)
    ).length;
  }, [isManagerOrAdmin, gmailAccessToken, cachedEmailReceipts, importedPaymentMsgIds]);

  // Ensure unpaid members are removed from active match Coming votes & team sheets
  useEffect(() => {
    if (
      !user ||
      !isEmailVerified ||
      !isManagerOrAdmin ||
      !paymentsLoaded ||
      !activeMatch ||
      activeMatch.status === 'completed'
    ) {
      return;
    }

    const matchMonthKey = getMonthKey(activeMatch.kickoffIso);
    const paymentMap = new Map<string, boolean>();
    for (const p of payments) {
      if (p.monthKey === matchMonthKey) {
        paymentMap.set(p.uid, p.paid);
      }
    }

    const isInvalidUnpaid = (uid: string) => {
      const explicitStatus = paymentMap.get(uid);
      if (explicitStatus === false) return true;
      if (explicitStatus === true) return false;
      return !isTestPlayerUid(uid);
    };

    const maxPlayers = settings.maxPlayers ?? DEFAULT_MAX_PLAYERS;
    const { confirmedVotes, waitlistedVotes } = partitionAttendingVotes(activeMatchVotes, maxPlayers);
    const confirmedUidSet = new Set(confirmedVotes.map((v) => v.uid));

    const unpaidComingVotes = activeMatchVotes.filter((v) => v.attending && isInvalidUnpaid(v.uid));
    const formationHasUnpaid = Boolean(
      activeMatch.currentFormation?.teams.some((t) => t.players.some((pl) => isInvalidUnpaid(pl.uid)))
    );

    if (unpaidComingVotes.length === 0 && !formationHasUnpaid) return;

    const batch = writeBatch(db);
    let freedConfirmedSpots = 0;
    for (const v of unpaidComingVotes) {
      batch.delete(doc(db, 'matches', activeMatch.id, 'votes', v.uid));
      if (confirmedUidSet.has(v.uid)) {
        freedConfirmedSpots += 1;
      }
    }

    if (freedConfirmedSpots > 0) {
      const eligibleWaitlist = waitlistedVotes.filter((w) => !isInvalidUnpaid(w.uid));
      const promotedList = eligibleWaitlist.slice(0, freedConfirmedSpots);
      promotedList.forEach((promoted, idx) => {
        if (!playersById.has(promoted.uid)) return;
        const notifId = `notif_${Date.now()}_${idx}_${promoted.uid.slice(0, 12)}`;
        batch.set(doc(db, 'notifications', notifId), {
          id: notifId,
          recipientUid: promoted.uid,
          matchId: activeMatch.id,
          matchTitle: formatMatchDisplayTitle(activeMatch).slice(0, 120),
          type: 'waitlist_promoted',
          message: `A spot opened up for ${formatMatchDisplayTitle(activeMatch)}! You have been moved off the waiting list into the confirmed lineup.`,
          read: false,
          createdBy: user.uid,
          createdAt: serverTimestamp(),
        });
      });
    }

    if (formationHasUnpaid && activeMatch.currentFormation) {
      const cleanedFormation = {
        ...activeMatch.currentFormation,
        teams: activeMatch.currentFormation.teams.map((t) => ({
          ...t,
          players: t.players.filter((pl) => !isInvalidUnpaid(pl.uid)),
        })),
      };
      batch.update(doc(db, 'matches', activeMatch.id), {
        currentFormation: cleanedFormation,
        updatedAt: serverTimestamp(),
      });
    }
    batch.commit().catch((error) => console.error('Could not reconcile match eligibility:', error));
  }, [user, isEmailVerified, isManagerOrAdmin, paymentsLoaded, activeMatch, activeMatchVotes, payments, settings.maxPlayers, playersById]);

  // Default managers/admins to Lineup on first profile load, and keep non-managers off restricted tabs
  useEffect(() => {
    if (!user || !isEmailVerified) {
      hasSetInitialRoleTabRef.current = false;
      return;
    }
    if (!profileLoaded) return;

    if (!hasSetInitialRoleTabRef.current) {
      hasSetInitialRoleTabRef.current = true;
      if (isManagerOrAdmin) {
        setActiveTab('lineup');
      }
      return;
    }

    const managerOnlyTabs: AppTab[] = ['lineup', 'payments', 'setting'];
    const closedTabs: AppTab[] = ['education', 'news'];
    if (closedTabs.includes(activeTab)) {
      setActiveTab(isManagerOrAdmin ? 'lineup' : 'matchday');
    } else if (!isManagerOrAdmin && managerOnlyTabs.includes(activeTab)) {
      setActiveTab('matchday');
    } else if (!isAdmin && (activeTab === 'admin' || activeTab === 'ribbon')) {
      setActiveTab(isManagerOrAdmin ? 'lineup' : 'matchday');
    }
  }, [user, isEmailVerified, profileLoaded, isManagerOrAdmin, isAdmin, activeTab]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Loading Persepolis Vancouver Football Club Society (PVFCS)...</div>
      </div>
    );
  }

  if (!user || !isEmailVerified) {
    return (
      <AuthGate
        unverifiedUser={user && !isEmailVerified ? user : null}
        onUserVerified={async () => {
          const current = auth.currentUser;
          if (!current) return;
          await current.reload();
          await current.getIdToken(true);
          setUser(auth.currentUser);
          setIsEmailVerified(Boolean(auth.currentUser?.emailVerified));
        }}
      />
    );
  }

  if (!profileLoaded) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <div className="text-sm font-medium text-slate-600">Loading player roster...</div>
      </div>
    );
  }

  if (myProfile && !isApprovedMember) {
    return (
      <main className="min-h-screen grid place-content-center gap-4 p-6 text-center">
        <h1 className="text-xl font-semibold">
          {membershipCheckedUid === user.uid ? 'Club approval pending' : 'Checking club membership…'}
        </h1>
        <p>Ask a club admin to approve your account.</p>
        <button type="button" onClick={() => void signOut(auth)} className="underline">Sign out</button>
      </main>
    );
  }

  const effectiveProfile: PlayerProfile | null = myProfile
    ? { ...myProfile, role: effectiveRole, isTechnicalCommittee }
    : null;

  const technicalCommitteeIds = new Set<string>();
  for (const p of players) {
    if (!isTestPlayerUid(p.uid) && isPlayerTechnicalCommittee(p)) {
      technicalCommitteeIds.add(p.uid);
    }
  }
  if (isTechnicalCommittee && user) {
    technicalCommitteeIds.add(user.uid);
  }
  const technicalCommitteeCount = technicalCommitteeIds.size;

  const navItems: {
    id: AppTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    visible: boolean;
    disabled?: boolean;
    comingSoon?: boolean;
    section: 'club' | 'ops' | 'upcoming';
    tier: 'player' | 'manager' | 'admin';
  }[] = [
    { id: 'matchday', label: 'Matchday', icon: CalendarCheck, visible: true, section: 'club', tier: 'player' },
    { id: 'matches', label: 'Matches Archive', icon: Archive, visible: true, section: 'club', tier: 'player' },
    { id: 'stats', label: 'Stats', icon: BarChart3, visible: true, section: 'club', tier: 'player' },
    { id: 'ratings', label: 'Player Cards', icon: Award, visible: true, section: 'club', tier: 'player' },
    { id: 'conduct', label: 'Code of Conduct', icon: Scale, visible: true, section: 'club', tier: 'player' },
    { id: 'directory', label: 'Business Directory', icon: Briefcase, visible: true, section: 'club', tier: 'player' },
    { id: 'lineup', label: 'Match', icon: ClipboardList, visible: isManagerOrAdmin, section: 'ops', tier: 'manager' },
    { id: 'payments', label: 'Payments', icon: DollarSign, visible: isManagerOrAdmin, section: 'ops', tier: 'manager' },
    { id: 'setting', label: 'Setting', icon: Settings, visible: isManagerOrAdmin, section: 'ops', tier: 'manager' },
    { id: 'ribbon', label: 'Ads & Notices', icon: Megaphone, visible: isAdmin, section: 'ops', tier: 'admin' },
    { id: 'admin', label: 'Admin', icon: Shield, visible: isAdmin, section: 'ops', tier: 'admin' },
    { id: 'news', label: 'News', icon: Newspaper, visible: true, disabled: true, comingSoon: true, section: 'upcoming', tier: 'player' },
    { id: 'education', label: 'Education', icon: BookOpen, visible: true, disabled: true, comingSoon: true, section: 'upcoming', tier: 'player' },
  ];

  const visibleNavItems = navItems.filter((item) => item.visible);
  const activeNavItem =
    visibleNavItems.find((item) => item.id === activeTab) || visibleNavItems[0];
  const activePageLabel = activeTab === 'profile' ? 'Profile' : activeNavItem?.label;

  const unreadNotifications = notifications.filter((n) => !n.read);

  const dismissNotification = async (notifId: string) => {
    try {
      await updateDoc(doc(db, 'notifications', notifId), { read: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `notifications/${notifId}`);
    }
  };

  const showUnvotedNotice =
    Boolean(effectiveProfile) &&
    Boolean(activeMatch) &&
    activeMatch?.status !== 'completed' &&
    !myVoteOnActiveMatch &&
    Boolean(activeMatch && getAttendanceWindow(activeMatch, Date.now()).canJoin);

  const showPhotoNotice =
    Boolean(effectiveProfile) &&
    effectiveProfile?.photoStatus !== 'approved';

  const sidebarAvatarUrl =
    effectiveProfile?.photoStatus === 'pending' && myPhotoSubmission?.pendingPhotoData
      ? myPhotoSubmission.pendingPhotoData
      : effectiveProfile?.approvedPhotoUrl || myPhotoSubmission?.pendingPhotoData || '';

  const handleSelectTab = (tabId: AppTab) => {
    if (tabId === 'education' || tabId === 'news') {
      return;
    }
    if (activeTab === 'ribbon' && tabId !== 'ribbon' && ribbonHasUnsavedChanges) {
      setPendingTabTarget(tabId);
      setMobileMenuOpen(false);
      return;
    }
    setActiveTab(tabId);
    setMobileMenuOpen(false);
  };

  const handleConfirmApplyAndLeave = async () => {
    if (!pendingTabTarget) return;
    const target = pendingTabTarget;
    if (!ribbonApplyHandlerRef.current) {
      setRibbonHasUnsavedChanges(false);
      setPendingTabTarget(null);
      setActiveTab(target);
      return;
    }
    setApplyingBeforeLeave(true);
    try {
      const applied = await ribbonApplyHandlerRef.current();
      if (applied) {
        setRibbonHasUnsavedChanges(false);
        setPendingTabTarget(null);
        setActiveTab(target);
      } else {
        setPendingTabTarget(null);
      }
    } finally {
      setApplyingBeforeLeave(false);
    }
  };

  const handleDiscardAndLeave = () => {
    if (!pendingTabTarget) return;
    const target = pendingTabTarget;
    setRibbonHasUnsavedChanges(false);
    setPendingTabTarget(null);
    setActiveTab(target);
  };

  const getNavButtonClasses = (
    _tier: 'player' | 'manager' | 'admin',
    isActive: boolean,
    isDisabled: boolean
  ) => {
    if (isDisabled) {
      return 'text-slate-400 cursor-not-allowed border border-transparent';
    }
    return isActive
      ? 'bg-emerald-50 text-emerald-800 font-semibold border border-emerald-200/70'
      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 border border-transparent';
  };

  const getNavIconClasses = (
    _tier: 'player' | 'manager' | 'admin',
    isActive: boolean,
    isDisabled: boolean
  ) => {
    if (isDisabled) return 'text-slate-400';
    return isActive ? 'text-emerald-700' : 'text-slate-500';
  };

  const handleSignOut = () => {
    clearGmailAccessToken();
    signOut(auth);
  };

  const userInitials = effectiveProfile
    ? `${effectiveProfile.firstName[0] || ''}${effectiveProfile.lastName[0] || ''}`.toUpperCase()
    : (user.email?.[0] || 'U').toUpperCase();

  const myBusinesses = getPlayerBusinesses(effectiveProfile);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col md:flex-row">
      {/* Mobile Compact Header (< md) */}
      <div className="md:hidden sticky top-0 z-30 h-12 bg-white border-b border-slate-200 px-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {effectiveProfile && (
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              title="Menu"
              className="relative p-2 rounded-lg text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <Menu className="w-5 h-5" />
              {((isAdmin && pendingPhotosCount > 0) ||
                (isManagerOrAdmin && newEmailPaymentCount > 0) ||
                showUnvotedNotice) && (
                <span className="absolute top-1.5 right-1.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white animate-pulse" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleSelectTab(isManagerOrAdmin ? 'lineup' : 'matchday')}
            aria-label="Persepolis Vancouver Football Club Society (PVFCS)"
            className="flex items-center gap-2 min-w-0"
          >
            {effectiveProfile ? (
              <>
                <ClubBrandMark showWordmark={false} size="sm" />
                <span className="font-display text-base font-bold tracking-tight text-slate-900 truncate">
                  {activePageLabel}
                </span>
              </>
            ) : (
              <ClubBrandMark showWordmark={true} size="sm" />
            )}
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <PWAInstallButton />
          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign Out"
            title="Sign Out"
            className="p-2 rounded-lg text-slate-500 hover:text-rose-700 hover:bg-slate-100 transition-colors shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Mobile Slide-Over Left Drawer */}
      {mobileMenuOpen && effectiveProfile && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-64 max-w-[85vw] bg-white border-r border-slate-200 h-full flex flex-col z-10">
            <div className="h-14 px-3.5 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center min-w-0">
                <ClubBrandMark showWordmark={true} size="md" />
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Merged Top Profile Card */}
            <div className="px-2.5 py-2.5 border-b border-slate-100 shrink-0">
              <button
                type="button"
                onClick={() => handleSelectTab('profile')}
                title="Open Profile"
                className={`group w-full flex items-center gap-2.5 p-2 rounded-xl text-left transition-all border ${
                  activeTab === 'profile'
                    ? 'bg-emerald-50/90 border-emerald-200/90 shadow-2xs'
                    : 'bg-slate-50/70 border-slate-200/70 hover:bg-slate-100/80 hover:border-slate-300/70'
                }`}
              >
                {sidebarAvatarUrl ? (
                  <img
                    src={sidebarAvatarUrl}
                    alt={effectiveProfile.firstName}
                    className={`w-9 h-9 rounded-full object-cover shrink-0 ${
                      activeTab === 'profile'
                        ? 'ring-2 ring-emerald-500/40'
                        : 'ring-1 ring-slate-200'
                    }`}
                  />
                ) : (
                  <span
                    className={`w-9 h-9 rounded-full bg-white text-slate-700 text-xs font-bold flex items-center justify-center shrink-0 ${
                      activeTab === 'profile'
                        ? 'ring-2 ring-emerald-500/40 text-emerald-800'
                        : 'ring-1 ring-slate-200'
                    }`}
                  >
                    {userInitials}
                  </span>
                )}
                <span className="min-w-0 flex-1 flex flex-col">
                  <span className="text-[13px] font-semibold text-slate-900 truncate leading-tight">
                    {effectiveProfile.firstName} {effectiveProfile.lastName}
                  </span>
                  {myBusinesses.length > 0 ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 leading-tight mt-0.5 truncate">
                      <Briefcase className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {myBusinesses.length === 1
                          ? myBusinesses[0].businessName
                          : `${myBusinesses.length} businesses`}
                      </span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 leading-tight mt-0.5 truncate">
                      <AlertTriangle className="w-3 h-3 shrink-0 text-amber-600" />
                      <span className="truncate">Add business</span>
                    </span>
                  )}
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    activeTab === 'profile'
                      ? 'text-emerald-600'
                      : 'text-slate-400 group-hover:text-slate-600 group-hover:translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <nav className="flex-1 px-2.5 py-2 space-y-0.5 overflow-y-auto">
              {visibleNavItems.map((item, idx) => {
                const prevSection = idx > 0 ? visibleNavItems[idx - 1].section : item.section;
                const showDivider = idx > 0 && prevSection !== item.section;
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                const isDisabled = Boolean(item.disabled);
                const showAdminPhotoBadge = item.id === 'admin' && pendingPhotosCount > 0;
                const showNewPaymentBadge = item.id === 'payments' && newEmailPaymentCount > 0;
                const showVoteHighlight = item.id === 'matchday' && showUnvotedNotice;
                const badgeCount = showAdminPhotoBadge
                  ? pendingPhotosCount
                  : showNewPaymentBadge
                    ? newEmailPaymentCount
                    : 0;
                return (
                  <React.Fragment key={item.id}>
                    {showDivider && <div className="my-1.5 mx-1 border-t border-slate-100" />}
                    <button
                      type="button"
                      disabled={isDisabled}
                      aria-disabled={isDisabled || undefined}
                      onClick={() => {
                        if (!isDisabled) handleSelectTab(item.id);
                      }}
                      className={`group w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[13px] transition-all ${
                        showVoteHighlight
                          ? 'bg-amber-50 text-amber-900 font-semibold border border-amber-300 shadow-2xs hover:bg-emerald-600 hover:text-white hover:border-emerald-600'
                          : getNavButtonClasses(item.tier, isActive, isDisabled)
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span className="relative">
                          <Icon
                            className={`w-4 h-4 shrink-0 transition-colors ${
                              showVoteHighlight
                                ? 'text-amber-600 group-hover:text-white'
                                : getNavIconClasses(item.tier, isActive, isDisabled)
                            }`}
                          />
                          {(badgeCount > 0 || showVoteHighlight) && (
                            <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-amber-500 animate-pulse ring-1 ring-white group-hover:bg-white" />
                          )}
                        </span>
                        {showVoteHighlight ? (
                          <span className="truncate">
                            <span className="group-hover:hidden">{item.label}</span>
                            <span className="hidden group-hover:inline">Vote Now →</span>
                          </span>
                        ) : (
                          <span className="truncate">{item.label}</span>
                        )}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
                        {item.comingSoon && (
                          <span className="text-[9px] font-mono-tabular font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80 shrink-0">
                            Coming Soon
                          </span>
                        )}
                        {showVoteHighlight && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-full bg-amber-500 text-white group-hover:bg-white/20 group-hover:text-white animate-pulse leading-none">
                            Vote
                          </span>
                        )}
                        {badgeCount > 0 && (
                          <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-amber-500 text-white font-mono-tabular animate-pulse leading-none">
                            {badgeCount}
                          </span>
                        )}
                        {item.tier === 'manager' && (
                          <span
                            className={`text-[9px] font-mono-tabular font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0 ${
                              isActive
                                ? 'bg-emerald-100/80 text-emerald-800'
                                : 'bg-slate-100/80 text-slate-400'
                            }`}
                          >
                            MGR
                          </span>
                        )}
                        {item.tier === 'admin' && (
                          <span
                            className={`text-[9px] font-mono-tabular font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0 ${
                              isActive
                                ? 'bg-emerald-100/80 text-emerald-800'
                                : 'bg-slate-100/80 text-slate-400'
                            }`}
                          >
                            ADM
                          </span>
                        )}
                      </span>
                    </button>
                  </React.Fragment>
                );
              })}
            </nav>

            <div className="p-2.5 border-t border-slate-100 shrink-0">
              <button
                type="button"
                onClick={handleSignOut}
                aria-label="Sign Out"
                title="Sign Out"
                className="w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Desktop Left Sidebar (md+) */}
      <aside
        className={`hidden md:flex flex-col sticky top-0 h-screen bg-white border-r border-slate-200 shrink-0 transition-[width] duration-150 z-30 ${
          sidebarCollapsed ? 'w-16' : 'w-64'
        }`}
      >
        {/* Brand + Collapse Toggle */}
        <div
          className={`h-14 border-b border-slate-100 flex items-center shrink-0 ${
            sidebarCollapsed ? 'justify-center px-2' : 'justify-between px-3.5'
          }`}
        >
          <button
            type="button"
            onClick={() => handleSelectTab(isManagerOrAdmin ? 'lineup' : 'matchday')}
            title="Persepolis Vancouver Football Club Society (PVFCS)"
            aria-label="Persepolis Vancouver Football Club Society (PVFCS)"
            className="flex items-center min-w-0 text-left"
          >
            <ClubBrandMark showWordmark={!sidebarCollapsed} size="md" />
          </button>

          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Merged Top Profile Card */}
        {effectiveProfile && (
          <div className={`border-b border-slate-100 shrink-0 ${sidebarCollapsed ? 'p-2 flex justify-center' : 'px-2.5 py-2.5'}`}>
            <button
              type="button"
              onClick={() => handleSelectTab('profile')}
              aria-label="Open Profile"
              title={`${effectiveProfile.firstName} ${effectiveProfile.lastName} — ${
                myBusinesses.length > 0
                  ? myBusinesses.length === 1
                    ? myBusinesses[0].businessName
                    : `${myBusinesses.length} businesses`
                  : 'Add business'
              }`}
              className={`group flex items-center text-left transition-all border ${
                sidebarCollapsed
                  ? 'justify-center p-1 rounded-xl'
                  : 'w-full gap-2.5 p-2 rounded-xl'
              } ${
                activeTab === 'profile'
                  ? 'bg-emerald-50/90 border-emerald-200/90 shadow-2xs'
                  : 'bg-slate-50/70 border-slate-200/70 hover:bg-slate-100/80 hover:border-slate-300/70'
              }`}
            >
              {sidebarAvatarUrl ? (
                <img
                  src={sidebarAvatarUrl}
                  alt={effectiveProfile.firstName}
                  className={`w-9 h-9 rounded-full object-cover shrink-0 ${
                    activeTab === 'profile'
                      ? 'ring-2 ring-emerald-500/40'
                      : 'ring-1 ring-slate-200'
                  }`}
                />
              ) : (
                <span
                  className={`w-9 h-9 rounded-full bg-white text-slate-700 text-xs font-bold flex items-center justify-center shrink-0 ${
                    activeTab === 'profile'
                      ? 'ring-2 ring-emerald-500/40 text-emerald-800'
                      : 'ring-1 ring-slate-200'
                  }`}
                >
                  {userInitials}
                </span>
              )}
              {!sidebarCollapsed && (
                <>
                  <span className="min-w-0 flex-1 flex flex-col">
                    <span className="text-[13px] font-semibold text-slate-900 truncate leading-tight">
                      {effectiveProfile.firstName} {effectiveProfile.lastName}
                    </span>
                    {myBusinesses.length > 0 ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 leading-tight mt-0.5 truncate">
                        <Briefcase className="w-3 h-3 shrink-0" />
                        <span className="truncate">
                          {myBusinesses.length === 1
                            ? myBusinesses[0].businessName
                            : `${myBusinesses.length} businesses`}
                        </span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 leading-tight mt-0.5 truncate">
                        <AlertTriangle className="w-3 h-3 shrink-0 text-amber-600" />
                        <span className="truncate">Add business</span>
                      </span>
                    )}
                  </span>
                  <ChevronRight
                    className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                      activeTab === 'profile'
                        ? 'text-emerald-600'
                        : 'text-slate-400 group-hover:text-slate-600 group-hover:translate-x-0.5'
                    }`}
                  />
                </>
              )}
            </button>
          </div>
        )}

        {/* Navigation Links */}
        {effectiveProfile ? (
          <nav className="flex-1 px-2 py-2 space-y-0.5 overflow-y-auto">
            {visibleNavItems.map((item, idx) => {
              const prevSection = idx > 0 ? visibleNavItems[idx - 1].section : item.section;
              const showDivider = idx > 0 && prevSection !== item.section;
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              const isDisabled = Boolean(item.disabled);
              const showAdminPhotoBadge = item.id === 'admin' && pendingPhotosCount > 0;
              const showNewPaymentBadge = item.id === 'payments' && newEmailPaymentCount > 0;
              const showVoteHighlight = item.id === 'matchday' && showUnvotedNotice;
              const badgeCount = showAdminPhotoBadge
                ? pendingPhotosCount
                : showNewPaymentBadge
                  ? newEmailPaymentCount
                  : 0;
              const badgeTitle = showVoteHighlight
                ? 'Matchday — You have not voted yet. Click to vote!'
                : showAdminPhotoBadge
                  ? `Admin — ${pendingPhotosCount} photo${pendingPhotosCount > 1 ? 's' : ''} waiting for review`
                  : showNewPaymentBadge
                    ? `Payments — ${newEmailPaymentCount} new payment email${newEmailPaymentCount > 1 ? 's' : ''} received`
                    : undefined;
              return (
                <React.Fragment key={item.id}>
                  {showDivider && <div className="my-1.5 mx-1 border-t border-slate-100" />}
                  <button
                    type="button"
                    disabled={isDisabled}
                    aria-disabled={isDisabled || undefined}
                    onClick={() => {
                      if (!isDisabled) handleSelectTab(item.id);
                    }}
                    title={
                      item.comingSoon
                        ? `${item.label} (Coming Soon)`
                        : isDisabled
                          ? `${item.label} (Inactive)`
                          : badgeTitle
                            ? badgeTitle
                            : item.tier === 'manager'
                              ? `${item.label} (Manager)`
                              : item.tier === 'admin'
                                ? `${item.label} (Admin)`
                                : item.label
                    }
                    aria-label={
                      showVoteHighlight
                        ? 'Matchday — Vote now'
                        : item.comingSoon
                          ? `${item.label} (Coming Soon)`
                          : item.label
                    }
                    className={`group w-full flex items-center rounded-lg text-[13px] transition-all relative ${
                      sidebarCollapsed ? 'justify-center p-2' : 'justify-between gap-2 px-2.5 py-1.5'
                    } ${
                      showVoteHighlight
                        ? 'bg-amber-50 text-amber-900 font-semibold border border-amber-300 shadow-2xs hover:bg-emerald-600 hover:text-white hover:border-emerald-600'
                        : getNavButtonClasses(item.tier, isActive, isDisabled)
                    }`}
                  >
                    <span className={`flex items-center min-w-0 ${sidebarCollapsed ? '' : 'gap-2.5'}`}>
                      <span className="relative inline-flex items-center justify-center">
                        <Icon
                          className={`w-[17px] h-[17px] shrink-0 transition-colors ${
                            showVoteHighlight
                              ? 'text-amber-600 group-hover:text-white'
                              : getNavIconClasses(item.tier, isActive, isDisabled)
                          }`}
                        />
                        {(badgeCount > 0 || showVoteHighlight) && (
                          <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-white animate-pulse group-hover:bg-white group-hover:ring-emerald-600" />
                        )}
                      </span>
                      {!sidebarCollapsed &&
                        (showVoteHighlight ? (
                          <span className="truncate">
                            <span className="group-hover:hidden">{item.label}</span>
                            <span className="hidden group-hover:inline">Vote Now →</span>
                          </span>
                        ) : (
                          <span className="truncate">{item.label}</span>
                        ))}
                    </span>
                    {!sidebarCollapsed && (
                      <span className="flex items-center gap-1.5 shrink-0">
                        {item.comingSoon && (
                          <span className="text-[9px] font-mono-tabular font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/80 shrink-0">
                            Coming Soon
                          </span>
                        )}
                        {showVoteHighlight && (
                          <span
                            title={badgeTitle}
                            className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide rounded-full bg-amber-500 text-white group-hover:bg-white/20 group-hover:text-white animate-pulse leading-none"
                          >
                            Vote
                          </span>
                        )}
                        {badgeCount > 0 && (
                          <span
                            title={badgeTitle}
                            className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-amber-500 text-white font-mono-tabular animate-pulse leading-none"
                          >
                            {badgeCount}
                          </span>
                        )}
                        {item.tier === 'manager' && (
                          <span
                            className={`text-[9px] font-mono-tabular font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0 ${
                              isActive
                                ? 'bg-emerald-100/80 text-emerald-800'
                                : 'bg-slate-100/80 text-slate-400'
                            }`}
                          >
                            MGR
                          </span>
                        )}
                        {item.tier === 'admin' && (
                          <span
                            className={`text-[9px] font-mono-tabular font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded shrink-0 ${
                              isActive
                                ? 'bg-emerald-100/80 text-emerald-800'
                                : 'bg-slate-100/80 text-slate-400'
                            }`}
                          >
                            ADM
                          </span>
                        )}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        ) : (
          <div className="flex-1" />
        )}

        {/* Sidebar Footer: Install App + Expand toggle (when collapsed) + Sign Out */}
        <div className="p-2 border-t border-slate-100 space-y-1 shrink-0">
          <div className={sidebarCollapsed ? 'flex justify-center' : ''}>
            <PWAInstallButton compact={sidebarCollapsed} fullWidth={!sidebarCollapsed} />
          </div>
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="w-full flex items-center justify-center p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={handleSignOut}
            aria-label="Sign Out"
            title="Sign Out"
            className={`w-full flex items-center justify-center rounded-lg text-xs font-medium text-slate-500 hover:text-rose-700 hover:bg-rose-50 transition-colors ${
              sidebarCollapsed ? 'p-2' : 'gap-2 px-2.5 py-1.5'
            }`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!sidebarCollapsed && <span>Sign Out</span>}
          </button>
        </div>
      </aside>

      {/* Main Workspace Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {effectiveProfile && <ClubRibbon config={ribbonConfig} playersById={playersById} />}

        <main className="flex-1 min-w-0 max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
        <Suspense fallback={<p className="p-4 text-sm text-slate-600">Loading…</p>}>
        {!effectiveProfile ? (
          <ProfileView
            user={user}
            profile={null}
            privateInfo={myPrivateInfo}
            photoSubmission={myPhotoSubmission}
            isOnboarding={true}
          />
        ) : (
          <>
            {/* Compact Single-Line Actionable Notifications */}
            {(unreadNotifications.length > 0 || showUnvotedNotice || showPhotoNotice) && (
              <div className="space-y-2">
                {unreadNotifications.map((notif) => (
                  <div
                    key={notif.id}
                    className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      <span className="font-medium truncate">
                        {isRedundantMatchTitle(notif.matchTitle)
                          ? 'Spot opened — Matchday'
                          : `Spot opened — ${notif.matchTitle}`}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {activeTab !== 'matchday' && (
                        <button
                          type="button"
                          onClick={() => {
                            dismissNotification(notif.id);
                            handleSelectTab('matchday');
                          }}
                          className="px-2.5 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white font-semibold whitespace-nowrap"
                        >
                          Matchday
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => dismissNotification(notif.id)}
                        aria-label="Dismiss notification"
                        title="Dismiss"
                        className="p-1 rounded-md text-emerald-800 hover:bg-emerald-100"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}

                {showUnvotedNotice && activeMatch && activeTab !== 'matchday' && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-emerald-900 text-white flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <BellRing className="w-4 h-4 text-emerald-300 shrink-0" />
                      <span className="font-medium truncate">
                        Poll open: {formatMatchDisplayTitle(activeMatch)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectTab('matchday')}
                      className="px-2.5 py-1 rounded-md bg-white text-emerald-950 hover:bg-emerald-50 font-semibold whitespace-nowrap shrink-0"
                    >
                      Vote
                    </button>
                  </div>
                )}

                {showPhotoNotice && activeTab !== 'profile' && (
                  <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center justify-between gap-3 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span className="truncate">
                        {effectiveProfile.photoStatus === 'pending'
                          ? 'Photo pending approval'
                          : effectiveProfile.photoStatus === 'rejected'
                            ? 'Photo declined — upload a new one'
                            : 'Profile photo missing'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleSelectTab('profile')}
                      className="font-semibold text-amber-950 hover:underline whitespace-nowrap shrink-0"
                    >
                      Profile
                    </button>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'matchday' && (
              <MatchdayView
                user={user}
                profile={effectiveProfile}
                settings={settings}
                activeMatch={activeMatch}
                votes={activeMatchVotes}
                payments={payments}
                playersById={playersById}
              />
            )}

            {activeTab === 'matches' && (
              <MatchesView
                currentUserId={user.uid}
                user={user}
                matches={matches}
                completedMatches={completedMatches}
                activeMatch={activeMatch}
                activeMatchVotes={activeMatchVotes}
                players={players}
                playersById={playersById}
                maxPlayers={settings.maxPlayers ?? DEFAULT_MAX_PLAYERS}
                canManageStats={isManagerOrAdmin}
                onNavigateMatchday={() => setActiveTab('matchday')}
                onNavigateManager={isManagerOrAdmin ? () => setActiveTab('lineup') : undefined}
              />
            )}

            {activeTab === 'stats' && (
              <StatsView
                currentUserId={user.uid}
                players={players}
                completedMatches={completedMatches}
              />
            )}

            {activeTab === 'ratings' && (
              <PlayerRatingDeck
                user={user}
                profile={effectiveProfile}
                players={players}
                ratings={ratings}
                completedMatches={completedMatches}
                skillArrowThresholds={settings.skillArrowThresholds}
                canEdit={isTechnicalCommittee}
                technicalCommitteeCount={technicalCommitteeCount}
              />
            )}

            {activeTab === 'directory' && (
              <BusinessDirectoryView
                players={players}
                currentUserId={user.uid}
                onManageMyBusiness={() => handleSelectTab('profile')}
              />
            )}

            {activeTab === 'conduct' && (
              <ClubRulesView
                user={user}
                isAdmin={isAdmin}
              />
            )}

            {activeTab === 'payments' && isManagerOrAdmin && (
              <PaymentsHub
                user={user}
                isManagerOrAdmin={isManagerOrAdmin}
                players={players}
                privateInfos={allPrivateInfos}
                payments={payments}
                paymentAliases={paymentAliases}
                activeMatch={activeMatch}
                votes={activeMatchVotes}
                maxPlayers={settings.maxPlayers ?? DEFAULT_MAX_PLAYERS}
                clubMonthlyFee={settings.monthlyFee ?? DEFAULT_MONTHLY_FEE}
                initialEmailReceipts={cachedEmailReceipts}
                onEmailReceiptsSynced={setCachedEmailReceipts}
              />
            )}

            {(activeTab === 'lineup' || activeTab === 'setting') &&
              isManagerOrAdmin && (
                <ManagerHub
                  user={user}
                  profile={effectiveProfile}
                  settings={settings}
                  activeMatch={activeMatch}
                  completedMatches={completedMatches}
                  votes={activeMatchVotes}
                  payments={payments}
                  players={players}
                  ratings={ratings}
                  subTab={activeTab === 'setting' ? 'schedule' : 'formation'}
                  onSubTabChange={(next) => {
                    if (next === 'scouting') setActiveTab('ratings');
                    else if (next === 'schedule') setActiveTab('setting');
                    else setActiveTab('lineup');
                  }}
                />
              )}

            {activeTab === 'admin' && isAdmin && (
              <AdminHub
                user={user}
                profile={effectiveProfile}
                players={players}
                privateInfos={allPrivateInfos}
                photoSubmissions={allPhotoSubmissions}
                ratings={ratings}
                matches={matches}
                initialSubTab={pendingPhotosCount > 0 ? 'photos' : 'directory'}
              />
            )}

            {activeTab === 'ribbon' && isAdmin && (
              <RibbonManager
                user={user}
                ribbonConfig={ribbonConfig}
                players={players}
                onAppliedConfig={setRibbonConfig}
                onDirtyChange={setRibbonHasUnsavedChanges}
                registerApplyHandler={(handler) => {
                  ribbonApplyHandlerRef.current = handler;
                }}
              />
            )}

            {activeTab === 'profile' && (
              <ProfileView
                user={user}
                profile={effectiveProfile}
                privateInfo={myPrivateInfo}
                photoSubmission={myPhotoSubmission}
                isOnboarding={false}
              />
            )}
          </>
        )}
        </Suspense>
        </main>
      </div>

      {/* Unapplied Ads & Announcements Changes Modal */}
      {pendingTabTarget !== null && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-ribbon-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]"
          onClick={() => {
            if (!applyingBeforeLeave) setPendingTabTarget(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                </div>
                <h2
                  id="unsaved-ribbon-dialog-title"
                  className="text-sm font-bold text-slate-900"
                >
                  Unapplied Changes
                </h2>
              </div>
              <button
                type="button"
                disabled={applyingBeforeLeave}
                onClick={() => setPendingTabTarget(null)}
                aria-label="Close"
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4">
              <p className="text-sm text-slate-600 leading-relaxed">
                Your changes in Ads &amp; Announcements have not been applied yet. Would you like
                to apply them before leaving?
              </p>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={applyingBeforeLeave}
                onClick={() => setPendingTabTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-50"
              >
                Stay
              </button>
              <button
                type="button"
                disabled={applyingBeforeLeave}
                onClick={handleDiscardAndLeave}
                className="px-3.5 py-2 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 disabled:opacity-50"
              >
                Discard
              </button>
              <button
                type="button"
                disabled={applyingBeforeLeave}
                onClick={handleConfirmApplyAndLeave}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                {applyingBeforeLeave ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Applying...
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Apply &amp; Leave
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
      <OfflineIndicator />
    </div>
  );
}

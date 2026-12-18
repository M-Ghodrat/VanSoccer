import { DEFAULT_MONTHLY_FEE, getMonthKey } from './clubUtils';

export const MAX_ROLLOVER_MONTHS = 24;

export type RollingStartPreference = 'current' | 'next';

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export function stepMonthKey(monthKey: string, delta: number): string {
  const [yrStr, moStr] = monthKey.split('-');
  const yr = Number(yrStr);
  const mo = Number(moStr);
  if (!yr || !mo || mo < 1 || mo > 12) {
    return getMonthKey();
  }
  const d = new Date(yr, mo - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function buildConsecutiveMonths(startMonthKey: string, count: number): string[] {
  const safeCount = Math.max(1, Math.min(MAX_ROLLOVER_MONTHS, Math.round(count) || 1));
  const result: string[] = [];
  for (let i = 0; i < safeCount; i++) {
    result.push(stepMonthKey(startMonthKey, i));
  }
  return result;
}

export function formatMonthKeyShort(monthKey: string): string {
  const [yrStr, moStr] = monthKey.split('-');
  const yr = Number(yrStr);
  const mo = Number(moStr);
  if (!yr || !mo || mo < 1 || mo > 12) return monthKey;
  return `${SHORT_MONTH_NAMES[mo - 1]} ${yr}`;
}

export function formatMonthKeyCompact(monthKey: string): string {
  const [yrStr, moStr] = monthKey.split('-');
  const yr = Number(yrStr);
  const mo = Number(moStr);
  if (!yr || !mo || mo < 1 || mo > 12) return monthKey;
  return `${SHORT_MONTH_NAMES[mo - 1]} '${String(yr).slice(-2)}`;
}

export function formatMonthRangeSummary(monthKeys: string[]): string {
  if (monthKeys.length === 0) return '—';
  if (monthKeys.length === 1) return formatMonthKeyShort(monthKeys[0]);

  let isContiguous = true;
  for (let i = 1; i < monthKeys.length; i++) {
    if (monthKeys[i] !== stepMonthKey(monthKeys[i - 1], 1)) {
      isContiguous = false;
      break;
    }
  }

  if (isContiguous) {
    return `${formatMonthKeyShort(monthKeys[0])} – ${formatMonthKeyShort(
      monthKeys[monthKeys.length - 1]
    )}`;
  }

  return monthKeys.map((mk) => formatMonthKeyCompact(mk)).join(', ');
}

export interface CoveredMonthsCalculation {
  count: number;
  remainder: number;
  isExactMultiple: boolean;
  underFee: boolean;
}

export function calculateCoveredMonths(
  amount: number | null,
  monthlyFee: number = DEFAULT_MONTHLY_FEE
): CoveredMonthsCalculation {
  const safeFee =
    Number.isFinite(monthlyFee) && monthlyFee > 0 ? monthlyFee : DEFAULT_MONTHLY_FEE;

  if (amount === null || !Number.isFinite(amount) || amount <= 0) {
    return {
      count: 1,
      remainder: 0,
      isExactMultiple: false,
      underFee: false,
    };
  }

  if (amount + 0.001 < safeFee) {
    return {
      count: 1,
      remainder: Math.round((amount - safeFee) * 100) / 100,
      isExactMultiple: false,
      underFee: true,
    };
  }

  const rawCount = Math.floor((amount + 0.001) / safeFee);
  const count = Math.max(1, Math.min(MAX_ROLLOVER_MONTHS, rawCount));
  const remainder = Math.round((amount - count * safeFee) * 100) / 100;
  const isExactMultiple = Math.abs(remainder) < 0.01;

  return {
    count,
    remainder: isExactMultiple ? 0 : remainder,
    isExactMultiple,
    underFee: false,
  };
}

export function findFirstUnpaidMonth(
  uid: string,
  fromMonthKey: string,
  paidKeySet: Set<string>,
  maxLookahead = 48
): string {
  if (!uid) return fromMonthKey;
  for (let i = 0; i < maxLookahead; i++) {
    const candidate = stepMonthKey(fromMonthKey, i);
    if (!paidKeySet.has(`${uid}_${candidate}`)) {
      return candidate;
    }
  }
  return stepMonthKey(fromMonthKey, maxLookahead);
}

export function collectRollingUnpaidMonths(
  uid: string,
  startMonthKey: string,
  count: number,
  paidKeySet: Set<string>,
  skipAlreadyPaid = true
): string[] {
  const safeCount = Math.max(1, Math.min(MAX_ROLLOVER_MONTHS, Math.round(count) || 1));
  if (!uid || !skipAlreadyPaid) {
    return buildConsecutiveMonths(startMonthKey, safeCount);
  }

  const result: string[] = [];
  for (let i = 0; i < 72 && result.length < safeCount; i++) {
    const mk = stepMonthKey(startMonthKey, i);
    if (!paidKeySet.has(`${uid}_${mk}`)) {
      result.push(mk);
    }
  }
  return result.length > 0 ? result : buildConsecutiveMonths(startMonthKey, safeCount);
}

export interface RollingPaymentPlan {
  calculatedCount: number;
  remainder: number;
  isExactMultiple: boolean;
  underFee: boolean;
  isCurrentMonthPaid: boolean;
  firstUnpaidFromNext: string;
  defaultStartMonthKey: string;
  resolvedStartMonthKey: string;
  resolvedMonthCount: number;
  targetMonths: string[];
  skippedPaidCount: number;
}

export function computeRollingPaymentPlan(params: {
  uid: string;
  amount: number | null;
  monthlyFee: number;
  currentMonthKey: string;
  paidKeySet: Set<string>;
  startPreference?: RollingStartPreference;
  overrideStartMonthKey?: string;
  overrideMonthCount?: number;
}): RollingPaymentPlan {
  const {
    uid,
    amount,
    monthlyFee,
    currentMonthKey,
    paidKeySet,
    startPreference = 'current',
    overrideStartMonthKey,
    overrideMonthCount,
  } = params;

  const calc = calculateCoveredMonths(amount, monthlyFee);
  const nextMonthKey = stepMonthKey(currentMonthKey, 1);
  const isCurrentMonthPaid = Boolean(uid) && paidKeySet.has(`${uid}_${currentMonthKey}`);
  const firstUnpaidFromNext = findFirstUnpaidMonth(uid, nextMonthKey, paidKeySet);

  const defaultStartMonthKey = isCurrentMonthPaid
    ? firstUnpaidFromNext
    : startPreference === 'next'
      ? firstUnpaidFromNext
      : currentMonthKey;

  const resolvedStartMonthKey = overrideStartMonthKey || defaultStartMonthKey;
  const resolvedMonthCount =
    overrideMonthCount !== undefined
      ? Math.max(1, Math.min(MAX_ROLLOVER_MONTHS, Math.round(overrideMonthCount) || 1))
      : calc.count;

  // If the manager explicitly chose a start month that is already paid, honor consecutive months
  // from their manual pick; otherwise roll forward skipping any already-paid months.
  const startIsAlreadyPaid =
    Boolean(uid) &&
    Boolean(overrideStartMonthKey) &&
    paidKeySet.has(`${uid}_${resolvedStartMonthKey}`);

  const targetMonths = collectRollingUnpaidMonths(
    uid,
    resolvedStartMonthKey,
    resolvedMonthCount,
    paidKeySet,
    !startIsAlreadyPaid
  );

  // Count how many already-paid months were jumped over within the span
  let skippedPaidCount = 0;
  if (targetMonths.length > 1) {
    const first = targetMonths[0];
    const last = targetMonths[targetMonths.length - 1];
    const targetSet = new Set(targetMonths);
    for (let i = 0; i < 72; i++) {
      const mk = stepMonthKey(first, i);
      if (mk === last) break;
      if (!targetSet.has(mk)) skippedPaidCount += 1;
    }
  }

  return {
    calculatedCount: calc.count,
    remainder: calc.remainder,
    isExactMultiple: calc.isExactMultiple,
    underFee: calc.underFee,
    isCurrentMonthPaid,
    firstUnpaidFromNext,
    defaultStartMonthKey,
    resolvedStartMonthKey,
    resolvedMonthCount,
    targetMonths,
    skippedPaidCount,
  };
}

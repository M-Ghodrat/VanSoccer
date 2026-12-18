import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

export interface AnalyzePlayerInput {
  uid: string;
  name: string;
  age: number;
  goalieOption: 'none' | 'willing' | 'only_goalie';
  favoritePositions: string[];
  avgOverall?: number;
  avgSkill: number;
  avgAttack?: number;
  avgTechnique?: number;
  avgStamina: number;
  avgDefense?: number;
  avgSpeed?: number;
  avgPhysics?: number;
  assessedPositions: string[];
  pastTeammateCounts: Record<string, number>;
}

interface NormalizedPlayerInput {
  uid: string;
  name: string;
  age: number;
  goalieOption: 'none' | 'willing' | 'only_goalie';
  favoritePositions: string[];
  assessedPositions: string[];
  orderedPositions: string[]; // [pos1, pos2?, pos3?] prioritized: assessed -> favorite
  avgOverall: number;
  avgSkill: number;
  avgAttack: number;
  avgTechnique: number;
  avgStamina: number;
  avgDefense: number;
  avgSpeed: number;
  avgPhysics: number;
  pastTeammateCounts: Record<string, number>;
}

export interface AnalyzeRequestBody {
  matchTitle: string;
  teamCount: 2 | 3 | 4;
  teamColors: string[];
  players: NormalizedPlayerInput[];
}

export class ApiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type OutfieldLine = 'DEF' | 'MID' | 'ATT';
type TacticalLine = 'GK' | OutfieldLine;
const OUTFIELD_LINES: readonly OutfieldLine[] = ['DEF', 'MID', 'ATT'] as const;

const POSITION_DEFAULT_COORDS: Record<string, { x: number; y: number }> = {
  GK: { x: 50, y: 88 },
  LB: { x: 18, y: 70 },
  CB: { x: 50, y: 72 },
  RB: { x: 82, y: 70 },
  CDM: { x: 50, y: 56 },
  LM: { x: 16, y: 46 },
  CM: { x: 50, y: 45 },
  RM: { x: 84, y: 46 },
  CAM: { x: 50, y: 33 },
  LW: { x: 20, y: 22 },
  RW: { x: 80, y: 22 },
  ST: { x: 50, y: 15 },
};

const POSITION_LINE_MAP: Record<string, TacticalLine> = {
  GK: 'GK',
  LB: 'DEF',
  CB: 'DEF',
  RB: 'DEF',
  CDM: 'MID',
  LM: 'MID',
  CM: 'MID',
  RM: 'MID',
  CAM: 'MID',
  LW: 'ATT',
  RW: 'ATT',
  ST: 'ATT',
};

const POSITION_SIDE_RANK: Record<string, number> = {
  LB: -1,
  LM: -1,
  LW: -1,
  GK: 0,
  CB: 0,
  CDM: 0,
  CM: 0,
  CAM: 0,
  ST: 0,
  RB: 1,
  RM: 1,
  RW: 1,
};

const DEFAULT_POS_FOR_LINE: Record<TacticalLine, string> = {
  GK: 'GK',
  DEF: 'CB',
  MID: 'CM',
  ATT: 'ST',
};

const VALID_GOALIE_OPTIONS = new Set(['none', 'willing', 'only_goalie']);

function getLineForPosition(pos: string): TacticalLine {
  return POSITION_LINE_MAP[pos] ?? 'MID';
}

function clampRating(value: unknown, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function buildOrderedPositions(assessed: string[], favorite: string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const pos of [...assessed, ...favorite]) {
    if (Object.hasOwn(POSITION_DEFAULT_COORDS, pos) && !seen.has(pos)) {
      seen.add(pos);
      ordered.push(pos);
      if (ordered.length >= 3) break;
    }
  }
  return ordered.length > 0 ? ordered : ['CM'];
}

function getLineStrength(p: NormalizedPlayerInput, line: TacticalLine): number {
  switch (line) {
    case 'DEF':
      return (
        p.avgDefense * 0.4 +
        p.avgPhysics * 0.2 +
        p.avgSpeed * 0.16 +
        p.avgStamina * 0.12 +
        p.avgTechnique * 0.07 +
        p.avgAttack * 0.05
      );
    case 'MID':
      return (
        p.avgTechnique * 0.26 +
        p.avgStamina * 0.22 +
        p.avgDefense * 0.14 +
        p.avgAttack * 0.14 +
        p.avgSpeed * 0.12 +
        p.avgPhysics * 0.12
      );
    case 'ATT':
      return (
        p.avgAttack * 0.4 +
        p.avgSpeed * 0.22 +
        p.avgTechnique * 0.2 +
        p.avgPhysics * 0.08 +
        p.avgStamina * 0.06 +
        p.avgDefense * 0.04
      );
    case 'GK':
    default:
      return p.avgOverall;
  }
}

function getPlayerPositionTierForLine(p: NormalizedPlayerInput, line: TacticalLine): 1 | 2 | 3 | 4 {
  if (line === 'GK') {
    if (p.goalieOption === 'only_goalie') return 1;
    if (p.goalieOption === 'willing') return 2;
    if (p.orderedPositions[0] === 'GK') return 2;
    return 4;
  }
  if (p.orderedPositions[0] && getLineForPosition(p.orderedPositions[0]) === line) return 1;
  if (p.orderedPositions[1] && getLineForPosition(p.orderedPositions[1]) === line) return 2;
  if (p.orderedPositions[2] && getLineForPosition(p.orderedPositions[2]) === line) return 3;
  return 4;
}

function pickBestPositionCodeInLine(p: NormalizedPlayerInput, line: TacticalLine): string {
  for (const pos of p.orderedPositions) {
    if (getLineForPosition(pos) === line) return pos;
  }
  return DEFAULT_POS_FOR_LINE[line];
}

function sanitizeIncomingRequest(rawBody: unknown): AnalyzeRequestBody {
  if (!rawBody || typeof rawBody !== 'object') {
    throw new ApiHttpError(400, 'Invalid request payload.');
  }

  const body = rawBody as Partial<{
    matchTitle: string;
    teamCount: number;
    teamColors: string[];
    players: AnalyzePlayerInput[];
  }>;
  if (!Array.isArray(body.players) || body.players.length < 2) {
    throw new ApiHttpError(400, 'At least 2 attending players are required for formation analysis.');
  }

  if (body.players.length > 60) {
    throw new ApiHttpError(400, 'Too many players in a single formation request (max 60).');
  }

  const requestedCount = Number(body.teamCount);
  const teamCount: 2 | 3 | 4 =
    requestedCount === 2 || requestedCount === 3 || requestedCount === 4
      ? requestedCount
      : body.players.length >= 28
        ? 4
        : 2;

  if (body.players.length < teamCount) {
    throw new ApiHttpError(
      400,
      `At least ${teamCount} attending players are required to form ${teamCount} teams.`
    );
  }

  const defaultColors = ['Red', 'Blue', 'Black', 'Yellow'];
  const teamColors = Array.from({ length: teamCount }, (_, i) => {
    const raw = Array.isArray(body.teamColors) ? body.teamColors[i] : undefined;
    return typeof raw === 'string' && raw.trim()
      ? raw.trim().slice(0, 30)
      : defaultColors[i];
  });

  const matchTitle =
    typeof body.matchTitle === 'string' && body.matchTitle.trim()
      ? body.matchTitle.trim().slice(0, 120)
      : 'Weekly Drop-In Match';

  const players: NormalizedPlayerInput[] = body.players.map((raw, idx) => {
    const p = (raw || {}) as Partial<AnalyzePlayerInput>;
    const uid =
      typeof p.uid === 'string' && p.uid.trim()
        ? p.uid.trim().slice(0, 128)
        : `player_${idx}`;
    const name =
      typeof p.name === 'string' && p.name.trim()
        ? p.name.trim().slice(0, 100)
        : `Player ${idx + 1}`;
    const age = Number.isFinite(Number(p.age))
      ? Math.max(12, Math.min(99, Math.round(Number(p.age))))
      : 28;
    const goalieOption: 'none' | 'willing' | 'only_goalie' =
      typeof p.goalieOption === 'string' && VALID_GOALIE_OPTIONS.has(p.goalieOption)
        ? (p.goalieOption as 'none' | 'willing' | 'only_goalie')
        : 'none';
    const favoritePositions = Array.isArray(p.favoritePositions)
      ? p.favoritePositions
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .slice(0, 3)
          .map((v) => v.trim().toUpperCase().slice(0, 16))
      : ['CM'];
    const assessedPositions = Array.isArray(p.assessedPositions)
      ? p.assessedPositions
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .slice(0, 3)
          .map((v) => v.trim().toUpperCase().slice(0, 16))
      : [];

    const baseSkill = clampRating(p.avgOverall ?? p.avgSkill, 60);
    const avgAttack = clampRating(p.avgAttack, baseSkill);
    const avgTechnique = clampRating(p.avgTechnique, baseSkill);
    const avgStamina = clampRating(p.avgStamina, baseSkill);
    const avgDefense = clampRating(p.avgDefense, baseSkill);
    const avgSpeed = clampRating(p.avgSpeed, baseSkill);
    const avgPhysics = clampRating(p.avgPhysics, baseSkill);
    const avgOverall = Number.isFinite(Number(p.avgOverall))
      ? clampRating(p.avgOverall, baseSkill)
      : Math.round(
          (avgAttack + avgTechnique + avgStamina + avgDefense + avgSpeed + avgPhysics) / 6
        );

    const pastTeammateCounts: Record<string, number> = {};
    if (p.pastTeammateCounts && typeof p.pastTeammateCounts === 'object') {
      const entries = Object.entries(p.pastTeammateCounts).slice(0, 60);
      for (const [k, v] of entries) {
        const num = Number(v);
        if (typeof k === 'string' && k.length <= 128 && Number.isFinite(num) && num > 0) {
          pastTeammateCounts[k] = Math.min(999, Math.round(num));
        }
      }
    }

    const cleanFavorites = favoritePositions.length > 0 ? favoritePositions : ['CM'];
    const orderedPositions = buildOrderedPositions(assessedPositions, cleanFavorites);

    return {
      uid,
      name,
      age,
      goalieOption,
      favoritePositions: cleanFavorites,
      assessedPositions,
      orderedPositions,
      avgOverall,
      avgSkill: avgOverall,
      avgAttack,
      avgTechnique,
      avgStamina,
      avgDefense,
      avgSpeed,
      avgPhysics,
      pastTeammateCounts,
    };
  });

  return {
    matchTitle,
    teamCount,
    teamColors,
    players,
  };
}

interface SanitizedSlot {
  uid: string;
  name: string;
  age: number;
  avgOverall: number;
  avgSkill: number;
  avgAttack: number;
  avgTechnique: number;
  avgStamina: number;
  avgDefense: number;
  avgSpeed: number;
  avgPhysics: number;
  goalieOption: 'none' | 'willing' | 'only_goalie';
  assignedPosition: string;
  pitchX: number;
  pitchY: number;
  rationale: string;
}

interface SanitizedTeam {
  teamIndex: number;
  teamName: string;
  color: string;
  formationShape: string;
  players: SanitizedSlot[];
}

function buildFormationShape(players: SanitizedSlot[]): string {
  let gk = 0;
  let def = 0;
  let mid = 0;
  let att = 0;
  for (const p of players) {
    const line = getLineForPosition(p.assignedPosition);
    if (line === 'GK') gk += 1;
    else if (line === 'DEF') def += 1;
    else if (line === 'MID') mid += 1;
    else att += 1;
  }
  return gk > 0 ? `${gk}-${def}-${mid}-${att}` : `${def}-${mid}-${att}`;
}

function layoutTeamCoordinates(players: SanitizedSlot[]): void {
  const byLine: Record<TacticalLine, SanitizedSlot[]> = {
    GK: [],
    DEF: [],
    MID: [],
    ATT: [],
  };

  for (const p of players) {
    const line = getLineForPosition(p.assignedPosition);
    byLine[line].push(p);
  }

  const placeLine = (list: SanitizedSlot[], baseY: number, minX: number, maxX: number) => {
    if (list.length === 0) return;
    list.sort((a, b) => {
      const sideDiff =
        (POSITION_SIDE_RANK[a.assignedPosition] ?? 0) -
        (POSITION_SIDE_RANK[b.assignedPosition] ?? 0);
      if (sideDiff !== 0) return sideDiff;
      return a.pitchX - b.pitchX;
    });

    const n = list.length;
    const hasWide = list.some((s) => (POSITION_SIDE_RANK[s.assignedPosition] ?? 0) !== 0);
    const effectiveMinX = n === 2 ? (hasWide ? Math.max(minX, 24) : Math.max(minX, 32)) : minX;
    const effectiveMaxX = n === 2 ? (hasWide ? Math.min(maxX, 76) : Math.min(maxX, 68)) : maxX;
    for (let i = 0; i < n; i += 1) {
      const slot = list[i];
      let x = 50;
      if (n === 1) {
        const side = POSITION_SIDE_RANK[slot.assignedPosition] ?? 0;
        x = side < 0 ? 32 : side > 0 ? 68 : 50;
      } else {
        x = Math.round(effectiveMinX + ((effectiveMaxX - effectiveMinX) * i) / (n - 1));
      }

      let y = baseY;
      if (slot.assignedPosition === 'CDM') y = 57;
      else if (slot.assignedPosition === 'CAM') y = 34;
      else if (slot.assignedPosition === 'LB' || slot.assignedPosition === 'RB') y = 69;
      else if (slot.assignedPosition === 'CB') y = 73;
      else if (slot.assignedPosition === 'LW' || slot.assignedPosition === 'RW') y = 21;
      else if (slot.assignedPosition === 'ST') y = 15;
      else if (slot.assignedPosition === 'GK') y = 88;

      slot.pitchX = Math.max(12, Math.min(88, x));
      slot.pitchY = Math.max(12, Math.min(90, y));
    }
  };

  placeLine(byLine.GK, 88, 42, 58);
  placeLine(byLine.DEF, 72, 18, 82);
  placeLine(byLine.MID, 46, 16, 84);
  placeLine(byLine.ATT, 18, 22, 78);
}

function spread(values: number[]): number {
  if (values.length <= 1) return 0;
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i += 1) {
    if (values[i] < min) min = values[i];
    if (values[i] > max) max = values[i];
  }
  return max - min;
}

function stdDev(values: number[]): number {
  if (values.length <= 1) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / values.length;
  return Math.sqrt(variance);
}

function computeFormationImbalance(
  teams: SanitizedTeam[],
  playerMap: Map<string, NormalizedPlayerInput>
): number {
  const teamCount = teams.length;
  if (teamCount <= 1) return 0;

  let score = 0;

  // 1. Line headcount parity (GK, DEF, MID, ATT)
  const lineCounts: Record<TacticalLine, number[]> = {
    GK: [],
    DEF: [],
    MID: [],
    ATT: [],
  };

  // 2. Line-by-line 6-rating strength parity (HIGHEST QUALITY PRIORITY)
  const lineWeightedAvgs: Record<TacticalLine, number[]> = {
    GK: [],
    DEF: [],
    MID: [],
    ATT: [],
  };
  const lineKeyMetrics: Record<TacticalLine, number[][]> = {
    GK: [],
    DEF: [],
    MID: [],
    ATT: [],
  };

  // 3. Overall team 6-rating averages
  const overallMetrics: number[][] = Array.from({ length: 7 }, () => []);

  // 4. Position-tier fidelity & 5. Past teammate overlap
  let positionPenalty = 0;
  let pastPenalty = 0;

  for (const team of teams) {
    const byLine: Record<TacticalLine, NormalizedPlayerInput[]> = {
      GK: [],
      DEF: [],
      MID: [],
      ATT: [],
    };
    const teamInputs: NormalizedPlayerInput[] = [];

    for (const slot of team.players) {
      const p = playerMap.get(slot.uid);
      if (!p) continue;
      teamInputs.push(p);
      const line = getLineForPosition(slot.assignedPosition);
      byLine[line].push(p);

      // Position tier penalty (strongly prefer 1st position, allow 2nd when needed)
      const tier = getPlayerPositionTierForLine(p, line);
      if (tier === 1) {
        if (p.orderedPositions[0] !== slot.assignedPosition && line !== 'GK') {
          positionPenalty += 0.4; // same line as pos1, slight preference for exact pos1
        }
      } else if (tier === 2) {
        positionPenalty += 2.2;
      } else if (tier === 3) {
        positionPenalty += 6.5;
      } else {
        positionPenalty += 16.0;
      }
    }

    // Past teammate co-occurrence inside this team
    for (let i = 0; i < teamInputs.length; i += 1) {
      const pA = teamInputs[i];
      for (let j = i + 1; j < teamInputs.length; j += 1) {
        const pB = teamInputs[j];
        const c = pA.pastTeammateCounts[pB.uid] ?? pB.pastTeammateCounts[pA.uid] ?? 0;
        if (c > 0) pastPenalty += c;
      }
    }

    // Overall 6 ratings + OVR
    const n = Math.max(1, teamInputs.length);
    overallMetrics[0].push(teamInputs.reduce((s, p) => s + p.avgOverall, 0) / n);
    overallMetrics[1].push(teamInputs.reduce((s, p) => s + p.avgAttack, 0) / n);
    overallMetrics[2].push(teamInputs.reduce((s, p) => s + p.avgTechnique, 0) / n);
    overallMetrics[3].push(teamInputs.reduce((s, p) => s + p.avgStamina, 0) / n);
    overallMetrics[4].push(teamInputs.reduce((s, p) => s + p.avgDefense, 0) / n);
    overallMetrics[5].push(teamInputs.reduce((s, p) => s + p.avgSpeed, 0) / n);
    overallMetrics[6].push(teamInputs.reduce((s, p) => s + p.avgPhysics, 0) / n);

    for (const line of ['GK', 'DEF', 'MID', 'ATT'] as const) {
      const list = byLine[line];
      lineCounts[line].push(list.length);
      if (list.length > 0) {
        const avgStr = list.reduce((s, p) => s + getLineStrength(p, line), 0) / list.length;
        lineWeightedAvgs[line].push(avgStr);
        if (line === 'DEF') {
          lineKeyMetrics.DEF.push([
            list.reduce((s, p) => s + p.avgDefense, 0) / list.length,
            list.reduce((s, p) => s + p.avgPhysics, 0) / list.length,
            list.reduce((s, p) => s + p.avgSpeed, 0) / list.length,
            list.reduce((s, p) => s + p.avgStamina, 0) / list.length,
          ]);
        } else if (line === 'MID') {
          lineKeyMetrics.MID.push([
            list.reduce((s, p) => s + p.avgTechnique, 0) / list.length,
            list.reduce((s, p) => s + p.avgStamina, 0) / list.length,
            list.reduce((s, p) => s + p.avgDefense, 0) / list.length,
            list.reduce((s, p) => s + p.avgAttack, 0) / list.length,
            list.reduce((s, p) => s + p.avgSpeed, 0) / list.length,
            list.reduce((s, p) => s + p.avgPhysics, 0) / list.length,
          ]);
        } else if (line === 'ATT') {
          lineKeyMetrics.ATT.push([
            list.reduce((s, p) => s + p.avgAttack, 0) / list.length,
            list.reduce((s, p) => s + p.avgSpeed, 0) / list.length,
            list.reduce((s, p) => s + p.avgTechnique, 0) / list.length,
            list.reduce((s, p) => s + p.avgPhysics, 0) / list.length,
          ]);
        }
      }
    }
  }

  // Headcount parity across lines (very strict: diff >= 2 is heavily penalized)
  for (const line of ['GK', 'DEF', 'MID', 'ATT'] as const) {
    const diff = spread(lineCounts[line]);
    if (diff >= 2) {
      score += diff * 45;
    } else if (diff === 1) {
      const total = lineCounts[line].reduce((a, b) => a + b, 0);
      if (total % teamCount === 0) {
        score += 20; // divisible evenly, so teams should match exactly
      }
    }
  }

  // Line-by-line 6-rating balance (MOST IMPORTANT quality metric!)
  for (const line of OUTFIELD_LINES) {
    if (lineWeightedAvgs[line].length >= 2) {
      score += (spread(lineWeightedAvgs[line]) + stdDev(lineWeightedAvgs[line])) * 3.8;
    }
    const metricRows = lineKeyMetrics[line];
    if (metricRows.length >= 2) {
      const colCount = metricRows[0].length;
      for (let c = 0; c < colCount; c += 1) {
        const colVals = metricRows.map((row) => row[c]);
        score += (spread(colVals) + stdDev(colVals)) * (0.95 / colCount) * 2.5;
      }
    }
  }

  // Overall team balance across OVR + all 6 ratings
  score += (spread(overallMetrics[0]) + stdDev(overallMetrics[0])) * 2.2;
  for (let m = 1; m <= 6; m += 1) {
    score += (spread(overallMetrics[m]) + stdDev(overallMetrics[m])) * 0.65;
  }

  score += positionPenalty * 1.4;
  score += pastPenalty * 0.25;

  return score;
}

function rebalanceFormationLines(
  teams: SanitizedTeam[],
  playerMap: Map<string, NormalizedPlayerInput>
): boolean {
  if (teams.length <= 1) return false;
  let modified = false;

  const countLines = (team: SanitizedTeam) => {
    const counts: Record<TacticalLine, number> = { GK: 0, DEF: 0, MID: 0, ATT: 0 };
    for (const p of team.players) {
      counts[getLineForPosition(p.assignedPosition)] += 1;
    }
    return counts;
  };

  // Phase A: Guarantee every team has minimum coverage on DEF / MID / ATT when squad size supports it
  // Prioritize pos1 -> pos2 -> pos3 -> highest line rating fit from an over-represented line
  for (const team of teams) {
    const outfieldCount = team.players.filter(
      (p) => getLineForPosition(p.assignedPosition) !== 'GK'
    ).length;
    if (outfieldCount < 3) continue;

    const minTargets: Record<'DEF' | 'MID' | 'ATT', number> = {
      DEF: outfieldCount >= 6 ? 2 : 1,
      MID: outfieldCount >= 5 ? 2 : 1,
      ATT: 1,
    };

    for (const neededLine of OUTFIELD_LINES) {
      let counts = countLines(team);
      while (counts[neededLine] < minTargets[neededLine]) {
        // Find donor lines on this team that have surplus players
        const donorLines = OUTFIELD_LINES.filter(
          (l) => l !== neededLine && counts[l] > minTargets[l]
        );
        const fallbackDonorLines =
          donorLines.length > 0
            ? donorLines
            : OUTFIELD_LINES.filter((l) => l !== neededLine && counts[l] >= 2);
        if (fallbackDonorLines.length === 0) break;

        let bestSlot: SanitizedSlot | null = null;
        let bestScore = -Infinity;
        let bestTier: 1 | 2 | 3 | 4 = 4;

        for (const slot of team.players) {
          const curLine = getLineForPosition(slot.assignedPosition);
          if (curLine === 'GK' || !fallbackDonorLines.includes(curLine)) continue;
          const p = playerMap.get(slot.uid);
          if (!p || p.goalieOption === 'only_goalie') continue;

          const tierForNeeded = getPlayerPositionTierForLine(p, neededLine);
          const tierForCurrent = getPlayerPositionTierForLine(p, curLine);
          const fitRating = getLineStrength(p, neededLine);
          const curRating = getLineStrength(p, curLine);
          // Strongly prefer tier 1 (pos1), then tier 2 (pos2), then tier 3 (pos3), then rating fit
          const candidateScore =
            (5 - tierForNeeded) * 1000 +
            (tierForCurrent > 1 ? 120 : 0) +
            fitRating * 2 -
            curRating * 0.5;

          if (candidateScore > bestScore) {
            bestScore = candidateScore;
            bestSlot = slot;
            bestTier = tierForNeeded;
          }
        }

        if (!bestSlot) break;
        const p = playerMap.get(bestSlot.uid)!;
        const newPos = pickBestPositionCodeInLine(p, neededLine);
        bestSlot.assignedPosition = newPos;
        bestSlot.rationale =
          bestTier === 1
            ? `Primary ${newPos} line balance`
            : bestTier === 2
              ? `2nd pos ${newPos} for ${neededLine} cover`
              : bestTier === 3
                ? `3rd pos ${newPos} for ${neededLine} cover`
                : `Rating fit at ${newPos}`;
        modified = true;
        counts = countLines(team);
      }
    }
  }

  // Phase B: Fix any cross-team line headcount mismatch >= 2 (e.g. Team A 3 DEF vs Team B 1 DEF)
  for (let pass = 0; pass < 12; pass += 1) {
    let fixedOne = false;
    for (const line of OUTFIELD_LINES) {
      const teamLineCounts = teams.map((t) => countLines(t)[line]);
      const maxCount = Math.max(...teamLineCounts);
      const minCount = Math.min(...teamLineCounts);
      if (maxCount - minCount < 2) continue;

      const overIdx = teamLineCounts.indexOf(maxCount);
      const underIdx = teamLineCounts.indexOf(minCount);
      const overTeam = teams[overIdx];
      const underTeam = teams[underIdx];

      // Find best cross-team swap: a `line` player from overTeam <-> a surplus other-line player from underTeam
      const underCounts = countLines(underTeam);
      const overCounts = countLines(overTeam);
      const otherLines = OUTFIELD_LINES.filter(
        (l) => l !== line && underCounts[l] > overCounts[l]
      );
      const targetOtherLines =
        otherLines.length > 0
          ? otherLines
          : OUTFIELD_LINES.filter((l) => l !== line && underCounts[l] >= 2);
      if (targetOtherLines.length === 0) continue;

      let bestPair: { aIdx: number; bIdx: number; score: number } | null = null;
      for (let aIdx = 0; aIdx < overTeam.players.length; aIdx += 1) {
        const slotA = overTeam.players[aIdx];
        if (getLineForPosition(slotA.assignedPosition) !== line) continue;
        for (let bIdx = 0; bIdx < underTeam.players.length; bIdx += 1) {
          const slotB = underTeam.players[bIdx];
          const lineB = getLineForPosition(slotB.assignedPosition);
          if (lineB === 'GK' || !targetOtherLines.includes(lineB)) continue;

          overTeam.players[aIdx] = slotB;
          underTeam.players[bIdx] = slotA;
          const sc = computeFormationImbalance(teams, playerMap);
          overTeam.players[aIdx] = slotA;
          underTeam.players[bIdx] = slotB;

          if (!bestPair || sc < bestPair.score) {
            bestPair = { aIdx, bIdx, score: sc };
          }
        }
      }

      if (bestPair) {
        const tmp = overTeam.players[bestPair.aIdx];
        overTeam.players[bestPair.aIdx] = underTeam.players[bestPair.bIdx];
        underTeam.players[bestPair.bIdx] = tmp;
        modified = true;
        fixedOne = true;
      }
    }
    if (!fixedOne) break;
  }

  // Phase C: Greedy same-line cross-team swaps to tighten line-by-line & overall 6-rating balance
  let currentScore = computeFormationImbalance(teams, playerMap);
  for (let iter = 0; iter < 40; iter += 1) {
    let bestSwap: {
      tA: number;
      iA: number;
      tB: number;
      iB: number;
      newScore: number;
    } | null = null;

    for (let tA = 0; tA < teams.length; tA += 1) {
      for (let tB = tA + 1; tB < teams.length; tB += 1) {
        const listA = teams[tA].players;
        const listB = teams[tB].players;
        for (let iA = 0; iA < listA.length; iA += 1) {
          const slotA = listA[iA];
          const lineA = getLineForPosition(slotA.assignedPosition);
          for (let iB = 0; iB < listB.length; iB += 1) {
            const slotB = listB[iB];
            const lineB = getLineForPosition(slotB.assignedPosition);
            if (lineA !== lineB) continue; // Keep every player in their natural assigned line!

            listA[iA] = slotB;
            listB[iB] = slotA;
            const candidateScore = computeFormationImbalance(teams, playerMap);
            listA[iA] = slotA;
            listB[iB] = slotB;

            if (
              candidateScore < currentScore - 0.05 &&
              (!bestSwap || candidateScore < bestSwap.newScore)
            ) {
              bestSwap = { tA, iA, tB, iB, newScore: candidateScore };
            }
          }
        }
      }
    }

    if (!bestSwap) break;
    const tmp = teams[bestSwap.tA].players[bestSwap.iA];
    teams[bestSwap.tA].players[bestSwap.iA] = teams[bestSwap.tB].players[bestSwap.iB];
    teams[bestSwap.tB].players[bestSwap.iB] = tmp;
    currentScore = bestSwap.newScore;
    modified = true;
  }

  // Update formation shapes and clean non-overlapping pitch coordinates
  for (const team of teams) {
    team.formationShape = buildFormationShape(team.players);
    layoutTeamCoordinates(team.players);
  }

  return modified;
}

function sanitizeFormationOutput(
  raw: {
    summary?: string;
    teams?: {
      teamIndex: number;
      teamName?: string;
      color?: string;
      formationShape?: string;
      players: {
        uid: string;
        assignedPosition: string;
        pitchX?: number;
        pitchY?: number;
        rationale?: string;
      }[];
    }[];
  },
  body: AnalyzeRequestBody
) {
  const playerMap = new Map(body.players.map((p) => [p.uid, p]));
  const assignedUids = new Set<string>();
  const teamCount = body.teamCount;
  const rawTeams = Array.isArray(raw.teams) ? raw.teams : [];

  const teams: SanitizedTeam[] = Array.from({ length: teamCount }, (_, idx) => {
    const aiTeam = rawTeams.find((t) => t.teamIndex === idx) || rawTeams[idx];
    const color = body.teamColors[idx] || ['Red', 'Blue', 'Black', 'Yellow'][idx];
    const players: SanitizedSlot[] = [];

    if (aiTeam?.players) {
      for (const slot of aiTeam.players) {
        if (assignedUids.has(slot.uid)) continue;
        const p = playerMap.get(slot.uid);
        if (!p) continue;
        assignedUids.add(slot.uid);
        const rawPos =
          typeof slot.assignedPosition === 'string' ? slot.assignedPosition.trim().toUpperCase() : '';
        const pos =
          p.goalieOption === 'only_goalie'
            ? 'GK'
            : Object.hasOwn(POSITION_DEFAULT_COORDS, rawPos)
              ? rawPos
              : p.orderedPositions[0] || 'CM';
        const fallbackCoord = POSITION_DEFAULT_COORDS[pos] || { x: 50, y: 45 };
        const pitchX = Math.max(
          10,
          Math.min(
            90,
            typeof slot.pitchX === 'number' && Number.isFinite(slot.pitchX)
              ? slot.pitchX
              : fallbackCoord.x
          )
        );
        const pitchY = Math.max(
          10,
          Math.min(
            90,
            typeof slot.pitchY === 'number' && Number.isFinite(slot.pitchY)
              ? slot.pitchY
              : fallbackCoord.y
          )
        );
        players.push({
          uid: p.uid,
          name: p.name,
          age: p.age,
          avgOverall: p.avgOverall,
          avgSkill: p.avgSkill,
          avgAttack: p.avgAttack,
          avgTechnique: p.avgTechnique,
          avgStamina: p.avgStamina,
          avgDefense: p.avgDefense,
          avgSpeed: p.avgSpeed,
          avgPhysics: p.avgPhysics,
          goalieOption: p.goalieOption,
          assignedPosition: pos,
          pitchX,
          pitchY,
          rationale: slot.rationale || 'Balanced line & role fit',
        });
      }
    }

    return {
      teamIndex: idx,
      teamName: aiTeam?.teamName || `Team ${color}`,
      color,
      formationShape: aiTeam?.formationShape || 'Balanced',
      players,
    };
  });

  // Ensure zero missing players if model omitted anyone
  const missingPlayers = body.players.filter((p) => !assignedUids.has(p.uid));
  for (const p of missingPlayers) {
    teams.sort((a, b) => a.players.length - b.players.length);
    const targetTeam = teams[0];
    const pos = p.goalieOption === 'only_goalie' ? 'GK' : p.orderedPositions[0] || 'CM';
    const coord = POSITION_DEFAULT_COORDS[pos] || { x: 50, y: 48 };
    targetTeam.players.push({
      uid: p.uid,
      name: p.name,
      age: p.age,
      avgOverall: p.avgOverall,
      avgSkill: p.avgSkill,
      avgAttack: p.avgAttack,
      avgTechnique: p.avgTechnique,
      avgStamina: p.avgStamina,
      avgDefense: p.avgDefense,
      avgSpeed: p.avgSpeed,
      avgPhysics: p.avgPhysics,
      goalieOption: p.goalieOption,
      assignedPosition: pos,
      pitchX: coord.x,
      pitchY: coord.y,
      rationale: 'Auto-balanced into shortest squad',
    });
  }

  teams.sort((a, b) => a.teamIndex - b.teamIndex);

  // Enforce strict line-by-line & 6-rating balance, primary->secondary position fallback, and clean layout
  rebalanceFormationLines(teams, playerMap);

  return {
    generatedAtIso: new Date().toISOString(),
    summary:
      raw.summary ||
      'Teams balanced line-by-line (DEF, MID, ATT) and overall across all 6 ratings, prioritizing primary positions with secondary-position fallback.',
    teams,
  };
}

export async function analyzeFormationRequest(rawBody: unknown) {
  if (process.env.ENABLE_AI_FORMATIONS === 'false') {
    throw new ApiHttpError(503, 'AI formations are disabled. Use the manual team builder.');
  }
  const body = sanitizeIncomingRequest(rawBody);
  const playerAliases = new Map(body.players.map((player, index) => [player.uid, `p${index + 1}`]));
  if (playerAliases.size !== body.players.length) throw new ApiHttpError(400, 'Duplicate players.');
  const originalIds = new Map([...playerAliases].map(([uid, alias]) => [alias, uid]));

  const primaryLinePool = { DEF: 0, MID: 0, ATT: 0, GK: 0 };
  const secondaryLinePool = { DEF: 0, MID: 0, ATT: 0, GK: 0 };

  const lineupInputs = body.players.map((player) => {
    const p1 = player.orderedPositions[0];
    const p2 = player.orderedPositions[1];
    if (p1) primaryLinePool[getLineForPosition(p1)] += 1;
    if (p2) secondaryLinePool[getLineForPosition(p2)] += 1;

    const pastEntries = [...playerAliases].flatMap(([uid, alias]) =>
      player.pastTeammateCounts[uid] > 0 ? [[alias, player.pastTeammateCounts[uid]]] : []
    );
    return {
      uid: playerAliases.get(player.uid),
      gk: player.goalieOption,
      // Ordered priority: pos[0]=1st choice, pos[1]=2nd choice fallback, pos[2]=3rd choice
      pos: player.orderedPositions,
      r: {
        ovr: player.avgOverall,
        att: player.avgAttack,
        tec: player.avgTechnique,
        sta: player.avgStamina,
        def: player.avgDefense,
        spd: player.avgSpeed,
        phy: player.avgPhysics,
      },
      ...(pastEntries.length > 0 ? { past: Object.fromEntries(pastEntries) } : {}),
    };
  });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new ApiHttpError(500, 'GEMINI_API_KEY is not configured in server environment.');
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const prompt = `Split these ${body.players.length} soccer players into exactly ${body.teamCount} balanced teams (${body.teamColors.join(', ')}).
Line pool summary — 1st-pos counts: DEF=${primaryLinePool.DEF}, MID=${primaryLinePool.MID}, ATT=${primaryLinePool.ATT}; 2nd-pos counts: DEF=${secondaryLinePool.DEF}, MID=${secondaryLinePool.MID}, ATT=${secondaryLinePool.ATT}.

STRICT PRIORITY RULES:
1. Include EVERY uid exactly once. Team sizes differ by at most 1.
2. Goalkeepers: gk="only_goalie" MUST play GK (pitchX:50, pitchY:88), spread across separate teams. Otherwise place a gk="willing" player at GK if available. Avoid gk="none" at GK unless no goalie exists.
3. TOP PRIORITY — LINE-BY-LINE BALANCE (MORE IMPORTANT than overall team average alone):
   - Lines: DEF=(LB,CB,RB), MID=(CDM,LM,CM,RM,CAM), ATT=(LW,RW,ST).
   - Give every team equal (or ±1) counts of DEF, MID, and ATT players.
   - Balance the 6 ratings (r.att, r.tec, r.sta, r.def, r.spd, r.phy) WITHIN EACH LINE across teams:
     * Defense lines must match closely on def, phy, spd, sta (never stack the top defenders on one team).
     * Midfield lines must match closely on tec, sta, def, att, spd, phy.
     * Attack lines must match closely on att, spd, tec, phy.
4. POSITION PRIORITY (1st position first, fallback to 2nd only if forced):
   - Always place players in their 1st position pos[0] (or same line as pos[0]) first.
   - ONLY if a line lacks enough pos[0] players to supply all teams fairly, pull players whose 2nd position pos[1] is in that line (picking the strongest 6-rating fit for that line).
   - Only if still short after pos[0] and pos[1], use pos[2] or best 6-rating fit.
5. OVERALL BALANCE & FRESHNESS: Also equalize overall team averages across all 6 ratings + ovr, and minimize pairing players with high "past" counts.
6. Valid position codes: GK, LB, CB, RB, CDM, LM, CM, RM, CAM, LW, RW, ST.
7. Keep each rationale ultra-brief (3-5 words, e.g. "Primary CB, strong DEF" or "2nd pos LB for DEF balance") and summary 1-2 sentences explaining line-by-line & 6-rating balance. NEVER mention player IDs like p1 or p2 in summary or rationale.

PLAYERS:
${JSON.stringify(lineupInputs)}`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      summary: {
        type: Type.STRING,
        description:
          'Concise 1-2 sentence tactical overview explaining line-by-line and overall 6-rating balance without citing raw player IDs.',
      },
      teams: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            teamIndex: { type: Type.INTEGER },
            players: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  uid: { type: Type.STRING },
                  assignedPosition: { type: Type.STRING },
                  rationale: { type: Type.STRING },
                },
                required: ['uid', 'assignedPosition', 'rationale'],
              },
            },
          },
          required: ['teamIndex', 'players'],
        },
      },
    },
    required: ['summary', 'teams'],
  };

  // Prioritize fast model with minimal thinking to stay well under Netlify's 10s serverless timeout;
  // deterministic line-balance optimization refines the final 6-rating & line parity in <5ms.
  const modelAttempts: ReadonlyArray<{
    model: string;
    thinkingLevel: ThinkingLevel;
    timeoutMs: number;
  }> = [
    { model: 'gemini-3.5-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 8000 },
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 8000 },
  ];

  let lastError: unknown = null;
  let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;

  for (const attempt of modelAttempts) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), attempt.timeoutMs);
    try {
      response = await ai.models.generateContent({
        model: attempt.model,
        contents: prompt,
        config: {
          abortSignal: controller.signal,
          thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
          systemInstruction:
            'You are a soccer squad tactician. Return strictly valid JSON matching the schema. Prioritize line-by-line balance (DEF, MID, ATT headcount and 6-rating strength) first, respect 1st position before falling back to 2nd position, and balance overall 6 ratings and goalies.',
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
      clearTimeout(timeoutId);
      break;
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 0;
      const message = err instanceof Error ? err.message : String(err);
      const retryable =
        controller.signal.aborted ||
        status === 503 ||
        status === 429 ||
        status === 404 ||
        status === 500 ||
        /UNAVAILABLE|RESOURCE_EXHAUSTED|NOT_FOUND|high demand|overloaded|aborted/i.test(message);
      if (!retryable) {
        break;
      }
      console.warn(
        `Formation model ${attempt.model} failed (${status || 'timeout/error'}), trying fallback:`,
        message
      );
    }
  }

  if (!response) {
    const status =
      typeof (lastError as { status?: unknown })?.status === 'number'
        ? (lastError as { status: number }).status
        : 502;
    const rawMsg = lastError instanceof Error ? lastError.message : 'AI model call failed.';
    if (status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      throw new ApiHttpError(
        403,
        'Gemini API key was rejected. Please verify GEMINI_API_KEY in your environment settings.'
      );
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      throw new ApiHttpError(
        429,
        'Gemini API quota limit reached. Please wait a moment or check your API key billing tier.'
      );
    }
    if (status === 503 || /UNAVAILABLE|high demand/i.test(rawMsg)) {
      throw new ApiHttpError(
        503,
        'Gemini AI is temporarily experiencing high demand. Please try again in a few seconds.'
      );
    }
    throw new ApiHttpError(
      status >= 400 && status < 600 ? status : 502,
      'AI formation model failed to respond. Please try again.'
    );
  }

  const rawText = (response.text ?? '{}').trim();
  let parsed: Parameters<typeof sanitizeFormationOutput>[0];
  try {
    parsed = JSON.parse(rawText) as Parameters<typeof sanitizeFormationOutput>[0];
  } catch {
    throw new ApiHttpError(502, 'AI formation returned invalid JSON. Please try again.');
  }
  const aliasToFirstName = new Map(
    body.players.map((p, idx) => [`p${idx + 1}`, p.name.split(/\s+/)[0] || p.name])
  );
  if (typeof parsed.summary === 'string' && parsed.summary) {
    parsed.summary = parsed.summary.replace(/\bp(\d+)\b/g, (match) => {
      return aliasToFirstName.get(match) ?? match;
    });
  }
  for (const team of parsed.teams ?? []) {
    for (const player of team.players ?? []) {
      player.uid = originalIds.get(player.uid) ?? '';
      if (typeof player.rationale === 'string' && player.rationale) {
        player.rationale = player.rationale.replace(/\bp(\d+)\b/g, (match) => {
          return aliasToFirstName.get(match) ?? match;
        });
      }
    }
  }
  return sanitizeFormationOutput(parsed, body);
}

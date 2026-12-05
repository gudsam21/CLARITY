import fs from 'fs';
import path from 'path';
import type { ClarityAppState } from '../types/clarity';
import { createInitialSeedState } from '../data/seedData';
import { evaluateUnlockedBadges, syncProjectProgress } from '../utils/progression';
import { computeFocusHoursForDate } from '../utils/intelligence';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'clarity-db.json');

let stateLockQueue: Promise<void> = Promise.resolve();

/**
 * Serializes async read-modify-write operations so concurrent requests cannot clobber clarity-db.json.
 */
export function withStateLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = stateLockQueue.then(operation, operation);
  stateLockQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadClarityState(): ClarityAppState {
  ensureDataDir();
  if (!fs.existsSync(DB_FILE)) {
    const initial = createInitialSeedState();
    saveClarityState(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<ClarityAppState>;
    const fallback = createInitialSeedState();
    if (!parsed || !parsed.profile || !Array.isArray(parsed.tasks)) {
      saveClarityState(fallback);
      return fallback;
    }
    return {
      ...fallback,
      ...parsed,
      profile: { ...fallback.profile, ...parsed.profile },
      settings: { ...fallback.settings, ...(parsed.settings ?? {}) },
      gamification: { ...fallback.gamification, ...(parsed.gamification ?? {}) },
    };
  } catch {
    const fallback = createInitialSeedState();
    saveClarityState(fallback);
    return fallback;
  }
}

export function saveClarityState(state: ClarityAppState): ClarityAppState {
  ensureDataDir();
  const today = new Date().toISOString().slice(0, 10);
  const projects = syncProjectProgress(state.projects, state.tasks);
  const focusHoursToday = computeFocusHoursForDate(state.events, today);
  const synced: ClarityAppState = {
    ...state,
    projects,
    digitalHabits: {
      ...state.digitalHabits,
      focusHoursToday,
    },
  };
  const next: ClarityAppState = {
    ...synced,
    gamification: {
      ...synced.gamification,
      unlockedBadgeIds: evaluateUnlockedBadges(synced),
    },
  };
  const tempFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(next, null, 2), 'utf-8');
  fs.renameSync(tempFile, DB_FILE);
  return next;
}

export function resetClarityState(): ClarityAppState {
  const fresh = createInitialSeedState();
  return saveClarityState(fresh);
}

export function appendAudit(
  state: ClarityAppState,
  actor: string,
  action: string,
  detail: string
): ClarityAppState {
  return {
    ...state,
    auditLog: [
      {
        id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        actor,
        action,
        detail,
      },
      ...state.auditLog,
    ].slice(0, 60),
  };
}

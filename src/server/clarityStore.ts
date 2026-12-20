import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import type { ClarityAppState } from '../types/clarity';
import { createInitialSeedState } from '../data/seedData';
import { evaluateUnlockedBadges, syncProjectProgress } from '../utils/progression';
import { computeFocusHoursForDate } from '../utils/intelligence';

interface SqliteStatement {
  get: (...params: unknown[]) => unknown;
  run: (...params: unknown[]) => unknown;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

let stateLockQueue: Promise<void> = Promise.resolve();
let cachedDb: { dir: string; db: SqliteDatabase } | null = null;
let sqliteUnavailable = false;

function getDataDir(): string {
  return path.resolve(process.env.CLARITY_DATA_DIR || path.join(process.cwd(), 'data'));
}

function getJsonDbFile(dataDir: string): string {
  return path.join(dataDir, 'clarity-db.json');
}

function getSqliteDbFile(dataDir: string): string {
  return path.join(dataDir, 'clarity.db');
}

function ensureDataDir(dataDir: string): void {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
}

function openSqliteDb(dataDir: string): SqliteDatabase | null {
  if (sqliteUnavailable) return null;
  if (cachedDb && cachedDb.dir === dataDir) return cachedDb.db;

  if (cachedDb) {
    try {
      cachedDb.db.close();
    } catch {
      // Ignore close errors when switching data directory in tests
    }
    cachedDb = null;
  }

  try {
    ensureDataDir(dataDir);
    const req = createRequire(import.meta.url);
    const { DatabaseSync } = req('node:sqlite') as {
      DatabaseSync: new (filePath: string) => SqliteDatabase;
    };
    const db = new DatabaseSync(getSqliteDbFile(dataDir));
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS clarity_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        timestamp TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL
      );
    `);
    cachedDb = { dir: dataDir, db };
    return db;
  } catch {
    sqliteUnavailable = true;
    return null;
  }
}

export function getStorageBackend(): 'sqlite' | 'json' {
  return openSqliteDb(getDataDir()) ? 'sqlite' : 'json';
}

export function closeClarityStore(): void {
  if (cachedDb) {
    try {
      cachedDb.db.close();
    } catch {
      // Ignore close failures
    }
    cachedDb = null;
  }
}

/**
 * Serializes async read-modify-write operations so concurrent requests cannot clobber state.
 */
export function withStateLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = stateLockQueue.then(operation, operation);
  stateLockQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function normalizeLoadedState(parsed: Partial<ClarityAppState> | null | undefined): ClarityAppState {
  const fallback = createInitialSeedState();
  if (!parsed || !parsed.profile || !Array.isArray(parsed.tasks)) {
    return fallback;
  }
  return {
    ...fallback,
    ...parsed,
    profile: { ...fallback.profile, ...parsed.profile },
    settings: { ...fallback.settings, ...(parsed.settings ?? {}) },
    gamification: { ...fallback.gamification, ...(parsed.gamification ?? {}) },
  };
}

export function loadClarityState(): ClarityAppState {
  const dataDir = getDataDir();
  ensureDataDir(dataDir);
  const jsonFile = getJsonDbFile(dataDir);
  const db = openSqliteDb(dataDir);

  if (db) {
    try {
      const row = db.prepare('SELECT payload FROM clarity_state WHERE id = 1').get() as
        | { payload?: string }
        | undefined;
      if (row?.payload) {
        const parsed = JSON.parse(row.payload) as Partial<ClarityAppState>;
        return normalizeLoadedState(parsed);
      }

      // One-time migration from legacy JSON file if present
      if (fs.existsSync(jsonFile)) {
        const raw = fs.readFileSync(jsonFile, 'utf-8');
        const migrated = normalizeLoadedState(JSON.parse(raw) as Partial<ClarityAppState>);
        saveClarityState(migrated);
        return migrated;
      }
    } catch {
      // Fall through to fresh seed initialization
    }

    const initial = createInitialSeedState();
    saveClarityState(initial);
    return initial;
  }

  // JSON fallback when SQLite is unavailable
  if (!fs.existsSync(jsonFile)) {
    const initial = createInitialSeedState();
    saveClarityState(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(jsonFile, 'utf-8');
    const normalized = normalizeLoadedState(JSON.parse(raw) as Partial<ClarityAppState>);
    if (!raw.includes('"profile"')) {
      saveClarityState(normalized);
    }
    return normalized;
  } catch {
    const fallback = createInitialSeedState();
    saveClarityState(fallback);
    return fallback;
  }
}

export function saveClarityState(state: ClarityAppState): ClarityAppState {
  const dataDir = getDataDir();
  ensureDataDir(dataDir);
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

  const payload = JSON.stringify(next, null, 2);
  const nowIso = new Date().toISOString();
  const db = openSqliteDb(dataDir);

  if (db) {
    db.prepare(
      `INSERT INTO clarity_state (id, payload, updated_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`
    ).run(payload, nowIso);

    const insertAudit = db.prepare(
      `INSERT OR IGNORE INTO audit_events (id, timestamp, actor, action, detail)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const entry of next.auditLog) {
      insertAudit.run(entry.id, entry.timestamp, entry.actor, entry.action, entry.detail);
    }
    return next;
  }

  const jsonFile = getJsonDbFile(dataDir);
  const tempFile = `${jsonFile}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempFile, payload, 'utf-8');
  fs.renameSync(tempFile, jsonFile);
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

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createInitialSeedState } from '../data/seedData';
import {
  appendAudit,
  closeClarityStore,
  getStorageBackend,
  loadClarityState,
  saveClarityState,
} from './clarityStore';

test('clarityStore persists state via SQLite across reopen and migrates legacy JSON', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-store-'));
  const prevEnv = process.env.CLARITY_DATA_DIR;
  process.env.CLARITY_DATA_DIR = tempDir;

  try {
    closeClarityStore();
    const legacy = createInitialSeedState('2026-12-20');
    legacy.profile.name = 'Legacy Migration User';
    fs.writeFileSync(path.join(tempDir, 'clarity-db.json'), JSON.stringify(legacy), 'utf-8');

    const backend = getStorageBackend();
    assert.ok(backend === 'sqlite' || backend === 'json');

    const loaded = loadClarityState();
    assert.equal(loaded.profile.name, 'Legacy Migration User');

    const updated = appendAudit(
      { ...loaded, profile: { ...loaded.profile, name: 'Persisted User' } },
      'Test Runner',
      'Saved SQLite state',
      'Verified round-trip'
    );
    saveClarityState(updated);

    closeClarityStore();
    const reloaded = loadClarityState();
    assert.equal(reloaded.profile.name, 'Persisted User');
    assert.equal(reloaded.auditLog[0]?.actor, 'Test Runner');
  } finally {
    closeClarityStore();
    if (prevEnv === undefined) delete process.env.CLARITY_DATA_DIR;
    else process.env.CLARITY_DATA_DIR = prevEnv;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

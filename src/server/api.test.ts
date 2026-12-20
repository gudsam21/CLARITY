import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import type { AddressInfo } from 'net';
import { createClarityApiApp } from './app';
import { closeClarityStore, loadClarityState, saveClarityState } from './clarityStore';

async function withTestServer(fn: (baseUrl: string) => Promise<void>) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clarity-api-'));
  const prevEnv = process.env.CLARITY_DATA_DIR;
  process.env.CLARITY_DATA_DIR = tempDir;
  closeClarityStore();

  const app = createClarityApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeClarityStore();
    if (prevEnv === undefined) delete process.env.CLARITY_DATA_DIR;
    else process.env.CLARITY_DATA_DIR = prevEnv;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test('API integration: health, state validation, memory CRUD, calendar conflict guard, and action approval', async () => {
  await withTestServer(async (baseUrl) => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { status: string; storage: string };
    assert.equal(health.status, 'ok');
    assert.ok(health.storage === 'sqlite' || health.storage === 'json');

    // Invalid PUT /api/state returns 400
    const badPut = await fetch(`${baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: { name: 'broken' } }),
    });
    assert.equal(badPut.status, 400);

    // Malformed JSON returns 400 JSON
    const badJson = await fetch(`${baseUrl}/api/state`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{not valid json',
    });
    assert.equal(badJson.status, 400);

    // Memory CRUD lifecycle
    const memCreate = await fetch(`${baseUrl}/api/memories`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: 'Deep Focus', value: '90m mornings', category: 'Routine' }),
    });
    assert.equal(memCreate.status, 201);
    const createdState = (await memCreate.json()) as { state: { memories: Array<{ id: string; key: string }> } };
    const mem = createdState.state.memories.find((m) => m.key === 'Deep Focus');
    assert.ok(mem);

    const memPatch = await fetch(`${baseUrl}/api/memories/${encodeURIComponent(mem.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: '60m mornings' }),
    });
    assert.equal(memPatch.status, 200);

    const memDel = await fetch(`${baseUrl}/api/memories/${encodeURIComponent(mem.id)}`, {
      method: 'DELETE',
    });
    assert.equal(memDel.status, 200);

    const memMissing = await fetch(`${baseUrl}/api/memories/nonexistent`, { method: 'DELETE' });
    assert.equal(memMissing.status, 404);

    // Calendar propose -> approve -> conflict guard (409)
    const propRes = await fetch(`${baseUrl}/api/calendar/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Two hours of studying tomorrow' }),
    });
    assert.equal(propRes.status, 200);
    const { proposal } = (await propRes.json()) as { proposal: unknown };

    const approveRes = await fetch(`${baseUrl}/api/calendar/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposal }),
    });
    assert.equal(approveRes.status, 200);

    const conflictRes = await fetch(`${baseUrl}/api/calendar/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposal }),
    });
    assert.equal(conflictRes.status, 409);

    // Staged assistant action approve
    const seeded = loadClarityState();
    saveClarityState({
      ...seeded,
      chatHistory: [
        ...seeded.chatHistory,
        {
          id: 'msg_test_action',
          role: 'assistant',
          content: 'Staged a task for confirmation.',
          timestamp: new Date().toISOString(),
          proposedActions: [
            {
              id: 'act_1',
              kind: 'create_task',
              status: 'pending',
              summary: 'Review CI',
              task: {
                title: 'Review CI',
                priority: 'high',
                dueDate: '2026-12-20',
                estimatedMinutes: 30,
                category: 'work',
              },
            },
          ],
        },
      ],
    });

    const actApprove = await fetch(`${baseUrl}/api/assistant/actions/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: 'msg_test_action', actionId: 'act_1' }),
    });
    assert.equal(actApprove.status, 200);
    const actBody = (await actApprove.json()) as { state: { tasks: Array<{ title: string }> } };
    assert.ok(actBody.state.tasks.some((t) => t.title === 'Review CI'));
  });
});

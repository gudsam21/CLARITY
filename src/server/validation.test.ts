import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { createInitialSeedState } from '../data/seedData';
import { createRateLimiter } from './rateLimit';
import { validateClarityStatePayload, validateMemoryPayload, validateScheduleProposalPayload } from './validation';

test('validateClarityStatePayload accepts valid CLARITY state and rejects malformed payloads', () => {
  const validState = createInitialSeedState('2026-12-05');
  const ok = validateClarityStatePayload(validState);
  assert.equal(ok.valid, true);

  const missingTasks = validateClarityStatePayload({ ...validState, tasks: 'not-an-array' });
  assert.equal(missingTasks.valid, false);

  const nonObject = validateClarityStatePayload(null);
  assert.equal(nonObject.valid, false);
});

test('validateScheduleProposalPayload validates dates, times, and categories', () => {
  const validProposal = {
    id: 'prop_1',
    prompt: 'Study',
    targetDate: '2026-12-05',
    summary: '1 block',
    conflictsDetected: [],
    status: 'pending',
    proposedEvents: [
      {
        title: 'Deep Study',
        date: '2026-12-05',
        startTime: '09:00',
        endTime: '10:30',
        category: 'study',
        priority: 'high',
        reason: 'Open slot',
      },
    ],
  };
  assert.equal(validateScheduleProposalPayload(validProposal).valid, true);

  const reversedTimes = validateScheduleProposalPayload({
    ...validProposal,
    proposedEvents: [{ ...validProposal.proposedEvents[0], startTime: '11:00', endTime: '10:00' }],
  });
  assert.equal(reversedTimes.valid, false);

  const badDate = validateScheduleProposalPayload({
    ...validProposal,
    proposedEvents: [{ ...validProposal.proposedEvents[0], date: 'tomorrow' }],
  });
  assert.equal(badDate.valid, false);
});

test('createRateLimiter blocks requests exceeding maxRequests within window', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
  let nextCalls = 0;
  let statusCode = 200;
  let headers: Record<string, string> = {};
  let jsonBody: unknown = null;

  const req = { ip: '127.0.0.1', baseUrl: '', path: '/api/assistant/chat' } as Request;
  const res = {
    setHeader: (k: string, v: string) => {
      headers[k] = v;
    },
    status: (code: number) => {
      statusCode = code;
      return res;
    },
    json: (body: unknown) => {
      jsonBody = body;
      return res;
    },
  } as unknown as Response;

  limiter(req, res, () => {
    nextCalls += 1;
  });
  limiter(req, res, () => {
    nextCalls += 1;
  });
  limiter(req, res, () => {
    nextCalls += 1;
  });

  assert.equal(nextCalls, 2);
  assert.equal(statusCode, 429);
  assert.ok(headers['Retry-After']);
  assert.ok((jsonBody as { error?: string }).error);
});

test('validateMemoryPayload validates creation and partial updates', () => {
  const okCreate = validateMemoryPayload({ key: 'Sprint', value: '25m focus', category: 'Routine' }, true);
  assert.equal(okCreate.valid, true);

  const emptyCreate = validateMemoryPayload({ key: '  ', value: 'test' }, true);
  assert.equal(emptyCreate.valid, false);

  const okPatch = validateMemoryPayload({ value: 'Updated value' }, false);
  assert.equal(okPatch.valid, true);

  const emptyPatch = validateMemoryPayload({}, false);
  assert.equal(emptyPatch.valid, false);
});

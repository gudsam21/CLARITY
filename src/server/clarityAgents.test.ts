import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialSeedState } from '../data/seedData';
import {
  GeminiOutputParseError,
  runClarityCoreChat,
  runDecisionIntelligenceAgent,
  runSpecializedAgent,
  selectRecentChatContext,
  type GeminiClientLike,
} from './clarityAgents';

test('selectRecentChatContext enforces turn limit and character budget', () => {
  const history = Array.from({ length: 16 }, (_, idx) => ({
    id: `m_${idx}`,
    role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `Turn ${idx}: ` + 'x'.repeat(200),
    timestamp: '2026-12-05T08:00:00Z',
  }));

  const full12 = selectRecentChatContext(history, 12, 10_000);
  assert.equal(full12.length, 12);

  const budgeted = selectRecentChatContext(history, 12, 650);
  assert.equal(budgeted.length, 3);
  assert.ok(budgeted[2]?.parts[0]?.text.startsWith('Turn 15:'));
});

test('runClarityCoreChat stages consequential tools for confirmation, blocks unknown tools, and clamps args', async () => {
  const seed = createInitialSeedState('2026-12-05');
  const initialTaskCount = seed.tasks.length;
  const initialGoalCount = seed.goals.length;

  let turn = 0;
  const mockClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            candidates: [{ content: { role: 'model', parts: [{ text: 'calling tools' }] } }],
            functionCalls: [
              {
                id: 'c1',
                name: 'create_task',
                args: {
                  title: 'Audit telemetry',
                  priority: 'high',
                  dueDate: 'not-a-date',
                  estimatedMinutes: 9999,
                  category: 'focus',
                },
              },
              {
                id: 'c2',
                name: 'create_goal_plan',
                args: {
                  title: 'Ship CLARITY 2.0',
                  domain: 'Career',
                  description: 'Complete milestones',
                  milestones: ['Phase 3', 'Phase 4'],
                },
              },
              {
                id: 'c3',
                name: 'log_energy_stress',
                args: { energyLevel: 8, stressLevel: 3, note: 'Steady morning' },
              },
              {
                id: 'c4',
                name: 'unknown_dangerous_tool',
                args: { cmd: 'rm -rf' },
              },
            ],
          };
        }
        return { text: 'Staged the task and goal for your confirmation, and logged your energy.' };
      },
    },
  };

  const result = await runClarityCoreChat('Add task and goal, log energy 8 stress 3', seed, {
    aiClient: mockClient,
  });

  // Consequential tasks & goals are staged, not saved yet
  assert.equal(result.state.tasks.length, initialTaskCount);
  assert.equal(result.state.goals.length, initialGoalCount);
  assert.equal(result.assistantMessage.proposedActions?.length, 2);

  const stagedTask = result.assistantMessage.proposedActions?.[0];
  assert.equal(stagedTask?.kind, 'create_task');
  if (stagedTask?.kind === 'create_task') {
    assert.equal(stagedTask.task.estimatedMinutes, 480);
    assert.match(stagedTask.task.dueDate, /^\d{4}-\d{2}-\d{2}$/);
  }

  // Energy log executed immediately
  assert.equal(result.state.energyLogs.length, seed.energyLogs.length + 1);

  // Traces capture statuses cleanly
  const statuses = result.assistantMessage.toolExecutions?.map((t) => t.status);
  assert.deepEqual(statuses, ['awaiting_confirmation', 'awaiting_confirmation', 'executed', 'blocked']);
});

test('runClarityCoreChat streams deltas and tool events when generateContentStream is available', async () => {
  const seed = createInitialSeedState('2026-12-05');
  const deltas: string[] = [];

  const mockStreamingClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: 'fallback' }),
      generateContentStream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield { text: 'Hello ' };
          yield { text: 'CLARITY' };
        },
      }),
    },
  };

  const result = await runClarityCoreChat('Hi', seed, {
    aiClient: mockStreamingClient,
    onTextDelta: (d) => deltas.push(d),
  });

  assert.deepEqual(deltas, ['Hello ', 'CLARITY']);
  assert.equal(result.assistantMessage.content, 'Hello CLARITY');
});

test('runClarityCoreChat preserves functionCall candidate parts when trailing stream chunk has empty text', async () => {
  const seed = createInitialSeedState('2026-12-05');
  const deltas: string[] = [];
  let turn = 0;
  let secondTurnContents: unknown[] = [];

  const mockStreamToolsClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: 'unused' }),
      generateContentStream: async (params) => {
        turn += 1;
        if (turn === 1) {
          return {
            async *[Symbol.asyncIterator]() {
              yield {
                functionCalls: [{ id: 'c1', name: 'create_task', args: { title: 'Verify stream', priority: 'high' } }],
                candidates: [
                  {
                    content: {
                      role: 'model',
                      parts: [
                        {
                          functionCall: { name: 'create_task', args: { title: 'Verify stream', priority: 'high' }, id: 'c1' },
                          thoughtSignature: 'sig123',
                        },
                      ],
                    },
                  },
                ],
              };
              yield {
                candidates: [{ content: { role: 'model', parts: [{ text: '' }] } }],
              };
            },
          };
        }
        secondTurnContents = params.contents as unknown[];
        return {
          async *[Symbol.asyncIterator]() {
            yield { text: 'Staged for review.' };
          },
        };
      },
    },
  };

  const result = await runClarityCoreChat('Create task Verify stream', seed, {
    aiClient: mockStreamToolsClient,
    onTextDelta: (d) => deltas.push(d),
  });

  assert.equal(deltas.join(''), 'Staged for review.');
  assert.equal(result.assistantMessage.proposedActions?.length, 1);
  const modelTurn = secondTurnContents[secondTurnContents.length - 2] as {
    parts?: Array<{ functionCall?: unknown; thoughtSignature?: string }>;
  };
  assert.ok(modelTurn?.parts?.[0]?.functionCall);
  assert.equal(modelTurn?.parts?.[0]?.thoughtSignature, 'sig123');
});

test('runDecisionIntelligenceAgent and runSpecializedAgent handle fenced JSON and throw GeminiOutputParseError on invalid JSON', async () => {
  const seed = createInitialSeedState('2026-12-05');

  const fencedDecisionClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: '```json\n{"problemDefinition":"Test","facts":["F1"],"assumptions":["A1"],"predictions":["P1"],"recommendations":["R1"],"missingInformation":[],"uncertaintyNotes":"Low","options":[{"name":"Opt A","pros":["p"],"cons":["c"],"risks":["r"],"opportunities":["o"],"shortTermConsequences":"s","longTermConsequences":"l","confidenceScore":150,"estimatedEffort":"Low"}]}\n```',
      }),
    },
  };

  const analysis = await runDecisionIntelligenceAgent('Test decision', 'Context', seed, fencedDecisionClient);
  assert.equal(analysis.options[0]?.confidenceScore, 99);

  const badJsonClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({ text: 'not valid json {' }),
    },
  };

  await assert.rejects(
    () => runSpecializedAgent('productivity', 'Plan week', seed, badJsonClient),
    GeminiOutputParseError
  );
});

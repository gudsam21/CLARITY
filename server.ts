import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import type { AgentId } from './src/types/clarity';
import {
  appendAudit,
  loadClarityState,
  resetClarityState,
  saveClarityState,
  withStateLock,
} from './src/server/clarityStore';
import {
  GeminiOutputParseError,
  generateLiveDailyBriefing,
  isGeminiConfigured,
  runClarityCoreChat,
  runDecisionIntelligenceAgent,
  runSpecializedAgent,
} from './src/server/clarityAgents';
import { createRateLimiter } from './src/server/rateLimit';
import {
  validateClarityStatePayload,
  validateMemoryPayload,
  validateScheduleProposalPayload,
} from './src/server/validation';
import { buildProposedSchedule, detectConflicts } from './src/utils/scheduling';
import { calculateTaskXp } from './src/utils/progression';

const PORT = Number(process.env.PORT || 3000);

function resolveAiErrorStatus(err: unknown): number {
  if (err instanceof GeminiOutputParseError) return 502;
  return 503;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const aiRateLimiter = createRateLimiter({
    windowMs: 60_000,
    maxRequests: 30,
    message: 'CLARITY AI rate limit reached. Please wait a minute before sending more AI requests.',
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      aiConfigured: isGeminiConfigured(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/state', (_req, res) => {
    const state = loadClarityState();
    res.json({ state, aiConfigured: isGeminiConfigured() });
  });

  app.put('/api/state', async (req, res) => {
    const validated = validateClarityStatePayload(req.body);
    if (!validated.valid) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const saved = await withStateLock(async () => saveClarityState(validated.state));
    res.json({ state: saved });
  });

  app.post('/api/state/reset', async (_req, res) => {
    const fresh = await withStateLock(async () => resetClarityState());
    res.json({ state: fresh });
  });

  app.get('/api/export', (_req, res) => {
    const state = loadClarityState();
    res.setHeader('Content-Disposition', 'attachment; filename="clarity-personal-data.json"');
    res.json(state);
  });

  app.post('/api/memories', async (req, res) => {
    const validated = validateMemoryPayload(req.body, true);
    if (!validated.valid) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const saved = await withStateLock(async () => {
      let state = loadClarityState();
      const created = {
        id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        category: validated.data.category ?? 'Preference',
        key: validated.data.key!,
        value: validated.data.value!,
        approvedAt: new Date().toISOString(),
        source: validated.data.source ?? 'User Settings',
      };
      state = { ...state, memories: [created, ...state.memories] };
      state = appendAudit(state, 'User Privacy Control', 'Saved memory', `${created.key}: ${created.value}`);
      return saveClarityState(state);
    });
    res.status(201).json({ state: saved });
  });

  app.patch('/api/memories/:id', async (req, res) => {
    const { id } = req.params;
    const validated = validateMemoryPayload(req.body, false);
    if (!validated.valid) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const outcome = await withStateLock(async () => {
      let state = loadClarityState();
      const target = state.memories.find((m) => m.id === id);
      if (!target) {
        return { found: false as const };
      }
      const updated = {
        ...target,
        ...(validated.data.key !== undefined ? { key: validated.data.key } : {}),
        ...(validated.data.value !== undefined ? { value: validated.data.value } : {}),
        ...(validated.data.category !== undefined ? { category: validated.data.category } : {}),
        approvedAt: new Date().toISOString(),
      };
      state = {
        ...state,
        memories: state.memories.map((m) => (m.id === id ? updated : m)),
      };
      state = appendAudit(state, 'User Privacy Control', 'Updated memory', `${updated.key}: ${updated.value}`);
      return { found: true as const, saved: saveClarityState(state) };
    });
    if (!outcome.found) {
      res.status(404).json({ error: 'Memory record not found.' });
      return;
    }
    res.json({ state: outcome.saved });
  });

  app.delete('/api/memories/:id', async (req, res) => {
    const { id } = req.params;
    const outcome = await withStateLock(async () => {
      let state = loadClarityState();
      const target = state.memories.find((m) => m.id === id);
      if (!target) {
        return { found: false as const };
      }
      state = {
        ...state,
        memories: state.memories.filter((m) => m.id !== id),
      };
      state = appendAudit(state, 'User Privacy Control', 'Deleted memory', target.key);
      return { found: true as const, saved: saveClarityState(state) };
    });
    if (!outcome.found) {
      res.status(404).json({ error: 'Memory record not found.' });
      return;
    }
    res.json({ state: outcome.saved });
  });

  app.post('/api/assistant/chat', aiRateLimiter, async (req, res) => {
    const { message } = req.body as { message?: string };
    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Please enter a message for CLARITY CORE.' });
      return;
    }
    try {
      const { saved, assistantMessage } = await withStateLock(async () => {
        const current = loadClarityState();
        const result = await runClarityCoreChat(message.trim(), current);
        const persisted = saveClarityState(result.state);
        return { saved: persisted, assistantMessage: result.assistantMessage };
      });
      res.json({
        state: saved,
        assistantMessage,
        aiConfigured: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Gemini API.';
      res.status(resolveAiErrorStatus(err)).json({
        error: msg,
        aiConfigured: isGeminiConfigured(),
      });
    }
  });

  app.post('/api/assistant/chat/stream', aiRateLimiter, async (req, res) => {
    const { message } = req.body as { message?: string };
    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Please enter a message for CLARITY CORE.' });
      return;
    }
    if (!isGeminiConfigured()) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured in environment secrets.',
        aiConfigured: false,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (event: string, payload: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const { saved, assistantMessage } = await withStateLock(async () => {
        const current = loadClarityState();
        const result = await runClarityCoreChat(message.trim(), current, {
          onToolExecutions: (executions) => sendEvent('tools', { executions }),
          onTextDelta: (delta) => sendEvent('delta', { text: delta }),
        });
        const persisted = saveClarityState(result.state);
        return { saved: persisted, assistantMessage: result.assistantMessage };
      });
      sendEvent('done', { state: saved, assistantMessage, aiConfigured: true });
      res.end();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reach Gemini API.';
      sendEvent('error', { error: msg, aiConfigured: isGeminiConfigured() });
      res.end();
    }
  });

  app.post('/api/assistant/actions/approve', async (req, res) => {
    const { messageId, actionId } = req.body as { messageId?: string; actionId?: string };
    if (!messageId || !actionId) {
      res.status(400).json({ error: 'messageId and actionId are required.' });
      return;
    }

    const outcome = await withStateLock(async () => {
      let state = loadClarityState();
      const msg = state.chatHistory.find((m) => m.id === messageId);
      const action = msg?.proposedActions?.find((a) => a.id === actionId);
      if (!msg || !action) {
        return { status: 404 as const, error: 'Proposed action not found.' };
      }
      if (action.status !== 'pending') {
        return { status: 409 as const, error: `Action has already been ${action.status}.` };
      }

      const nowIso = new Date().toISOString();
      if (action.kind === 'create_task') {
        const newTask = {
          ...action.task,
          id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          status: 'todo' as const,
          createdAt: nowIso,
        };
        state = {
          ...state,
          tasks: [newTask, ...state.tasks],
        };
        state = appendAudit(state, 'Productivity Agent', 'Confirmed AI task', newTask.title);
      } else if (action.kind === 'create_goal_plan') {
        const newGoal = {
          ...action.goal,
          id: `goal_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          progress: 0,
        };
        state = {
          ...state,
          goals: [newGoal, ...state.goals],
        };
        state = appendAudit(state, 'CLARITY CORE', 'Confirmed AI goal plan', `${newGoal.title} (${newGoal.domain})`);
      }

      state = {
        ...state,
        chatHistory: state.chatHistory.map((m) =>
          m.id === messageId && m.proposedActions
            ? {
                ...m,
                proposedActions: m.proposedActions.map((a) =>
                  a.id === actionId ? { ...a, status: 'approved' as const } : a
                ),
              }
            : m
        ),
      };

      return { status: 200 as const, saved: saveClarityState(state), action };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ state: outcome.saved, action: outcome.action });
  });

  app.post('/api/assistant/actions/dismiss', async (req, res) => {
    const { messageId, actionId } = req.body as { messageId?: string; actionId?: string };
    if (!messageId || !actionId) {
      res.status(400).json({ error: 'messageId and actionId are required.' });
      return;
    }

    const outcome = await withStateLock(async () => {
      let state = loadClarityState();
      const msg = state.chatHistory.find((m) => m.id === messageId);
      const action = msg?.proposedActions?.find((a) => a.id === actionId);
      if (!msg || !action) {
        return { status: 404 as const, error: 'Proposed action not found.' };
      }

      state = {
        ...state,
        chatHistory: state.chatHistory.map((m) =>
          m.id === messageId && m.proposedActions
            ? {
                ...m,
                proposedActions: m.proposedActions.map((a) =>
                  a.id === actionId ? { ...a, status: 'dismissed' as const } : a
                ),
              }
            : m
        ),
      };
      return { status: 200 as const, saved: saveClarityState(state) };
    });

    if (outcome.status !== 200) {
      res.status(outcome.status).json({ error: outcome.error });
      return;
    }
    res.json({ state: outcome.saved });
  });

  app.post('/api/calendar/propose', (req, res) => {
    const { prompt } = req.body as { prompt?: string };
    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      res.status(400).json({ error: 'Please describe the schedule you would like to plan.' });
      return;
    }
    const state = loadClarityState();
    const today = new Date().toISOString().slice(0, 10);
    const startHour = Number(state.profile.preferredWorkingHours.start.split(':')[0] || 8);
    const endHour = Number(state.profile.preferredWorkingHours.end.split(':')[0] || 20);

    const proposal = buildProposedSchedule(prompt.trim(), today, state.events, {
      workStartHour: startHour,
      workEndHour: Math.max(startHour + 4, endHour),
    });

    res.json({ proposal });
  });

  app.post('/api/calendar/approve', async (req, res) => {
    const validated = validateScheduleProposalPayload((req.body as { proposal?: unknown })?.proposal);
    if (!validated.valid) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const { proposal } = validated;

    const outcome = await withStateLock(async () => {
      let state = loadClarityState();
      const conflicts = detectConflicts(proposal.proposedEvents, state.events);
      if (conflicts.length > 0) {
        return { conflict: true as const, conflicts };
      }

      const newEvents = proposal.proposedEvents.map((pe, idx) => ({
        id: `ev_${Date.now()}_${idx}`,
        title: pe.title.trim(),
        date: pe.date,
        startTime: pe.startTime,
        endTime: pe.endTime,
        category: pe.category,
        priority: pe.priority,
        recurring: 'none' as const,
        notes: pe.reason,
        source: 'clarity_scheduler' as const,
      }));

      const today = new Date().toISOString().slice(0, 10);
      const earnedXp = state.settings.gamificationEnabled ? newEvents.length * 25 : 0;

      state = {
        ...state,
        events: [...state.events, ...newEvents],
        chatHistory: proposal.id
          ? state.chatHistory.map((m) =>
              m.proposedSchedule?.id === proposal.id
                ? { ...m, proposedSchedule: { ...m.proposedSchedule, status: 'approved' as const } }
                : m
            )
          : state.chatHistory,
        gamification: {
          ...state.gamification,
          xp: state.gamification.xp + earnedXp,
          completedDates: state.gamification.completedDates.includes(today)
            ? state.gamification.completedDates
            : [...state.gamification.completedDates, today],
        },
      };
      state = appendAudit(
        state,
        'Calendar & Scheduling Agent',
        'Saved confirmed schedule',
        `Added ${newEvents.length} user-approved events for ${proposal.targetDate}.`
      );

      const saved = saveClarityState(state);
      return { conflict: false as const, saved, addedCount: newEvents.length };
    });

    if (outcome.conflict) {
      res.status(409).json({
        error: 'Schedule conflict detected before saving.',
        conflicts: outcome.conflicts,
      });
      return;
    }

    res.json({ state: outcome.saved, addedCount: outcome.addedCount });
  });

  app.post('/api/decisions/analyze', aiRateLimiter, async (req, res) => {
    const { title, context } = req.body as { title?: string; context?: string };
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Please enter a decision or dilemma title.' });
      return;
    }
    try {
      const { saved, analysis } = await withStateLock(async () => {
        let state = loadClarityState();
        const result = await runDecisionIntelligenceAgent(title.trim(), String(context || ''), state);
        const earnedXp = state.settings.gamificationEnabled ? calculateTaskXp('high', 45) : 0;
        state = {
          ...state,
          decisions: [result, ...state.decisions],
          gamification: {
            ...state.gamification,
            xp: state.gamification.xp + earnedXp,
          },
        };
        state = appendAudit(state, 'Decision Intelligence Agent', 'Analyzed decision', result.title);
        const persisted = saveClarityState(state);
        return { saved: persisted, analysis: result };
      });
      res.json({ state: saved, analysis });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to analyze decision.';
      res.status(resolveAiErrorStatus(err)).json({ error: msg, aiConfigured: isGeminiConfigured() });
    }
  });

  app.post('/api/agents/:agentId/run', aiRateLimiter, async (req, res) => {
    const agentId = req.params.agentId as AgentId;
    const { input } = req.body as { input?: string };
    const validAgents: AgentId[] = [
      'decision',
      'productivity',
      'calendar',
      'stress',
      'learning',
      'relationship',
      'digital',
    ];
    if (!validAgents.includes(agentId)) {
      res.status(400).json({ error: 'Unknown specialized agent.' });
      return;
    }
    if (!input || typeof input !== 'string' || !input.trim()) {
      res.status(400).json({ error: 'Please enter a request or situation for this agent.' });
      return;
    }
    try {
      const { saved, result } = await withStateLock(async () => {
        let state = loadClarityState();
        const agentResult = await runSpecializedAgent(agentId, input.trim(), state);
        state = appendAudit(state, `${agentId} agent`, 'Executed agent analysis', agentResult.headline);
        const persisted = saveClarityState(state);
        return { saved: persisted, result: agentResult };
      });
      res.json({ state: saved, result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Agent request failed.';
      res.status(resolveAiErrorStatus(err)).json({ error: msg, aiConfigured: isGeminiConfigured() });
    }
  });

  app.post('/api/briefing/refresh', aiRateLimiter, async (_req, res) => {
    try {
      const { saved, briefing } = await withStateLock(async () => {
        let state = loadClarityState();
        const nextBriefing = await generateLiveDailyBriefing(state);
        state = { ...state, dailyBriefing: nextBriefing };
        state = appendAudit(state, 'CLARITY CORE', 'Refreshed daily briefing', nextBriefing.headline);
        const persisted = saveClarityState(state);
        return { saved: persisted, briefing: nextBriefing };
      });
      res.json({ state: saved, briefing });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not refresh briefing.';
      res.status(resolveAiErrorStatus(err)).json({ error: msg, aiConfigured: isGeminiConfigured() });
    }
  });

  // Centralized API error handler (e.g., malformed JSON request bodies)
  app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Internal server error.';
    res.status(500).json({ error: msg });
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CLARITY server listening on http://localhost:${PORT}`);
  });
}

startServer();

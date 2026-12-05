import { GoogleGenAI, ThinkingLevel, Type, type FunctionDeclaration, type GenerateContentParameters } from '@google/genai';
import type {
  AgentId,
  AgentToolExecution,
  CalendarCategory,
  ChatMessage,
  ClarityAppState,
  DecisionAnalysis,
  GoalDomain,
  Priority,
  ProposedAction,
  ScheduleProposal,
} from '../types/clarity';
import { buildProposedSchedule, resolveTargetDate } from '../utils/scheduling';
import { analyzeWorkloadAndEnergy } from '../utils/intelligence';
import { appendAudit } from './clarityStore';

const MODEL_NAME = process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen';

export class GeminiOutputParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiOutputParseError';
  }
}

/**
 * Strips optional markdown code fences and parses structured JSON from Gemini without crashing on malformed text.
 */
function parseStructuredJson<T>(rawText: string | undefined, contextLabel: string): T {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    throw new GeminiOutputParseError(`Gemini returned an empty response for ${contextLabel}.`);
  }
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(unfenced) as T;
  } catch {
    throw new GeminiOutputParseError(`Gemini returned malformed JSON for ${contextLabel}. Please retry.`);
  }
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGeminiConfigured(): boolean {
  return getGeminiClient() !== null;
}

const clarityToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'propose_schedule',
    description:
      'Invoke the Calendar & Scheduling Agent to convert a natural-language time planning request into non-overlapping calendar proposals for user confirmation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        requestText: {
          type: Type.STRING,
          description: 'Natural language scheduling request, e.g., "two hours of studying, one hour for my project, and time for exercise tomorrow".',
        },
        targetDate: {
          type: Type.STRING,
          description: 'Optional YYYY-MM-DD date.',
        },
      },
      required: ['requestText'],
    },
  },
  {
    name: 'create_task',
    description: 'Invoke the Productivity Agent to add a prioritized task to the user task list.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Concise actionable task title.' },
        priority: { type: Type.STRING, description: 'One of: low, medium, high, critical.' },
        dueDate: { type: Type.STRING, description: 'Due date in YYYY-MM-DD format.' },
        estimatedMinutes: { type: Type.NUMBER, description: 'Estimated duration in minutes.' },
        category: { type: Type.STRING, description: 'One of: focus, study, work, personal, health, break, meeting.' },
      },
      required: ['title', 'priority'],
    },
  },
  {
    name: 'log_energy_stress',
    description: 'Invoke the Stress & Energy Agent to record the user energy and stress levels and evaluate recovery balance.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        energyLevel: { type: Type.NUMBER, description: 'Energy from 1 to 10.' },
        stressLevel: { type: Type.NUMBER, description: 'Stress from 1 to 10.' },
        note: { type: Type.STRING, description: 'Brief context note.' },
      },
      required: ['energyLevel', 'stressLevel'],
    },
  },
  {
    name: 'create_goal_plan',
    description: 'Invoke the Life Management & Productivity Agents to create a structured personal goal with milestones.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Goal title.' },
        domain: {
          type: Type.STRING,
          description:
            'One of: Education, Career, Financial planning, Personal development, Health and wellness, Relationships, Creative projects, Daily responsibilities.',
        },
        description: { type: Type.STRING, description: 'Goal description.' },
        milestones: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: '2 to 4 concrete milestones.',
        },
      },
      required: ['title', 'domain', 'description', 'milestones'],
    },
  },
  {
    name: 'remember_preference',
    description: 'Store a user-requested preference or routine in CLARITY AI Memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        key: { type: Type.STRING, description: 'Short label for the preference.' },
        value: { type: Type.STRING, description: 'The preference detail to remember.' },
        category: {
          type: Type.STRING,
          description: 'One of: Working Hours, Goal, Routine, Preference, Project, Communication.',
        },
      },
      required: ['key', 'value'],
    },
  },
];

function buildSystemContextSummary(state: ClarityAppState): string {
  const today = new Date().toISOString().slice(0, 10);
  const workload = analyzeWorkloadAndEnergy(state.events, state.tasks, state.energyLogs, today);
  const allOpenTasks = state.tasks.filter((t) => t.status !== 'done');
  const openTasks = allOpenTasks.slice(0, 12);
  const upcomingEvents = state.events.slice(0, 15);
  const activeMemories = state.memories.slice(0, 20);

  return `You are CLARITY CORE, the central personal intelligence operating system coordinating 7 specialized agents:
1. Decision Intelligence Agent
2. Productivity Agent
3. Calendar & Scheduling Agent
4. Stress & Energy Agent
5. Learning Agent
6. Relationship & Communication Agent
7. Digital Environment Agent

Current Date: ${today}
User: ${state.profile.name} (${state.profile.role})
Preferred Working Hours: ${state.profile.preferredWorkingHours.start} – ${state.profile.preferredWorkingHours.end}
Communication Style: ${state.profile.communicationStyle}
Interface Mode: ${state.settings.interfaceMode}
Workload Status Today: ${workload.statusLabel} (${workload.scheduledHoursLabel} scheduled, avg energy ${workload.averageEnergy}/10, avg stress ${workload.averageStress}/10)

User-Approved Memories (${activeMemories.length}/${state.memories.length}):
${activeMemories.map((m) => `- [${m.category}] ${m.key}: ${m.value}`).join('\n')}

Open Priority Tasks (${openTasks.length}/${allOpenTasks.length}):
${openTasks.map((t) => `- [${t.priority}] ${t.title} (due ${t.dueDate}, ${t.estimatedMinutes}m)`).join('\n')}

Existing Calendar Events (${upcomingEvents.length}/${state.events.length}):
${upcomingEvents.map((e) => `- ${e.date} ${e.startTime}-${e.endTime}: ${e.title} (${e.category})`).join('\n')}

Rules:
- Be respectful, calm, clear, and explain WHY you recommend an action.
- Never make medical diagnoses; frame stress/energy guidance as practical workload pacing and recovery habits.
- When scheduling changes, tasks, or goal plans are requested, call the corresponding tool so the user reviews and confirms before saving.
- Distinguish facts, assumptions, predictions, and recommendations when analyzing decisions.`;
}

/**
 * Selects up to maxTurns recent chat messages while enforcing a character budget (~4 chars/token).
 */
export function selectRecentChatContext(
  chatHistory: ChatMessage[],
  maxTurns = 12,
  maxCharBudget = 8000
): Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> {
  const candidates = chatHistory.slice(-maxTurns);
  const selected: ChatMessage[] = [];
  let usedChars = 0;

  for (let i = candidates.length - 1; i >= 0; i--) {
    const msg = candidates[i];
    const len = msg.content.length;
    if (selected.length > 0 && usedChars + len > maxCharBudget) {
      break;
    }
    selected.unshift(msg);
    usedChars += len;
  }

  return selected.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
}

function normalizePriority(val: unknown): Priority {
  const s = String(val || 'medium').toLowerCase();
  if (s === 'low' || s === 'medium' || s === 'high' || s === 'critical') return s;
  return 'medium';
}

function normalizeCategory(val: unknown): CalendarCategory {
  const s = String(val || 'focus').toLowerCase();
  if (['focus', 'study', 'work', 'personal', 'health', 'break', 'meeting'].includes(s)) {
    return s as CalendarCategory;
  }
  return 'focus';
}

function normalizeDomain(val: unknown): GoalDomain {
  const valid: GoalDomain[] = [
    'Education',
    'Career',
    'Financial planning',
    'Personal development',
    'Health and wellness',
    'Relationships',
    'Creative projects',
    'Daily responsibilities',
  ];
  const match = valid.find((d) => d.toLowerCase() === String(val || '').toLowerCase());
  return match ?? 'Personal development';
}

export interface GeminiModelChunk {
  text?: string;
  functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
  candidates?: Array<{ content?: unknown }>;
}

export interface GeminiClientLike {
  models: {
    generateContent: (params: GenerateContentParameters) => Promise<GeminiModelChunk>;
    generateContentStream?: (params: GenerateContentParameters) => Promise<AsyncIterable<GeminiModelChunk>>;
  };
}

export interface RunClarityCoreChatOptions {
  aiClient?: GeminiClientLike;
  onTextDelta?: (delta: string) => void;
  onToolExecutions?: (executions: AgentToolExecution[]) => void;
}

export async function runClarityCoreChat(
  userMessage: string,
  currentState: ClarityAppState,
  options: RunClarityCoreChatOptions = {}
): Promise<{
  state: ClarityAppState;
  assistantMessage: ChatMessage;
  aiConfigured: boolean;
}> {
  const ai = options.aiClient ?? getGeminiClient();
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }

  let workingState = { ...currentState };
  const toolExecutions: AgentToolExecution[] = [];
  const proposedActions: ProposedAction[] = [];
  let attachedProposal: ScheduleProposal | undefined;

  const recentTurns = selectRecentChatContext(currentState.chatHistory);

  const runTurn = async (
    params: GenerateContentParameters,
    streamTokens: boolean
  ): Promise<{
    text: string;
    functionCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }>;
    candidateContent?: unknown;
  }> => {
    if (streamTokens && ai.models.generateContentStream) {
      const stream = await ai.models.generateContentStream(params);
      let fullText = '';
      const collectedCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> = [];
      const candidateParts: Array<Record<string, unknown>> = [];

      for await (const chunk of stream) {
        if (chunk.functionCalls?.length) {
          collectedCalls.push(...chunk.functionCalls);
        }
        const content = chunk.candidates?.[0]?.content as
          | { parts?: Array<Record<string, unknown>> }
          | undefined;
        if (content?.parts?.length) {
          for (const part of content.parts) {
            const isEmptyText =
              typeof part.text === 'string' &&
              part.text === '' &&
              !part.functionCall &&
              !part.thoughtSignature;
            if (!isEmptyText) {
              candidateParts.push(part);
            }
          }
        }
        const chunkText =
          content?.parts
            ?.filter((p) => typeof p.text === 'string' && p.text.length > 0 && !p.thought)
            .map((p) => String(p.text))
            .join('') ??
          (!chunk.functionCalls?.length ? (chunk.text ?? '') : '');
        if (chunkText) {
          fullText += chunkText;
          if (collectedCalls.length === 0) {
            options.onTextDelta?.(chunkText);
          }
        }
      }
      return {
        text: fullText,
        functionCalls: collectedCalls,
        candidateContent: candidateParts.length > 0 ? { role: 'model', parts: candidateParts } : undefined,
      };
    }

    const res = await ai.models.generateContent(params);
    const text = res.text ?? '';
    if (streamTokens && text && !(res.functionCalls && res.functionCalls.length > 0)) {
      options.onTextDelta?.(text);
    }
    return {
      text,
      functionCalls: res.functionCalls ?? [],
      candidateContent: res.candidates?.[0]?.content,
    };
  };

  const firstTurn = await runTurn(
    {
      model: MODEL_NAME,
      contents: [...recentTurns, { role: 'user', parts: [{ text: userMessage }] }],
      config: {
        systemInstruction: buildSystemContextSummary(workingState),
        tools: [{ functionDeclarations: clarityToolDeclarations }],
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    },
    Boolean(options.onTextDelta)
  );

  const functionCalls = firstTurn.functionCalls;
  const functionResponses: Array<{
    id?: string;
    name: string;
    response: Record<string, unknown>;
  }> = [];

  for (const call of functionCalls) {
    const callStarted = Date.now();
    const callName = call.name || '';
    const args = (call.args ?? {}) as Record<string, unknown>;

    if (callName === 'propose_schedule') {
      const reqText = String(args.requestText || userMessage);
      const requestedDate =
        typeof args.targetDate === 'string' && ISO_DATE_RE.test(args.targetDate.trim())
          ? args.targetDate.trim()
          : undefined;
      const startHour = Number(workingState.profile.preferredWorkingHours.start.split(':')[0] || 8);
      const endHour = Number(workingState.profile.preferredWorkingHours.end.split(':')[0] || 20);
      const proposal = buildProposedSchedule(
        reqText,
        today,
        workingState.events,
        { workStartHour: startHour, workEndHour: Math.max(startHour + 4, endHour) },
        requestedDate
      );
      attachedProposal = proposal;
      toolExecutions.push({
        agentId: 'calendar',
        agentName: 'Calendar & Scheduling Agent',
        toolName: 'propose_schedule',
        summary: `Prepared ${proposal.proposedEvents.length} conflict-checked blocks for ${proposal.targetDate} (awaiting confirmation).`,
        timestamp: nowIso,
        status: 'awaiting_confirmation',
        durationMs: Date.now() - callStarted,
        inputPreview: reqText.slice(0, 80),
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { status: 'pending_confirmation', proposal },
      });
    } else if (callName === 'create_task') {
      const title = String(args.title || 'New Task').trim() || 'New Task';
      const priority = normalizePriority(args.priority);
      const rawDue = typeof args.dueDate === 'string' ? args.dueDate.trim() : '';
      const dueDate = ISO_DATE_RE.test(rawDue) ? rawDue : today;
      const rawMinutes = Number(args.estimatedMinutes);
      const estimatedMinutes = Number.isFinite(rawMinutes)
        ? Math.max(10, Math.min(480, Math.round(rawMinutes)))
        : 45;
      const category = normalizeCategory(args.category);
      const action: ProposedAction = {
        id: `act_task_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'create_task',
        status: 'pending',
        summary: `Create task "${title}" (${priority} priority, due ${dueDate}, ${estimatedMinutes}m)`,
        task: {
          title,
          priority,
          dueDate,
          estimatedMinutes,
          category,
        },
      };
      proposedActions.push(action);
      toolExecutions.push({
        agentId: 'productivity',
        agentName: 'Productivity Agent',
        toolName: 'create_task',
        summary: `Staged task "${title}" (${priority} priority, ${estimatedMinutes}m) for confirmation.`,
        timestamp: nowIso,
        status: 'awaiting_confirmation',
        durationMs: Date.now() - callStarted,
        inputPreview: title.slice(0, 80),
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { status: 'pending_confirmation', proposedTask: action.task },
      });
    } else if (callName === 'log_energy_stress') {
      const energyLevel = Math.max(1, Math.min(10, Math.round(Number(args.energyLevel || 6))));
      const stressLevel = Math.max(1, Math.min(10, Math.round(Number(args.stressLevel || 5))));
      const note = String(args.note || 'Logged via CLARITY CORE');
      const entry = {
        id: `en_${Date.now()}`,
        timestamp: nowIso,
        energyLevel,
        stressLevel,
        focusClarity: Math.max(1, Math.min(10, Math.round((energyLevel + (10 - stressLevel)) / 2))),
        note,
      };
      workingState = {
        ...workingState,
        energyLogs: [entry, ...workingState.energyLogs],
      };
      const assessment = analyzeWorkloadAndEnergy(workingState.events, workingState.tasks, workingState.energyLogs, today);
      workingState = appendAudit(
        workingState,
        'Stress & Energy Agent',
        'Logged energy & stress',
        `Energy ${energyLevel}/10, Stress ${stressLevel}/10 (${assessment.statusLabel})`
      );
      toolExecutions.push({
        agentId: 'stress',
        agentName: 'Stress & Energy Agent',
        toolName: 'log_energy_stress',
        summary: `Recorded Energy ${energyLevel}/10 · Stress ${stressLevel}/10 (${assessment.statusLabel}).`,
        timestamp: nowIso,
        status: 'executed',
        durationMs: Date.now() - callStarted,
        inputPreview: `E:${energyLevel} S:${stressLevel}`,
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { entry, assessment },
      });
    } else if (callName === 'create_goal_plan') {
      const title = String(args.title || 'Personal Goal').trim() || 'Personal Goal';
      const domain = normalizeDomain(args.domain);
      const description = String(args.description || '').trim();
      const parsedMilestones = Array.isArray(args.milestones)
        ? args.milestones.map((m) => String(m).trim()).filter(Boolean)
        : [];
      const milestoneTitles = parsedMilestones.length > 0 ? parsedMilestones : ['Define initial step'];
      const targetDate = resolveTargetDate('next week', today);
      const action: ProposedAction = {
        id: `act_goal_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        kind: 'create_goal_plan',
        status: 'pending',
        summary: `Create goal "${title}" in ${domain} with ${milestoneTitles.length} milestones`,
        goal: {
          title,
          domain,
          description,
          targetDate,
          priority: 'high',
          milestones: milestoneTitles.map((m, idx) => ({
            id: `ms_${Date.now()}_${idx}`,
            title: m,
            completed: false,
            dueDate: targetDate,
          })),
          aiRecommendations: ['Break milestone 1 into a 45-minute scheduled block this week.'],
        },
      };
      proposedActions.push(action);
      toolExecutions.push({
        agentId: 'productivity',
        agentName: 'Productivity Agent',
        toolName: 'create_goal_plan',
        summary: `Staged goal "${title}" in ${domain} (${milestoneTitles.length} milestones) for confirmation.`,
        timestamp: nowIso,
        status: 'awaiting_confirmation',
        durationMs: Date.now() - callStarted,
        inputPreview: title.slice(0, 80),
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { status: 'pending_confirmation', proposedGoal: action.goal },
      });
    } else if (callName === 'remember_preference') {
      const key = String(args.key || 'Preference').trim() || 'Preference';
      const value = String(args.value || '').trim();
      if (!value) {
        toolExecutions.push({
          agentId: 'digital',
          agentName: 'CLARITY Memory',
          toolName: 'remember_preference',
          summary: `Skipped empty preference "${key}".`,
          timestamp: nowIso,
          status: 'blocked',
          durationMs: Date.now() - callStarted,
        });
        functionResponses.push({
          id: call.id,
          name: callName,
          response: { skipped: true, reason: 'Preference value was empty.' },
        });
        continue;
      }
      const category = (['Working Hours', 'Goal', 'Routine', 'Preference', 'Project', 'Communication'].includes(
        String(args.category)
      )
        ? String(args.category)
        : 'Preference') as ClarityAppState['memories'][number]['category'];
      const mem = {
        id: `mem_${Date.now()}`,
        category,
        key,
        value,
        approvedAt: nowIso,
        source: 'CLARITY CORE conversation',
      };
      workingState = {
        ...workingState,
        memories: [mem, ...workingState.memories],
      };
      workingState = appendAudit(workingState, 'AI Memory', 'Saved user preference', `${key}: ${value}`);
      toolExecutions.push({
        agentId: 'digital',
        agentName: 'CLARITY Memory',
        toolName: 'remember_preference',
        summary: `Saved "${key}" to personal AI memory.`,
        timestamp: nowIso,
        status: 'executed',
        durationMs: Date.now() - callStarted,
        inputPreview: key.slice(0, 80),
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { saved: mem },
      });
    } else if (callName) {
      toolExecutions.push({
        agentId: 'digital',
        agentName: 'CLARITY CORE Guard',
        toolName: callName,
        summary: `Blocked unrecognized tool "${callName}".`,
        timestamp: nowIso,
        status: 'blocked',
        durationMs: Date.now() - callStarted,
      });
      functionResponses.push({
        id: call.id,
        name: callName,
        response: { error: `Tool "${callName}" is not permitted.` },
      });
    }
  }

  if (toolExecutions.length > 0) {
    options.onToolExecutions?.(toolExecutions);
  }

  let finalText = firstTurn.text;
  if (functionCalls.length > 0 && firstTurn.candidateContent) {
    const secondTurn = await runTurn(
      {
        model: MODEL_NAME,
        contents: [
          ...recentTurns,
          { role: 'user', parts: [{ text: userMessage }] },
          firstTurn.candidateContent,
          {
            role: 'user',
            parts: functionResponses.map((fr) => ({
              functionResponse: {
                id: fr.id,
                name: fr.name,
                response: fr.response,
              },
            })),
          },
        ],
        config: {
          systemInstruction: buildSystemContextSummary(workingState),
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      },
      Boolean(options.onTextDelta)
    );
    finalText = secondTurn.text || finalText;
  }

  const userMsg: ChatMessage = {
    id: `msg_u_${Date.now()}`,
    role: 'user',
    content: userMessage,
    timestamp: nowIso,
  };

  const assistantMessage: ChatMessage = {
    id: `msg_a_${Date.now() + 1}`,
    role: 'assistant',
    content: finalText.trim() || 'Action completed. Review the updated panels in your workspace.',
    timestamp: nowIso,
    reasoning:
      toolExecutions.length > 0
        ? `Coordinated ${toolExecutions.map((t) => t.agentName).join(', ')} based on your live state.`
        : 'Synthesized personal context, schedule, and priorities directly.',
    toolExecutions,
    proposedSchedule: attachedProposal,
    proposedActions: proposedActions.length > 0 ? proposedActions : undefined,
  };

  workingState = {
    ...workingState,
    chatHistory: [...workingState.chatHistory, userMsg, assistantMessage].slice(-40),
  };

  return {
    state: workingState,
    assistantMessage,
    aiConfigured: true,
  };
}

export async function runDecisionIntelligenceAgent(
  title: string,
  context: string,
  state: ClarityAppState,
  aiClient?: GeminiClientLike
): Promise<DecisionAnalysis> {
  const ai = aiClient ?? getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `Analyze this decision thoughtfully for ${state.profile.name}:
Decision Title: ${title}
Additional Context: ${context || 'Evaluate options, trade-offs, short/long-term impacts, and uncertainty.'}

Strictly distinguish between verified facts from the prompt, assumptions made, predictions, and actionable recommendations.`,
    config: {
      systemInstruction:
        'You are the Decision Intelligence Agent inside CLARITY. Output rigorous, balanced, transparent decision structures. Always leave final agency to the user.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          problemDefinition: { type: Type.STRING },
          facts: { type: Type.ARRAY, items: { type: Type.STRING } },
          assumptions: { type: Type.ARRAY, items: { type: Type.STRING } },
          predictions: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          missingInformation: { type: Type.ARRAY, items: { type: Type.STRING } },
          uncertaintyNotes: { type: Type.STRING },
          options: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                pros: { type: Type.ARRAY, items: { type: Type.STRING } },
                cons: { type: Type.ARRAY, items: { type: Type.STRING } },
                risks: { type: Type.ARRAY, items: { type: Type.STRING } },
                opportunities: { type: Type.ARRAY, items: { type: Type.STRING } },
                shortTermConsequences: { type: Type.STRING },
                longTermConsequences: { type: Type.STRING },
                confidenceScore: { type: Type.NUMBER },
                estimatedEffort: { type: Type.STRING },
              },
              required: [
                'name',
                'pros',
                'cons',
                'risks',
                'opportunities',
                'shortTermConsequences',
                'longTermConsequences',
                'confidenceScore',
                'estimatedEffort',
              ],
            },
          },
        },
        required: [
          'problemDefinition',
          'facts',
          'assumptions',
          'predictions',
          'recommendations',
          'missingInformation',
          'uncertaintyNotes',
          'options',
        ],
      },
    },
  });

  const raw = parseStructuredJson<
    Partial<Omit<DecisionAnalysis, 'id' | 'title' | 'createdAt' | 'options'>> & {
      options?: Array<Omit<DecisionAnalysis['options'][number], 'id'>>;
    }
  >(response.text, 'decision analysis');

  return {
    id: `dec_${Date.now()}`,
    title,
    createdAt: new Date().toISOString(),
    problemDefinition: raw.problemDefinition || title,
    facts: Array.isArray(raw.facts) ? raw.facts : [],
    assumptions: Array.isArray(raw.assumptions) ? raw.assumptions : [],
    predictions: Array.isArray(raw.predictions) ? raw.predictions : [],
    recommendations: Array.isArray(raw.recommendations) ? raw.recommendations : [],
    missingInformation: Array.isArray(raw.missingInformation) ? raw.missingInformation : [],
    uncertaintyNotes: raw.uncertaintyNotes ?? '',
    options: (Array.isArray(raw.options) ? raw.options : []).map((opt, idx) => ({
      ...opt,
      id: `opt_${Date.now()}_${idx}`,
      pros: Array.isArray(opt.pros) ? opt.pros : [],
      cons: Array.isArray(opt.cons) ? opt.cons : [],
      risks: Array.isArray(opt.risks) ? opt.risks : [],
      opportunities: Array.isArray(opt.opportunities) ? opt.opportunities : [],
      confidenceScore: Math.max(10, Math.min(99, Math.round(Number(opt.confidenceScore || 70)))),
      estimatedEffort:
        opt.estimatedEffort === 'Low' || opt.estimatedEffort === 'High' ? opt.estimatedEffort : 'Moderate',
    })),
  };
}

export async function runSpecializedAgent(
  agentId: AgentId,
  input: string,
  state: ClarityAppState,
  aiClient?: GeminiClientLike
): Promise<{
  agentId: AgentId;
  headline: string;
  guidance: string[];
  structuredActions: Array<{ label: string; detail: string }>;
  cautionNote?: string;
}> {
  const ai = aiClient ?? getGeminiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }

  const agentRoles: Record<AgentId, string> = {
    decision: 'Decision Intelligence Agent: break down choices, compare risks/opportunities, identify missing info.',
    productivity: 'Productivity Agent: decompose projects into realistic tasks, prioritize deadlines, detect overload.',
    calendar: 'Calendar & Scheduling Agent: find optimal work windows, protect breaks, avoid overbooking.',
    stress:
      'Stress & Energy Agent: review workload patterns, suggest non-medical recovery pauses and pacing. Never make medical diagnoses.',
    learning: 'Learning Agent: design study plans, active recall quizzes, and spaced revision schedules.',
    relationship:
      'Relationship & Communication Agent: clarify communication dynamics, surface boundary opportunities, draft respectful phrasing.',
    digital:
      'Digital Environment Agent: evaluate screen habits, reduce context-switching distractions, propose healthier digital routines.',
  };

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `User context: ${buildSystemContextSummary(state)}\n\nUser request for ${agentId} agent: ${input}`,
    config: {
      systemInstruction: `You are the ${agentRoles[agentId]} Respond in clear, respectful, structured JSON.`,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          headline: { type: Type.STRING },
          guidance: { type: Type.ARRAY, items: { type: Type.STRING } },
          structuredActions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                label: { type: Type.STRING },
                detail: { type: Type.STRING },
              },
              required: ['label', 'detail'],
            },
          },
          cautionNote: { type: Type.STRING },
        },
        required: ['headline', 'guidance', 'structuredActions'],
      },
    },
  });

  const parsed = parseStructuredJson<{
    headline?: string;
    guidance?: string[];
    structuredActions?: Array<{ label: string; detail: string }>;
    cautionNote?: string;
  }>(response.text, `${agentId} agent`);

  return {
    agentId,
    headline: parsed.headline || 'Analysis complete',
    guidance: Array.isArray(parsed.guidance) ? parsed.guidance : [],
    structuredActions: Array.isArray(parsed.structuredActions) ? parsed.structuredActions : [],
    cautionNote: parsed.cautionNote,
  };
}

export async function generateLiveDailyBriefing(
  state: ClarityAppState,
  aiClient?: GeminiClientLike
): Promise<ClarityAppState['dailyBriefing']> {
  const ai = aiClient ?? getGeminiClient();
  const today = new Date().toISOString().slice(0, 10);
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `Generate a concise morning/evening intelligence briefing based on:\n${buildSystemContextSummary(state)}`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          headline: { type: Type.STRING },
          summary: { type: Type.STRING },
          focusRecommendation: { type: Type.STRING },
        },
        required: ['headline', 'summary', 'focusRecommendation'],
      },
    },
  });

  const parsed = parseStructuredJson<{
    headline?: string;
    summary?: string;
    focusRecommendation?: string;
  }>(response.text, 'daily briefing');

  return {
    date: today,
    headline: parsed.headline || 'Daily intelligence briefing updated.',
    summary: parsed.summary || 'Review today’s active priorities and protect focus blocks.',
    focusRecommendation: parsed.focusRecommendation || 'Start with your highest-priority unblocked task.',
    generatedBy: 'gemini',
  };
}

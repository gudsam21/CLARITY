import type {
  CalendarCategory,
  ClarityAppState,
  Priority,
  ScheduleProposal,
} from '../types/clarity';
import { timeToMinutes } from '../utils/scheduling';

const VALID_CATEGORIES: CalendarCategory[] = [
  'focus',
  'study',
  'work',
  'personal',
  'health',
  'break',
  'meeting',
];

const VALID_PRIORITIES: Priority[] = ['low', 'medium', 'high', 'critical'];

export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates that a PUT /api/state payload preserves required CLARITY state invariants.
 */
export function validateClarityStatePayload(body: unknown): {
  valid: true;
  state: ClarityAppState;
} | {
  valid: false;
  error: string;
} {
  if (!isPlainObject(body)) {
    return { valid: false, error: 'State payload must be a JSON object.' };
  }

  if (!isPlainObject(body.profile) || typeof body.profile.name !== 'string') {
    return { valid: false, error: 'Invalid CLARITY profile in state payload.' };
  }

  if (!isPlainObject(body.settings)) {
    return { valid: false, error: 'Invalid settings object in state payload.' };
  }

  if (!isPlainObject(body.gamification) || typeof body.gamification.xp !== 'number') {
    return { valid: false, error: 'Invalid gamification object in state payload.' };
  }

  const requiredArrays: Array<keyof ClarityAppState> = [
    'memories',
    'tasks',
    'projects',
    'events',
    'goals',
    'decisions',
    'energyLogs',
    'notifications',
    'auditLog',
    'chatHistory',
  ];

  for (const key of requiredArrays) {
    if (!Array.isArray(body[key])) {
      return { valid: false, error: `Invalid CLARITY state payload: "${key}" must be an array.` };
    }
  }

  return { valid: true, state: body as unknown as ClarityAppState };
}

/**
 * Validates a schedule proposal before conflict detection and persistence.
 */
export function validateScheduleProposalPayload(proposal: unknown): {
  valid: true;
  proposal: ScheduleProposal;
} | {
  valid: false;
  error: string;
} {
  if (!isPlainObject(proposal) || !Array.isArray(proposal.proposedEvents) || proposal.proposedEvents.length === 0) {
    return { valid: false, error: 'No proposed events provided to save.' };
  }

  for (let i = 0; i < proposal.proposedEvents.length; i++) {
    const ev = proposal.proposedEvents[i];
    if (!isPlainObject(ev)) {
      return { valid: false, error: `Proposed event at index ${i} is invalid.` };
    }
    if (typeof ev.title !== 'string' || !ev.title.trim()) {
      return { valid: false, error: `Proposed event #${i + 1} is missing a title.` };
    }
    if (typeof ev.date !== 'string' || !ISO_DATE_RE.test(ev.date)) {
      return { valid: false, error: `Proposed event "${ev.title}" has an invalid date (expected YYYY-MM-DD).` };
    }
    if (
      typeof ev.startTime !== 'string' ||
      typeof ev.endTime !== 'string' ||
      !TIME_HHMM_RE.test(ev.startTime) ||
      !TIME_HHMM_RE.test(ev.endTime)
    ) {
      return { valid: false, error: `Proposed event "${ev.title}" has invalid start/end times (expected HH:mm).` };
    }
    if (timeToMinutes(ev.endTime) <= timeToMinutes(ev.startTime)) {
      return { valid: false, error: `Proposed event "${ev.title}" ends before or at its start time.` };
    }
    if (typeof ev.category !== 'string' || !VALID_CATEGORIES.includes(ev.category as CalendarCategory)) {
      return { valid: false, error: `Proposed event "${ev.title}" has an unsupported category.` };
    }
    if (typeof ev.priority !== 'string' || !VALID_PRIORITIES.includes(ev.priority as Priority)) {
      return { valid: false, error: `Proposed event "${ev.title}" has an unsupported priority.` };
    }
  }

  return { valid: true, proposal: proposal as unknown as ScheduleProposal };
}

import type { CalendarEvent, ClarityAppState, EnergyStressLog, NavSection, TaskItem } from '../types/clarity';
import { addDaysISO, expandEventsForRange, timeToMinutes } from './scheduling';

export interface WorkloadAssessment {
  scheduledMinutes: number;
  scheduledHoursLabel: string;
  openTasksCount: number;
  criticalTasksCount: number;
  averageEnergy: number;
  averageStress: number;
  overloaded: boolean;
  statusLabel: 'Balanced' | 'Elevated Load' | 'Recovery Recommended';
  recommendation: string;
}

export function analyzeWorkloadAndEnergy(
  events: CalendarEvent[],
  tasks: TaskItem[],
  energyLogs: EnergyStressLog[],
  targetDate: string
): WorkloadAssessment {
  const dayEvents = events.filter((e) => e.date === targetDate && e.category !== 'break');
  const scheduledMinutes = dayEvents.reduce((acc, ev) => {
    const dur = Math.max(0, timeToMinutes(ev.endTime) - timeToMinutes(ev.startTime));
    return acc + dur;
  }, 0);

  const openTasks = tasks.filter((t) => t.status !== 'done');
  const criticalTasksCount = openTasks.filter((t) => t.priority === 'critical' || t.priority === 'high').length;

  const recentLogs = energyLogs.slice(0, 5);
  const averageEnergy =
    recentLogs.length > 0
      ? Number((recentLogs.reduce((s, l) => s + l.energyLevel, 0) / recentLogs.length).toFixed(1))
      : 7.0;
  const averageStress =
    recentLogs.length > 0
      ? Number((recentLogs.reduce((s, l) => s + l.stressLevel, 0) / recentLogs.length).toFixed(1))
      : 4.0;

  const overloaded = scheduledMinutes > 420 || (averageStress >= 7 && openTasks.length >= 5) || criticalTasksCount >= 5;

  let statusLabel: WorkloadAssessment['statusLabel'] = 'Balanced';
  let recommendation = 'Your commitments and recovery buffers are well calibrated for steady focus.';

  if (overloaded && averageStress >= 6.5) {
    statusLabel = 'Recovery Recommended';
    recommendation =
      'Scheduled density and recent stress signals are elevated. Consider moving one low-urgency block and adding a 20-minute non-screen recovery pause.';
  } else if (overloaded || scheduledMinutes > 360) {
    statusLabel = 'Elevated Load';
    recommendation =
      'Your calendar carries substantial commitment density today. Protect transition buffers between focus sessions.';
  }

  const hours = Math.floor(scheduledMinutes / 60);
  const mins = scheduledMinutes % 60;
  const scheduledHoursLabel = mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;

  return {
    scheduledMinutes,
    scheduledHoursLabel,
    openTasksCount: openTasks.length,
    criticalTasksCount,
    averageEnergy,
    averageStress,
    overloaded,
    statusLabel,
    recommendation,
  };
}

export interface IntelligenceNode {
  id: string;
  label: string;
  kind: 'core' | 'goal' | 'project' | 'decision' | 'learning' | 'energy' | 'schedule';
  x: number;
  y: number;
  metric: string;
  detail: string;
  targetSection?: NavSection;
}

export interface IntelligenceEdge {
  from: string;
  to: string;
  weight: number;
  relation: string;
}

function truncateLabel(text: string, maxLen = 22): string {
  const clean = text.trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function distributeLinear(count: number, minCoord: number, maxCoord: number): number[] {
  if (count <= 0) return [];
  if (count === 1) return [Math.round((minCoord + maxCoord) / 2)];
  const step = (maxCoord - minCoord) / (count - 1);
  return Array.from({ length: count }, (_, idx) => Math.round(minCoord + idx * step));
}

function resolveNodeCollisions(nodes: IntelligenceNode[], width: number, height: number): void {
  const minW = 204;
  const minH = 70;
  for (let pass = 0; pass < 12; pass++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = minW - Math.abs(dx);
        const overlapY = minH - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapY <= overlapX) {
            const push = Math.ceil(overlapY / 2) + 2;
            const dir = dy >= 0 ? 1 : -1;
            if (a.kind !== 'core') a.y = Math.max(44, Math.min(height - 44, a.y - dir * push));
            if (b.kind !== 'core') b.y = Math.max(44, Math.min(height - 44, b.y + dir * push));
          } else {
            const push = Math.ceil(overlapX / 2) + 2;
            const dir = dx >= 0 ? 1 : -1;
            if (a.kind !== 'core') a.x = Math.max(106, Math.min(width - 106, a.x - dir * push));
            if (b.kind !== 'core') b.x = Math.max(106, Math.min(width - 106, b.x + dir * push));
          }
        }
      }
    }
    if (!moved) break;
  }
}

export function buildIntelligenceMapData(state: ClarityAppState): {
  width: number;
  height: number;
  nodes: IntelligenceNode[];
  edges: IntelligenceEdge[];
} {
  const width = 1060;
  const height = 620;
  const cx = width / 2;
  const cy = height / 2;

  const openTasks = state.tasks.filter((t) => t.status !== 'done');
  const nodes: IntelligenceNode[] = [
    {
      id: 'core',
      label: 'CLARITY CORE',
      kind: 'core',
      x: cx,
      y: cy,
      metric: `${openTasks.length} Active Tasks`,
      detail: 'Central intelligence linking goals, projects, learning, decisions, schedule, and energy.',
      targetSection: 'assistant',
    },
  ];

  const edges: IntelligenceEdge[] = [];

  // Goals: left column (staggered if > 5)
  const goalYs = distributeLinear(state.goals.length, 155, 545);
  state.goals.forEach((goal, idx) => {
    const x = state.goals.length > 5 && idx % 2 === 1 ? 315 : 118;
    const gNode: IntelligenceNode = {
      id: `goal:${goal.id}`,
      label: truncateLabel(goal.title, 22),
      kind: 'goal',
      x,
      y: goalYs[idx],
      metric: `${goal.progress}% · ${goal.milestones.filter((m) => m.completed).length}/${goal.milestones.length}`,
      detail: `${goal.domain} · Target ${goal.targetDate}`,
      targetSection: 'goals',
    };
    nodes.push(gNode);
    edges.push({ from: 'core', to: gNode.id, weight: 0.85, relation: 'tracks goal' });
  });

  // Projects: top row with guaranteed >=210px horizontal spacing
  const projXs = distributeLinear(
    state.projects.length,
    state.projects.length <= 2 ? 360 : 220,
    state.projects.length <= 2 ? 700 : 840
  );
  state.projects.forEach((proj, idx) => {
    const y = state.projects.length > 3 && idx % 2 === 1 ? 132 : 56;
    const pNode: IntelligenceNode = {
      id: `project:${proj.id}`,
      label: truncateLabel(proj.title, 22),
      kind: 'project',
      x: projXs[idx],
      y,
      metric: `${proj.progress}% · ${proj.status}`,
      detail: `Due ${proj.targetDate} · ${truncateLabel(proj.summary, 48)}`,
      targetSection: 'projects',
    };
    nodes.push(pNode);
    edges.push({ from: 'core', to: pNode.id, weight: 0.85, relation: 'coordinates' });
  });

  // Decisions: upper-right column
  const decYs = distributeLinear(state.decisions.length, 170, 320);
  state.decisions.forEach((dec, idx) => {
    const dNode: IntelligenceNode = {
      id: `decision:${dec.id}`,
      label: truncateLabel(dec.title, 22),
      kind: 'decision',
      x: 938,
      y: decYs[idx],
      metric: `${dec.options.length} Options`,
      detail: dec.selectedOptionId ? 'Decision finalized' : 'Awaiting your choice',
      targetSection: 'decisions',
    };
    nodes.push(dNode);
    edges.push({ from: 'core', to: dNode.id, weight: 0.8, relation: 'evaluates' });
  });

  // Learning tracks: bottom-left / center-left row
  const learnXs = distributeLinear(
    state.learningTracks.length,
    360,
    state.learningTracks.length > 1 ? 600 : 410
  );
  const learningNodes: IntelligenceNode[] = state.learningTracks.map((track, idx) => {
    const done = track.modules.filter((m) => m.completed).length;
    return {
      id: `learning:${track.id}`,
      label: truncateLabel(track.subject, 22),
      kind: 'learning',
      x: learnXs[idx],
      y: 552,
      metric: `${done}/${track.modules.length} Modules`,
      detail: `Next revision ${track.nextRevisionDate}`,
      targetSection: 'learning',
    };
  });
  nodes.push(...learningNodes);
  for (const lNode of learningNodes) {
    edges.push({ from: 'core', to: lNode.id, weight: 0.75, relation: 'builds skill' });
  }

  // Energy & Stress: lower-right column
  const latestEnergy = state.energyLogs[0];
  nodes.push({
    id: 'energy:main',
    label: 'Energy & Stress',
    kind: 'energy',
    x: 938,
    y: 430,
    metric: latestEnergy ? `${latestEnergy.energyLevel}/10 · ${latestEnergy.stressLevel}/10` : '7/10 · 4/10',
    detail: 'Guides session duration, recovery breaks, and pacing.',
    targetSection: 'agents',
  });
  edges.push({ from: 'core', to: 'energy:main', weight: 0.9, relation: 'monitors load' });

  // Life OS Schedule: bottom-right row (well clear of Learning & Energy)
  nodes.push({
    id: 'schedule:main',
    label: 'Life OS Schedule',
    kind: 'schedule',
    x: 720,
    y: 552,
    metric: `${state.events.length} Blocks · ${state.digitalHabits.focusHoursToday}h Focus`,
    detail: 'Time-blocked focus, study, personal & recovery periods.',
    targetSection: 'calendar',
  });
  edges.push({ from: 'core', to: 'schedule:main', weight: 0.95, relation: 'allocates time' });
  edges.push({ from: 'energy:main', to: 'schedule:main', weight: 0.75, relation: 'paces recovery' });

  resolveNodeCollisions(nodes, width, height);

  // Derive cross-domain Goal <-> Project edges from linked tasks
  const linkedPairs = new Set<string>();
  for (const task of state.tasks) {
    if (task.goalId && task.projectId) {
      const pairKey = `${task.goalId}::${task.projectId}`;
      if (!linkedPairs.has(pairKey)) {
        linkedPairs.add(pairKey);
        const fromId = `goal:${task.goalId}`;
        const toId = `project:${task.projectId}`;
        if (nodes.some((n) => n.id === fromId) && nodes.some((n) => n.id === toId)) {
          edges.push({ from: fromId, to: toId, weight: 0.7, relation: 'executed by' });
        }
      }
    }
  }

  // Link Learning Tracks to Education goals when present
  const eduGoal = state.goals.find((g) => g.domain === 'Education');
  if (eduGoal) {
    for (const lNode of learningNodes) {
      edges.push({ from: `goal:${eduGoal.id}`, to: lNode.id, weight: 0.65, relation: 'advances' });
    }
  }

  return { width, height, nodes, edges };
}

/**
 * Computes deep-focus / study / work hours scheduled on targetDate (including recurring blocks).
 */
export function computeFocusHoursForDate(events: CalendarEvent[], targetDate: string): number {
  const expanded = expandEventsForRange(events, targetDate, targetDate);
  const focusMinutes = expanded
    .filter((e) => e.category === 'focus' || e.category === 'study' || e.category === 'work')
    .reduce((acc, ev) => acc + Math.max(0, timeToMinutes(ev.endTime) - timeToMinutes(ev.startTime)), 0);
  return Number((focusMinutes / 60).toFixed(1));
}

/**
 * Advances a spaced-revision date using a gentle 1 -> 3 -> 7 -> 14 day cadence.
 */
export function advanceRevisionDate(fromIsoDate: string, completedCount: number): string {
  const intervals = [1, 3, 7, 14];
  const stepDays = intervals[Math.min(intervals.length - 1, Math.max(0, completedCount - 1))];
  return addDaysISO(fromIsoDate, stepDays);
}

/**
 * Checks whether currentMinutes (0..1439) falls inside a quiet-hours window (supports overnight wraps).
 */
export function isWithinQuietHours(
  quietHours: { enabled: boolean; start: string; end: string },
  currentMinutes?: number
): boolean {
  if (!quietHours.enabled) return false;
  const now = new Date();
  const mins = currentMinutes ?? now.getHours() * 60 + now.getMinutes();
  const start = timeToMinutes(quietHours.start);
  const end = timeToMinutes(quietHours.end);
  if (start === end) return false;
  if (start < end) {
    return mins >= start && mins < end;
  }
  return mins >= start || mins < end;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialSeedState } from '../data/seedData';
import {
  advanceRevisionDate,
  analyzeWorkloadAndEnergy,
  buildIntelligenceMapData,
  computeFocusHoursForDate,
  isWithinQuietHours,
} from './intelligence';
import { getTimeOfDayGreeting } from './i18n';
import type { CalendarEvent, EnergyStressLog, TaskItem } from '../types/clarity';

test('analyzeWorkloadAndEnergy detects elevated load and recommends recovery when stress is high', () => {
  const events: CalendarEvent[] = [
    { id: '1', title: 'Deep Work A', date: '2026-11-16', startTime: '08:00', endTime: '12:00', category: 'focus', priority: 'high' },
    { id: '2', title: 'Deep Work B', date: '2026-11-16', startTime: '13:00', endTime: '17:00', category: 'work', priority: 'high' },
  ];
  const tasks: TaskItem[] = [
    { id: 't1', title: 'Task 1', priority: 'critical', status: 'todo', dueDate: '2026-11-16', estimatedMinutes: 60, category: 'work', createdAt: '2026-11-16' },
  ];
  const logs: EnergyStressLog[] = [
    { id: 'l1', timestamp: '2026-11-16T10:00:00Z', energyLevel: 4, stressLevel: 8, focusClarity: 5, note: 'Heavy meeting day' },
  ];

  const report = analyzeWorkloadAndEnergy(events, tasks, logs, '2026-11-16');
  assert.equal(report.overloaded, true);
  assert.equal(report.statusLabel, 'Recovery Recommended');
  assert.equal(report.scheduledMinutes, 480);
});

test('analyzeWorkloadAndEnergy returns Balanced on moderate schedules', () => {
  const events: CalendarEvent[] = [
    { id: '1', title: 'Focus Session', date: '2026-11-16', startTime: '09:00', endTime: '11:00', category: 'focus', priority: 'high' },
  ];
  const tasks: TaskItem[] = [];
  const logs: EnergyStressLog[] = [
    { id: 'l1', timestamp: '2026-11-16T09:00:00Z', energyLevel: 8, stressLevel: 3, focusClarity: 8, note: 'Rested' },
  ];

  const report = analyzeWorkloadAndEnergy(events, tasks, logs, '2026-11-16');
  assert.equal(report.overloaded, false);
  assert.equal(report.statusLabel, 'Balanced');
});

test('computeFocusHoursForDate totals focus, study, and work blocks including recurring events', () => {
  const events: CalendarEvent[] = [
    { id: '1', title: 'Deep Work', date: '2026-12-05', startTime: '08:30', endTime: '10:30', category: 'focus', priority: 'high' },
    { id: '2', title: 'Daily Study', date: '2026-12-01', startTime: '18:00', endTime: '19:00', category: 'study', priority: 'medium', recurring: 'daily' },
    { id: '3', title: 'Break', date: '2026-12-05', startTime: '10:30', endTime: '11:00', category: 'break', priority: 'low' },
  ];
  assert.equal(computeFocusHoursForDate(events, '2026-12-05'), 3);
});

test('advanceRevisionDate schedules spaced intervals across completed milestones', () => {
  assert.equal(advanceRevisionDate('2026-12-05', 1), '2026-12-06');
  assert.equal(advanceRevisionDate('2026-12-05', 2), '2026-12-08');
  assert.equal(advanceRevisionDate('2026-12-05', 3), '2026-12-12');
});

test('buildIntelligenceMapData renders all entities within bounds and links cross-domain edges', () => {
  const seed = createInitialSeedState('2026-12-05');
  const map = buildIntelligenceMapData(seed);

  // 1 core + 4 goals + 3 projects + 1 decision + 1 learning + 1 energy + 1 schedule = 12 nodes
  assert.equal(map.nodes.length, 12);
  for (const node of map.nodes) {
    assert.ok(node.x >= 100 && node.x <= map.width - 100, `node ${node.id} x out of bounds: ${node.x}`);
    assert.ok(node.y >= 40 && node.y <= map.height - 40, `node ${node.id} y out of bounds: ${node.y}`);
  }

  // Ensure zero overlapping node bounding boxes (188x56 cards)
  for (let i = 0; i < map.nodes.length; i++) {
    for (let j = i + 1; j < map.nodes.length; j++) {
      const a = map.nodes[i];
      const b = map.nodes[j];
      const overlapX = Math.abs(a.x - b.x) < 190;
      const overlapY = Math.abs(a.y - b.y) < 58;
      assert.equal(
        overlapX && overlapY,
        false,
        `Nodes "${a.id}" (${a.x},${a.y}) and "${b.id}" (${b.x},${b.y}) overlap`
      );
    }
  }

  // Verify cross-domain edges exist with non-empty relations
  const goalToProject = map.edges.find((e) => e.from === 'goal:goal_1' && e.to === 'project:proj_1');
  assert.equal(goalToProject?.relation, 'executed by');

  const eduToLearning = map.edges.find((e) => e.from === 'goal:goal_2' && e.to === 'learning:learn_1');
  assert.equal(eduToLearning?.relation, 'advances');
});

test('isWithinQuietHours handles overnight and daytime windows accurately', () => {
  const overnight = { enabled: true, start: '21:30', end: '07:00' };
  assert.equal(isWithinQuietHours(overnight, 22 * 60), true);
  assert.equal(isWithinQuietHours(overnight, 6 * 60 + 30), true);
  assert.equal(isWithinQuietHours(overnight, 12 * 60), false);
  assert.equal(isWithinQuietHours({ enabled: false, start: '21:30', end: '07:00' }, 22 * 60), false);
});

test('getTimeOfDayGreeting resolves localized greetings by hour', () => {
  assert.equal(getTimeOfDayGreeting('en', 9), 'Good morning');
  assert.equal(getTimeOfDayGreeting('en', 14), 'Good afternoon');
  assert.equal(getTimeOfDayGreeting('en', 20), 'Good evening');
  assert.equal(getTimeOfDayGreeting('es', 10), 'Buenos días');
  assert.equal(getTimeOfDayGreeting('fr', 20), 'Bonsoir');
});

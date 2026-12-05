import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceRevisionDate, analyzeWorkloadAndEnergy, computeFocusHoursForDate } from './intelligence';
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

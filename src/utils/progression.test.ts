import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateTaskXp, evaluateConsistency, getLevelInfo, syncProjectProgress } from './progression';
import type { ProjectItem, TaskItem } from '../types/clarity';

test('getLevelInfo resolves correct level titles and progress bounds', () => {
  const lvl1 = getLevelInfo(100);
  assert.equal(lvl1.level, 1);
  assert.equal(lvl1.title, 'Explorer');
  assert.equal(lvl1.nextLevelXp, 250);

  const lvl3 = getLevelInfo(700);
  assert.equal(lvl3.level, 3);
  assert.equal(lvl3.title, 'Strategist');

  const lvl6 = getLevelInfo(3200);
  assert.equal(lvl6.level, 6);
  assert.equal(lvl6.title, 'Master Planner');
  assert.equal(lvl6.progressPercent, 100);
});

test('calculateTaskXp scales with priority and focus duration', () => {
  assert.equal(calculateTaskXp('low', 30), 30);
  assert.equal(calculateTaskXp('high', 60), 75);
  assert.equal(calculateTaskXp('critical', 120), 120);
});

test('evaluateConsistency tracks active days gently without punitive resets', () => {
  const res = evaluateConsistency(['2026-11-10', '2026-11-12', '2026-11-14', '2026-11-15', '2026-11-16']);
  assert.equal(res.totalActiveDays, 5);
  assert.equal(res.rhythmLabel, 'Steady Rhythm');
});

test('syncProjectProgress recalculates progress from linked tasks and preserves unlinked projects', () => {
  const projects: ProjectItem[] = [
    { id: 'p1', title: 'Linked', summary: '', status: 'active', targetDate: '2026-12-20', progress: 0, color: '#3B82F6' },
    { id: 'p2', title: 'Unlinked', summary: '', status: 'planning', targetDate: '2026-12-20', progress: 25, color: '#10B981' },
  ];
  const tasks: TaskItem[] = [
    { id: 't1', title: 'A', priority: 'high', status: 'done', dueDate: '2026-12-05', estimatedMinutes: 30, projectId: 'p1', category: 'work', createdAt: '2026-12-05' },
    { id: 't2', title: 'B', priority: 'medium', status: 'in_progress', dueDate: '2026-12-06', estimatedMinutes: 30, projectId: 'p1', category: 'work', createdAt: '2026-12-05' },
  ];
  const synced = syncProjectProgress(projects, tasks);
  assert.equal(synced[0]?.progress, 50);
  assert.equal(synced[1]?.progress, 25);
});

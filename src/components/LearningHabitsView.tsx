import { useState } from 'react';
import {
  CalendarPlus,
  CheckCircle2,
  Circle,
  Clock,
  GraduationCap,
  MonitorSmartphone,
  Plus,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { ClarityAppState } from '../types/clarity';
import { computeFocusHoursForDate } from '../utils/intelligence';

interface LearningHabitsViewProps {
  state: ClarityAppState;
  onAddTrack: (subject: string, firstModuleTitle: string, durationMins: number, nextRevisionDate: string) => void;
  onAddModule: (trackId: string, title: string, durationMins: number) => void;
  onToggleModule: (trackId: string, moduleId: string) => void;
  onDeleteTrack: (trackId: string) => void;
  onScheduleRevision: (trackId: string, moduleTitle: string, durationMins: number, targetDate: string) => void;
  onUpdateDigitalHabits: (updates: Partial<ClarityAppState['digitalHabits']>) => void;
}

export function LearningHabitsView({
  state,
  onAddTrack,
  onAddModule,
  onToggleModule,
  onDeleteTrack,
  onScheduleRevision,
  onUpdateDigitalHabits,
}: LearningHabitsViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const [subject, setSubject] = useState('');
  const [firstModule, setFirstModule] = useState('');
  const [durationMins, setDurationMins] = useState(45);
  const [revisionDate, setRevisionDate] = useState(today);
  const [trackError, setTrackError] = useState('');

  const [moduleInputs, setModuleInputs] = useState<Record<string, { title: string; mins: number }>>({});
  const [newDistraction, setNewDistraction] = useState('');

  const liveFocusHours = computeFocusHoursForDate(state.events, today);

  const handleCreateTrack = (e: React.FormEvent) => {
    e.preventDefault();
    if (!subject.trim()) {
      setTrackError('Enter a subject or skill name.');
      return;
    }
    onAddTrack(
      subject.trim(),
      firstModule.trim() || `${subject.trim()} — Foundations`,
      Math.max(15, Math.min(180, durationMins || 45)),
      revisionDate || today
    );
    setSubject('');
    setFirstModule('');
    setTrackError('');
  };

  const handleAddModuleSubmit = (e: React.FormEvent, trackId: string) => {
    e.preventDefault();
    const draft = moduleInputs[trackId];
    if (!draft?.title?.trim()) return;
    onAddModule(trackId, draft.title.trim(), Math.max(15, Math.min(180, draft.mins || 45)));
    setModuleInputs((prev) => ({ ...prev, [trackId]: { title: '', mins: 45 } }));
  };

  const handleAddDistraction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newDistraction.trim()) return;
    const item = newDistraction.trim();
    if (!state.digitalHabits.topDistractions.includes(item)) {
      onUpdateDigitalHabits({
        topDistractions: [...state.digitalHabits.topDistractions, item],
      });
    }
    setNewDistraction('');
  };

  return (
    <div className="space-y-6">
      {/* Learning Tracks & Spaced Revision */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-[#0D111A]">
        <div className="flex items-center gap-2">
          <GraduationCap className="h-4 w-4 text-violet-500" aria-hidden="true" />
          <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
            Learning Tracks & Spaced Revision
          </h1>
        </div>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
          Organize deep skill tracks, advance spaced-revision dates as modules complete, and schedule study blocks directly onto your calendar.
        </p>

        <form onSubmit={handleCreateTrack} className="mt-4 grid gap-3 sm:grid-cols-12">
          <div className="sm:col-span-4">
            <label htmlFor="learn-subject" className="sr-only">Subject</label>
            <input
              id="learn-subject"
              type="text"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                setTrackError('');
              }}
              placeholder="Skill or subject (e.g., Robotics Kinematics)"
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 dark:border-white/15 dark:bg-white/[0.04] dark:text-white"
            />
          </div>
          <div className="sm:col-span-4">
            <label htmlFor="learn-first-mod" className="sr-only">First module</label>
            <input
              id="learn-first-mod"
              type="text"
              value={firstModule}
              onChange={(e) => setFirstModule(e.target.value)}
              placeholder="First study module..."
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2 text-sm text-slate-900 dark:border-white/15 dark:bg-white/[0.04] dark:text-white"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="learn-rev-date" className="sr-only">Next revision date</label>
            <input
              id="learn-rev-date"
              type="date"
              value={revisionDate}
              onChange={(e) => setRevisionDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-white/15 dark:bg-[#0D111A] dark:text-white"
            />
          </div>
          <div className="sm:col-span-2 flex gap-2">
            <input
              type="number"
              min={15}
              max={180}
              step={5}
              value={durationMins}
              onChange={(e) => setDurationMins(Number(e.target.value))}
              aria-label="Module duration minutes"
              className="w-20 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 font-mono text-sm text-slate-900 dark:border-white/15 dark:bg-[#0D111A] dark:text-white"
            />
            <button
              type="submit"
              className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add
            </button>
          </div>
        </form>
        {trackError && <p className="mt-2 text-xs text-red-500">{trackError}</p>}

        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          {state.learningTracks.map((track) => {
            const doneCount = track.modules.filter((m) => m.completed).length;
            const pct =
              track.modules.length > 0 ? Math.round((doneCount / track.modules.length) * 100) : 0;
            const nextPending = track.modules.find((m) => !m.completed);
            const draft = moduleInputs[track.id] ?? { title: '', mins: 45 };

            return (
              <article
                key={track.id}
                className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.02]"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                        {track.subject}
                      </h2>
                      <div className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                        Next revision: {track.nextRevisionDate} · {doneCount}/{track.modules.length} modules ({pct}%)
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {nextPending && (
                        <button
                          type="button"
                          onClick={() =>
                            onScheduleRevision(
                              track.id,
                              `${track.subject}: ${nextPending.title}`,
                              nextPending.durationMins,
                              track.nextRevisionDate
                            )
                          }
                          title="Schedule next module onto Calendar"
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
                        >
                          <CalendarPlus className="h-3.5 w-3.5" aria-hidden="true" />
                          Schedule
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteTrack(track.id)}
                        aria-label={`Delete track "${track.subject}"`}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                    <div className="h-full bg-violet-600 transition-all" style={{ width: `${pct}%` }} />
                  </div>

                  <ul className="mt-3 divide-y divide-slate-200 dark:divide-white/10">
                    {track.modules.map((mod) => (
                      <li key={mod.id} className="flex items-center justify-between gap-3 py-2">
                        <button
                          type="button"
                          onClick={() => onToggleModule(track.id, mod.id)}
                          className="flex items-center gap-2.5 text-left text-xs min-w-0"
                        >
                          {mod.completed ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                          ) : (
                            <Circle className="h-4 w-4 shrink-0 text-slate-400" />
                          )}
                          <span
                            className={`truncate ${
                              mod.completed
                                ? 'line-through text-slate-400 dark:text-slate-500'
                                : 'font-medium text-slate-800 dark:text-slate-200'
                            }`}
                          >
                            {mod.title}
                          </span>
                        </button>
                        <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                          {mod.durationMins}m
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <form onSubmit={(e) => handleAddModuleSubmit(e, track.id)} className="mt-3 flex gap-2 border-t border-slate-200 pt-3 dark:border-white/10">
                  <input
                    type="text"
                    value={draft.title}
                    onChange={(e) =>
                      setModuleInputs((prev) => ({
                        ...prev,
                        [track.id]: { ...draft, title: e.target.value },
                      }))
                    }
                    placeholder="Add study module..."
                    aria-label={`New module for ${track.subject}`}
                    className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-white/15 dark:bg-[#0D111A] dark:text-white"
                  />
                  <button
                    type="submit"
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5"
                  >
                    Add Module
                  </button>
                </form>
              </article>
            );
          })}
        </div>
      </section>

      {/* Digital Habits & Attention Protection */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-white/10 dark:bg-[#0D111A]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-white/10">
          <div className="flex items-center gap-2">
            <MonitorSmartphone className="h-4 w-4 text-cyan-500" aria-hidden="true" />
            <div>
              <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Digital Environment & Attention Hygiene
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Deep focus hours update dynamically from your scheduled Focus, Study, and Work calendar blocks.
              </p>
            </div>
          </div>
          <span className="font-mono text-xs font-semibold text-cyan-600 dark:text-cyan-400">
            Live Focus Scheduled Today: {liveFocusHours}h
          </span>
        </div>

        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="text-xs text-slate-500 dark:text-slate-400">Scheduled Deep Focus Today</div>
            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
              {liveFocusHours}h
            </div>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Auto-derived from today&apos;s Focus, Study &amp; Work blocks.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[0.03]">
            <label htmlFor="dh-distraction" className="block text-xs text-slate-500 dark:text-slate-400">
              Distraction Drift Today (minutes)
            </label>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="dh-distraction"
                type="range"
                min={0}
                max={240}
                step={5}
                value={state.digitalHabits.distractionMinutesToday}
                onChange={(e) =>
                  onUpdateDigitalHabits({ distractionMinutesToday: Number(e.target.value) })
                }
                className="flex-1 accent-cyan-600"
              />
              <span className="font-mono text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                {state.digitalHabits.distractionMinutesToday}m
              </span>
            </div>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() =>
                  onUpdateDigitalHabits({
                    distractionMinutesToday: state.digitalHabits.distractionMinutesToday + 10,
                  })
                }
                className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-300 dark:hover:bg-white/5"
              >
                +10m drift
              </button>
              <button
                type="button"
                onClick={() => onUpdateDigitalHabits({ distractionMinutesToday: 0 })}
                className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-300 dark:hover:bg-white/5"
              >
                Reset
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-white/[0.03]">
            <label htmlFor="dh-winddown" className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              Evening Screen Wind-Down Target
            </label>
            <input
              id="dh-winddown"
              type="time"
              value={state.digitalHabits.eveningWindDownTime}
              onChange={(e) =>
                onUpdateDigitalHabits({ eveningWindDownTime: e.target.value })
              }
              className="mt-2 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm text-slate-900 dark:border-white/15 dark:bg-[#0D111A] dark:text-white"
            />
          </div>
        </div>

        <div className="mt-5 border-t border-slate-200 pt-4 dark:border-white/10">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
            <ShieldAlert className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
            Top Context-Switching Triggers
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {state.digitalHabits.topDistractions.map((item) => (
              <span
                key={item}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
              >
                {item}
                <button
                  type="button"
                  onClick={() =>
                    onUpdateDigitalHabits({
                      topDistractions: state.digitalHabits.topDistractions.filter((d) => d !== item),
                    })
                  }
                  aria-label={`Remove distraction "${item}"`}
                  className="text-slate-400 hover:text-red-500"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          <form onSubmit={handleAddDistraction} className="mt-3 flex max-w-md gap-2">
            <input
              type="text"
              value={newDistraction}
              onChange={(e) => setNewDistraction(e.target.value)}
              placeholder="Add distraction trigger to monitor..."
              aria-label="Add distraction trigger"
              className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 dark:border-white/15 dark:bg-white/[0.04] dark:text-white"
            />
            <button
              type="submit"
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/5"
            >
              Track
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}

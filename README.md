# CLARITY 2.0 — Personal Intelligence Operating System

**CLARITY 2.0** is an AI-powered Personal Intelligence Operating System built with **React 19, TypeScript, Three.js, Express, SQLite (`node:sqlite`), and Google Gemini (`@google/genai`)**.

It transforms fragmented tasks, calendar commitments, personal goals, learning tracks, energy check-ins, and complex decisions into connected, actionable intelligence while keeping deterministic scheduling and final decision agency under explicit user control.

---

## Key Capabilities & Architecture

### 1. CLARITY CORE & Multi-Agent Orchestration ([`src/server/clarityAgents.ts`](./src/server/clarityAgents.ts))
- **Two-Turn Function Calling & SSE Streaming:** Streams live responses via `POST /api/assistant/chat/stream` while enforcing a 12-turn / 8,000-character context budget (`selectRecentChatContext`).
- **Explicit Confirmation Gates:** Consequential AI proposals (`propose_schedule`, `create_task`, `create_goal_plan`) are staged as pending actions with execution traces (`Executed`, `Needs Confirmation`, `Blocked`) and require user approval before mutating workspace state.
- **7 Specialized Agents:** Decision Intelligence, Productivity, Calendar & Scheduling, Stress & Energy, Learning, Relationship & Communication, and Digital Environment — backed by structured JSON schema validation (`GeminiOutputParseError` recovery).

### 2. Deterministic Smart Scheduling ([`src/utils/scheduling.ts`](./src/utils/scheduling.ts))
- Parses natural-language planning requests into time-blocked proposals inside preferred working hours with 15-minute transition buffers.
- Expands `daily` and `weekly` recurring events (`expandEventsForRange`) across Day, Week, Month, and Year views and enforces conflict checks (`detectConflicts`) before saving or rescheduling.

### 3. Decision Intelligence ([`src/components/DecisionsView.tsx`](./src/components/DecisionsView.tsx))
- Separates **verified facts**, **assumptions**, **predictions**, **missing information**, and **recommendations** across multi-option trade-off comparisons while leaving final option selection to the user.

### 4. Tasks, Projects, Goals & Learning ([`src/components/TasksProjectsView.tsx`](./src/components/TasksProjectsView.tsx), [`src/components/LearningHabitsView.tsx`](./src/components/LearningHabitsView.tsx))
- Full `todo` / `in_progress` / `done` task lifecycle with one-click earliest-slot calendar scheduling and automatic project completion syncing (`syncProjectProgress`).
- Learning tracks with spaced-revision cadence (`advanceRevisionDate`), module checklists, and dynamic deep-focus telemetry (`computeFocusHoursForDate`) derived from scheduled calendar blocks.

### 5. Interactive Personal Intelligence Map & Visualization ([`src/utils/intelligence.ts`](./src/utils/intelligence.ts), [`src/components/InsightsView.tsx`](./src/components/InsightsView.tsx), [`src/components/ClarityCore3D.tsx`](./src/components/ClarityCore3D.tsx))
- Collision-free multi-entity graph linking `CLARITY CORE`, Goals, Projects, Decisions, Learning Tracks, Energy & Stress, and Schedule with cross-domain relation pills, kind filters, zoom controls, and direct section navigation.
- Interactive Three.js `ClarityCore3D` orbital core with mode switching (`balanced`, `focus`, `decision`, `recovery`) and WebGL fallback.

### 6. Persistence, Validation & Hardening ([`src/server/clarityStore.ts`](./src/server/clarityStore.ts), [`src/server/app.ts`](./src/server/app.ts))
- **SQLite WAL Store (`node:sqlite`):** Persists application state and an indexed `audit_events` table in `data/clarity.db` with automatic one-time migration from `data/clarity-db.json` and JSON fallback when `node:sqlite` is unavailable.
- **API Reliability:** Async write mutex (`withStateLock`), payload schema validation (`src/server/validation.ts`), sliding-window rate limiting on AI endpoints (`src/server/rateLimit.ts`), React `ErrorBoundary`, and quiet-hours notification suppression (`isWithinQuietHours`).

---

## Project Structure

```text
clarity/
├── .github/workflows/ci.yml        # GitHub Actions CI (lint, test suite, production build)
├── server.ts                       # Express + Vite dev / production static server entrypoint
├── src/
│   ├── App.tsx                     # Root layout, serialized state persistence, quiet-hours shell
│   ├── components/                 # Views, Three.js core orb, ErrorBoundary
│   ├── data/seedData.ts            # Initial demo workspace factory
│   ├── server/
│   │   ├── app.ts                  # Express API router & centralized error middleware
│   │   ├── clarityAgents.ts        # Gemini CORE streaming, tool staging & specialized agents
│   │   ├── clarityStore.ts         # SQLite WAL persistence + atomic JSON fallback
│   │   ├── rateLimit.ts            # Sliding-window AI route rate limiter
│   │   ├── validation.ts           # Payload & schedule proposal validators
│   │   └── *.test.ts               # Store, validation, mocked Gemini & HTTP integration tests
│   ├── types/clarity.ts            # Shared TypeScript domain contracts
│   └── utils/                      # Scheduling, intelligence map, progression, i18n & unit tests
├── package.json
├── tsconfig.json
└── vite.config.ts
```

---

## API Endpoints (`/api`)

| Method & Path | Purpose |
| --- | --- |
| `GET /api/health` | Health status, active storage backend (`sqlite` / `json`), and Gemini configuration status |
| `GET / PUT /api/state` | Load or validate-and-save workspace state |
| `POST /api/state/reset` | Reset workspace to initial demo seed state |
| `GET /api/export` | Download complete personal data as JSON |
| `POST / PATCH / DELETE /api/memories` | Create, edit, or delete user-approved AI memories |
| `POST /api/assistant/chat` & `/stream` | CLARITY CORE two-turn tool orchestration (JSON or SSE streaming) |
| `POST /api/assistant/actions/approve` & `/dismiss` | Confirm or dismiss AI-staged tasks and goal plans |
| `POST /api/calendar/propose` & `/approve` | Deterministic slot proposal and conflict-checked schedule saving |
| `POST /api/decisions/analyze` | Structured Decision Intelligence analysis via Gemini |
| `POST /api/agents/:agentId/run` | Execute one of the 7 specialized agents |
| `POST /api/briefing/refresh` | Generate a fresh daily intelligence briefing |

---

## Running Locally

```powershell
# 1. Install dependencies
bun install

# 2. Configure environment (optional: add your GEMINI_API_KEY for live AI responses)
Copy-Item .env.example .env

# 3. Start the development server (http://localhost:3000)
npm run dev

# 4. Run TypeScript check, full test suite, and production build
npm run lint
npm test
npm run build
```

---

## Scope & Safety Notes
- `GEMINI_API_KEY` stays strictly server-side via `.env` (never exposed to browser bundles).
- All AI-generated schedules, tasks, and goal plans undergo deterministic server validation and user confirmation before persistence.
- The application operates as a local single-user personal intelligence workspace (`data/clarity.db`); multi-user authentication is not included in this release.

# Session Voice -> Agentic Command Center: lab-ecosystem architecture roadmap

Grow session-voice into a cloud-deployed small-team agentic command center that orchestrates Devin and factory pipelines by voice, converges into the devartslab-admin shell, stores state in SQLite per lab doctrine, and ships in phases starting with the frontend refactor designed for portability.

## Vision

Session-voice becomes the **agentic command center** for the whole lab: voice-first orchestration of Devin sessions and factory pipelines across repos, small-team cloud deployment, intelligence pipelines over everything that happens, adaptive generative UI. It is the control surface of an ecosystem that mostly already exists.

## Locked decisions

- **D1 data layer: SQLite per lab doctrine** - devartslab-durable-state conventions, sqlite-vec for embeddings, Litestream replication when cloud-deployed. Postgres only if concurrency ever proves it needed.
- **D2 UI home: merge into devartslab-admin** - the command center becomes a surface inside the admin shell. Good news from inspection: admin uses radix-ui like session-voice, so components port without a primitive swap. Consequence for Phase 0: the voice runtime gets refactored as a **self-contained, embeddable feature module** - no vinext-specific assumptions inside feature slices - so the port is a move, not a rewrite.
- **D3 factory relationship** - command center orchestrates and voice-approves factory runs in Phases 3-4; factory's ACP permission enforcement and worktree isolation are adopted into the runner, not reinvented. Factory keeps running standalone throughout.
- **D4 chrome contract** - devartslab-admin owns chrome: nav, theme, role gating (`Role = 'viewer' | 'director' | 'owner'` in `src/lib/auth.tsx`, `canSee` rank check, Clerk-planned auth), and shared context (toast, auth token). Feature modules consume host context read-only, never ship their own chrome. Shared `dal-theme-mode` localStorage key + `@devartslab` registry components keep modules identical inside the shell; a module rendered standalone defaults to `system` theme with no toggle.

## The lab ecosystem map

| Asset                                           | Role in the command center                                                                                                                                                                                                          |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **factory**                                     | Multi-station pipeline on local `devin acp` becomes a first-class orchestration target: monitor, steer, voice-approve runs. Its `src/acp.ts` permission enforcement and worktree isolation are the runner reference implementation. |
| **devartslab-admin**                            | The future home: command center becomes a surface in this shell (React 19, TanStack Router, radix shadcn - same component family as session-voice).                                                                                 |
| **waykeeper**                                   | Almanac pattern (temporal graph, outcome write-back, approval-centric control) is the design ancestor of our event log + intelligence layer. Align, not duplicate.                                                                  |
| **vault**                                       | Secret distribution for control plane and runners (keychain + envrun), as session-voice already does.                                                                                                                               |
| **devin-plugin-devartslab**                     | Portal MCP (agents.devartslab.com/mcp) reaches every Devin session - control plane exposes its API there so any Devin session can query command-center state.                                                                       |
| **devarts-mail**                                | Digest/alert delivery alongside Telegram.                                                                                                                                                                                           |
| **tool-ai-costs**                               | Cost telemetry contract (LAB-ADR-0003/0004) adopted as-is for the intelligence layer.                                                                                                                                               |
| **devartslab-durable-state**                    | SQLite schema and behavioral contracts govern the data layer.                                                                                                                                                                       |
| **agent-skills**                                | Procedure source for extraction, mining, digest workers.                                                                                                                                                                            |
| **foundation**                                  | Architecture ratified as a LAB-ADR before Phase 1.                                                                                                                                                                                  |
| **tool-github-export**                          | Repo metadata feed for dashboard surfaces.                                                                                                                                                                                          |
| **career-signal / career-dev / career-tracker** | Domain content the intelligence layer can ingest rather than parallel apps.                                                                                                                                                         |
| **sesame-link-runbook / kaiku**                 | Alternative ACP voice input paths, evaluated in Phase 4.                                                                                                                                                                            |
| **platforms**                                   | Multi-tenant infra if ventures multiply; not core.                                                                                                                                                                                  |

## Target architecture

```
┌─────────────────────────────────────────────────────────────┐
│ devartslab-admin shell (cloud)                              │
│  command-center surface: adaptive workspace, generative UI  │
│  voice runtime as embeddable module                         │
├─────────────────────────────────────────────────────────────┤
│ Control plane (FastAPI)                                     │
│  Access auth · API · event log · outbox · factory monitor   │
│  MCP exposure via agents.devartslab.com                     │
├─────────────────────────────────────────────────────────────┤
│ Data layer: SQLite + sqlite-vec (lab doctrine)              │
│  users, repos, sessions, turns, instructions, events,       │
│  embeddings, extraction results, eval datasets, cost ledger │
├─────────────────────────────────────────────────────────────┤
│ Intelligence workers                                        │
│  extraction · embedding · trends · digests · eval harness   │
├─────────────────────────────────────────────────────────────┤
│ Execution plane: runners on user machines                   │
│  devin acp bridges · file tools · factory pipeline host     │
│  vault-based secrets · outbound-only connections            │
└─────────────────────────────────────────────────────────────┘
```

## Phases

### Phase 0 - Frontend refactor with portability constraint (starts now)

TanStack Query server state, Zustand shared client state, XState voice machine, vertical slices per agent - plus the D2 constraint: **feature slices and shared modules must not depend on vinext/Next-specific APIs** (no next imports, no server-component assumptions; plain React + fetch against the API client). This makes the later port into the admin shell a file move. Ten stages, working build after each:

1. Dependencies + providers
2. Server state to TanStack Query, manual polling deleted
3. Shared UI extraction (conversation-log, composer, outbox-panel)
4. Zustand store with persist for selection/mute/voice state
5. Devin slice (centerpiece vertical)
6. Assistant slice
7. ElevenLabs slice
8. XState voice machine replacing voiceLoop and all interrupt semantics
9. Prompt consolidation into prompts.json
10. Final cleanup, thin composer, full verification

### Phase 1 - Data foundation

- SQLite schema per devartslab-durable-state: users, repos, sessions, turns, instructions, events, cost ledger.
- Event log spine: every turn, tool call, instruction transition, factory station transition is immutable.
- Access identity -> users, isolation enforced in the data layer.
- Import of existing JSON stores. LAB-ADR ratified first.

### Phase 2 - Intelligence layer

- Extraction worker (strict Pydantic models, raw transcripts archived), embeddings in sqlite-vec, trend mining, Telegram + devarts-mail digests.
- Eval harness: golden transcripts, extraction accuracy in CI, voice-machine regression fixtures.

### Phase 3 - Execution plane

- Runner: devin_bridge + file tools + outbox dispatch + factory pipeline host; factory's permission enforcement adopted.
- Outbound websocket to control plane, vault-resolved tokens, threat-model review first.
- Factory intake routing absorbed by control plane.

### Phase 4 - Generative UI + admin-shell merge

- Component registry (approval card, session table, timing chart, repo tree, diff view, factory pipeline view).
- Agent-driven blocks alongside speech; adaptive workspace modes (voice, review, monitor).
- **The merge**: voice module + slices move into devartslab-admin as the command-center surface; vinext app retires or shrinks to a thin host.
- Voice approval of factory review gates; sesame/kaiku inputs evaluated.

### Phase 5 - Cloud deployment

- Admin shell + control plane deployed; Access team policies; Litestream replication or hosted placement.

## Invariants

- Devin stays the only write-capable agent; assistant read-only.
- Local single-user mode works forever; cloud is additive.
- Cloud sessions run free-tier models only; no paid model usage for autonomous execution.
- No AG-UI/CopilotKit/AI-SDK rewrite unless a second agent framework ever joins.

## Risks

- Scope: platform roadmap, phases independently shippable.
- D2 merge cost concentrated in Phase 4, contained by Phase 0 portability constraint.
- Runner security gets written threat-model review before Phase 3 implementation.

## Progress tracking

Phase 0 stages:

- [x] 1. Dependencies + providers (zustand, TanStack Query, xstate)
- [ ] 2. Server state to TanStack Query, manual polling deleted
- [ ] 3. Shared UI extraction (conversation-log, composer, outbox-panel)
- [ ] 4. Zustand store with persist
- [ ] 5. Devin feature slice
- [ ] 6. Assistant feature slice
- [ ] 7. ElevenLabs feature slice
- [ ] 8. XState voice machine
- [ ] 9. Prompt consolidation into prompts.json
- [ ] 10. Final cleanup + verification

Later phases: not started.

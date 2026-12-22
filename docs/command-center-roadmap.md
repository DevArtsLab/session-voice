# Session Voice -> Agentic Command Center: architecture roadmap

Grow session-voice into a cloud-deployed small-team agentic command center that orchestrates coding-agent sessions and pipeline runs by voice, packages the voice runtime as an embeddable module, stores state in SQLite, and ships in phases starting with the frontend refactor designed for portability.

## Vision

Session-voice becomes the **agentic command center** for a small team: voice-first orchestration of coding-agent sessions and pipeline runs across repos, cloud deployment, intelligence pipelines over everything that happens, adaptive generative UI.

## Locked decisions

- **D1 data layer: SQLite** - sqlite-vec for embeddings, Litestream replication when cloud-deployed. Postgres only if concurrency ever proves it needed.
- **D2 UI portability** - the voice runtime is a self-contained, embeddable feature module with no vinext-specific assumptions inside feature slices. Porting it into a host shell is a move, not a rewrite.
- **D3 execution relationship** - the command center orchestrates and voice-approves pipeline runs in Phases 3-4; runner permission enforcement and worktree isolation are adopted into the execution plane, not reinvented.
- **D4 host contract** - the host shell owns chrome: nav, theme, role gating, and shared context such as toast and auth token. Feature modules consume host context read-only, never ship their own chrome. A module rendered standalone defaults to the system theme.

## Target architecture

```
+-------------------------------------------------------------+
| host shell                                                  |
|  command-center surface, adaptive workspace, generative UI  |
|  voice runtime as embeddable module                         |
+-------------------------------------------------------------+
| control layer                                               |
|  authenticated API, event log, approvals, pipeline monitor  |
+-------------------------------------------------------------+
| data layer: SQLite + sqlite-vec                             |
|  users, repos, sessions, turns, instructions, events,       |
|  embeddings, extraction results, eval datasets, cost ledger |
+-------------------------------------------------------------+
| intelligence workers                                        |
|  extraction, embedding, trends, digests, eval harness       |
+-------------------------------------------------------------+
| execution layer                                             |
|  coding-agent bridges, file tools, pipeline runner          |
|  secret resolution, outbound-only control channel           |
+-------------------------------------------------------------+
```

## Phases

### Phase 0 - Frontend refactor with portability constraint (starts now)

TanStack Query server state, Zustand shared client state, XState voice machine, vertical slices per agent - plus the D2 constraint: **feature slices and shared modules must not depend on vinext/Next-specific APIs** (no next imports, no server-component assumptions; plain React + fetch against the API client). Ten stages, working build after each:

1. Dependencies + providers
2. Server state to TanStack Query, manual polling deleted
3. Shared UI extraction (conversation-log, composer, outbox-panel)
4. Zustand store with persist for selection/mute/voice state
5. Devin slice
6. Assistant slice
7. ElevenLabs slice
8. XState voice machine replacing voiceLoop and all interrupt semantics
9. Prompt consolidation into prompts.json
10. Final cleanup, thin composer, full verification

### Phase 1 - Data foundation

- SQLite schema: users, repos, sessions, turns, instructions, events, cost ledger.
- Event log spine: every turn, tool call, instruction transition, and pipeline-station transition is immutable.
- Access identity -> users, isolation enforced in the data layer.
- Import of existing JSON stores.

### Phase 2 - Intelligence layer

- Extraction worker (strict Pydantic models, raw transcripts archived), embeddings in sqlite-vec, trend mining, Telegram and mail digests.
- Eval harness: golden transcripts, extraction accuracy in CI, voice-machine regression fixtures.

### Phase 3 - Execution plane

- Runner: `devin/bridge.py` + file tools + outbox dispatch + pipeline runner host; permission enforcement adopted.
- Outbound websocket to control plane, privately resolved tokens, threat-model review first.
- Pipeline intake routing absorbed by control plane.

### Phase 4 - Generative UI + host-shell merge

- Component registry (approval card, session table, timing chart, repo tree, diff view, pipeline view).
- Agent-driven blocks alongside speech; adaptive workspace modes (voice, review, monitor).
- **The merge**: voice module and slices move into the host shell as the command-center surface; vinext app retires or shrinks to a thin host.
- Voice approval of pipeline review gates; alternative voice inputs evaluated.

### Phase 5 - Cloud deployment

- Host shell + control plane deployed; team access policies; Litestream replication or hosted placement.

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

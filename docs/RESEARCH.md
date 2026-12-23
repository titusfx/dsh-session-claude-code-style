# Research: agent-created top-level sessions in DSH

Date of review: 2026-12-23. Running Host: DeepSeek Harness `0.3.0-rc.4`, Web
GUI, `desktop` profile on Windows.

The request was to let an agent open and work through **real main sessions** in
the same or another project — visible in the sidebar, with their own context,
and manageable later — after checking what already exists rather than
installing the first package found.

## What was searched

- The DSH plugin store (`dshplugin.store`), DSH Hub (`dshhub.org`), and the
  public DSH plugin catalogs for session create/send/wait terms.
- GitHub searches for `dsh-session-create`, `dsh-session-bridge`,
  `dsh-session-tools`, `dsh-session-mailbox`, `dsh-workspace-dispatch`, and
  related names.
- The installed DSH 0.3.0-rc.4 packages, especially
  `@deepseek-ai/dsh-tool-session-control`, `@deepseek-ai/dsh-api-session-controller`,
  `@deepseek-ai/dsh-session-projection`, `@deepseek-ai/dsh-session-query`,
  `@deepseek-ai/dsh-session` and `@deepseek-ai/dsh-workspace`.

No third-party plugin was installed in the profile. Candidate repositories were
fetched into a temporary, read-only research directory for source and manifest
inspection.

## Candidate options

All star counts and update dates are from the GitHub API on 2026-12-23.

| Candidate | Scope | Last push / license / note | Fit for DSH 0.3.0-rc.4 |
|---|---|---|---|
| [pmmxd/dsh-session-create](https://github.com/pmmxd/dsh-session-create) | One `session_create` tool; creates via `ctx.agents.create`, optional first message | 2026-12-02; MIT; README verified on DSH 0.2.1 / 0.2.2-rc.5 | Minimal, no workspace attachment (created with bare cwd), no list/read/wait; older Agent-factory path. |
| [FuWenLianggit/dsh-session-bridge](https://github.com/FuWenLianggit/dsh-session-bridge) | `session_create`, `session_send`, `session_list`; create/send/list | 2026-10-26; MIT | Compact and readable. Written for the 0.2 controller generation; no wait/status or workspace-aware create; no 0.3 compatibility statement. |
| [a1286743184/dsh-workspace-dispatch](https://github.com/a1286743184/dsh-workspace-dispatch) | Workspace/session provisioning plus a full cross-project dispatch protocol, report messages, watchdog, wait guard | 2026-11-13; MIT | `engines` explicitly requires `>=0.2.2-rc.1 <0.2.3-0`, so it **cannot load on 0.3.0-rc.4** without a port. Also 7 tools, ledger state and prompt-level guards. |
| [LaoYueHanNi/dsh-session-tools](https://github.com/LaoYueHanNi/dsh-session-tools) | Six tools: list, models, presets, send, read, create; composer session picker and chat handoff cards | 2026-12-13 (v0.1.2); MIT; source commit `c23e3a6`; devDeps/tested against 0.3.0-rc.1 | **Best wide fit.** Real workspace-attached create, titles, preset/model selection, read/list. Deliberately one-way; no wait/status/auto receipt. Sends via `sessionController.prompt`, so incoming text is a user-source message with a visible envelope rather than `agent-message`. Larger 32-file TS + client surface with its own build. |
| [GavinMo1/dsh-session-mailbox](https://github.com/GavinMo1/dsh-session-mailbox) | Nine tools: list, send, read reply, rename, compact, create, archive, list/delete workspace; persisted dispatch receipts | 2026-12-02 (v0.18.0); MIT; commit `c1d4f0f`; peer ranges include 0.3.0-rc.* | Strong and robust. `agent-message` provenance and workspace-aware create; receipts watch idle and notify. Heavy for this request: 1,941-line host, receipt ledger, batching/deferred receipts, compaction and destructive workspace options. |
| [chocobo77/dsh-agent-session-tools](https://github.com/chocobo77/dsh-agent-session-tools) | `session_create`, `session_inject`, error audit; same-workspace default and model-effort inheritance | 2026-12-03 (v1.4.2); MIT; type-check evidence at 0.2.2-alpha.2 | Good focused create details, but no list/read/wait and the compatibility baseline predates 0.3. Not a complete management surface. |
| [heartmove/dsh-session-bridge](https://github.com/heartmove/dsh-session-bridge) | 16 tools: create/send/wait/read/resume/find/status/cancel + monitor, loop transfer, favorites, auto-archive, diagnostics | 2026-12-13; 15 stars; **no recognized license field**; README says built/tested at 0.2.3-alpha.4 | Very capable but far beyond “create and manage a main session”, with many hooks/timers and a much larger context schema. GitHub API reports `license: null`, so it is not safe to copy its code. |
| [Grey0202/dsh-session-bridge](https://github.com/Grey0202/dsh-session-bridge) | Only `session_list_recent` and `session_send` | 2026-12-21; MIT; `engines.dsh: ^0.3.0-rc.4` | Explicitly current and tiny, but has no create at all. Useful as an extra send tool only; not the whole feature. |
| [zgq0106/dsh-agent-session-tools](https://github.com/zgq0106/dsh-agent-session-tools) | 10 tools: create/inject/list/cancel/wait/segments/status/watch/migrate | 2026-11-17; MIT; compatibility rows only for 0.2.1-rc.5 / 0.2.2-rc.2 | Good feature checklist and wait/watch semantics, but not built or verified for 0.3 and has no UI. |
| [TobiichiOrigamii/dsh-crosssession](https://github.com/TobiichiOrigamii/dsh-crosssession) | Cross-session messaging, persistent team, approval gates, task board | 2026-10-22; MIT; `engines.dsh >=0.2.0` | A team/task-board product rather than a small creation primitive. |
| [nilesh32236/dsh-squad](https://github.com/nilesh32236/dsh-squad) | Cross-workspace named worker fleets, queues, reports, escalations | 2026-10-07; MIT | Fleet/worker orchestration with its own lifecycle, not native main-session convenience. |

There are dozens more entries in the generated multi-agent catalog
([catalog snapshot](https://github.com/bruc3van/awesome-dsh-plugin-pro/blob/27d8f5ae45883e023e2537cd88b16d00a7b6d60f/catalog/multi-agents.md)),
but most are subagent teams, review loops or external-CLI dispatchers rather
than ordinary sidebar sessions. They do not satisfy this request directly.

## The built-in option in DSH 0.3.0-rc.4

DSH ships `@deepseek-ai/dsh-tool-session-control`, which registers exactly one
tool, `session_send_message`. It is off by default in the Web bundle. It accepts
an id and text, delivers with `agent.steer()`, prefixes `Session <caller-id> sent
a message:`, and uses the durable source
`{ kind: 'agent-message', form: 'relay', senderSessionId }`.

It is a good reference and could be enabled with a profile patch, but it does
not create sessions, list them, read them, wait, or choose owners. It also has no
queue mode. So it is **not** enough for the requested feature on its own.

## Decision

Do not install or copy any candidate wholesale into the running profile.

Build one small, local bundle in this project, informed by the two best-fit
sources (the follow-up request later added a small browser half for sidebar
nesting and the child-session tool card):

- take the session lifecycle rules from DSH's own `session_send_message`
  (`agent-message` source, runtime-owned `senderSessionId`, top-level target);
- use the workspace-attached creation and projection-aware listing/reading
  patterns demonstrated by `LaoYueHanNi/dsh-session-tools`;
- keep the agent-facing set focused: **create, send, list, read, wait**, plus
  **archive** for cleanup;
- avoid the large receipt ledger/watchdog designs and avoid adding any UI until
  the Host capability is proven; the subsequent Web UI addition reuses the
  existing sidebar rows and keyed tool-view slot rather than replacing them.

The local tool is intentionally narrower than the mailbox/dispatch candidates:
the only lifecycle action is `session_archive`; there is no rename, compact,
delete-workspace, watcher, LLM judge, or background monitor. Those can be added
separately if real use calls for them.

Why a local build rather than installing the closest package:

1. The active Host is `0.3.0-rc.4`; the closest complete plugin declares
   dev/test compatibility at `0.3.0-rc.1`. Re-testing and changing a 76 KB TS
   source plus a 22 KB client bundle is more surface than this feature needs.
2. Messages must be attributed as `agent-message` with `senderSessionId`. The
   closest plugin's main path intentionally uses `sessionController.prompt`
   (user source) so that the UI handoff cards can key off `rpcId`. That would
   make a peer message look like a human message at the transcript level.
3. A bounded wait is useful when the invoking agent deliberately wants to block;
   the closest package omits waiting by design. Our prompt flow keeps normal
   delegation asynchronous (optional reply-back), while `session_wait` covers
   the explicit case without a watcher process.
4. Six tools with fixed bounds keep the prompt and maintenance surface small.

## Host facts that shape the implementation

Verified against the installed `0.3.0-rc.4` package sources and live Host
services:

- `ctx.sessionController.create({ workspaceId, ... })` returns
  `{ sessionId, agentPreset? }`. Supplying `workspaceId` is what joins the
  Session to the sidebar's Workspace; supplying only `cwd` leaves it ungrouped.
- `ctx.sessionController.resolveAgent(id)` returns either `{ agent }` or
  `{ error }`; it resumes a cold ordinary Session. Subagent-owned Sessions are
  rejected.
- `ctx.workspaceRegistry.list()` exposes each Workspace's `id`, `title`, `path`
  and `sessionIds`; `create(path)` accepts an existing directory and is
  idempotent.
- `ctx.sessionQuery.listSessions(signal)` lists every logical Session, including
  cold and hidden ones, newest-first. `readSurface(id)` returns the current
  surface without activating a Session.
- Titles live in Session projections; the cold read is
  `ctx.sessionProjections.getProjectionsFromCache(header, ['title', 'subagent'])`
  and the live read is `getProjections(session, ...)`.
- `ctx.sessionController.wait({sessionId, timeoutMs, afterSeq, maxMessages}, signal)`
  returns `{ reason: 'idle' | 'input-required' | 'timeout', state, output }`.
  It explicitly does **not** cancel the target.
- DSH only derives an automatic title from a `user/message` whose source is the
  human `user`. A message from another agent is `agent-message`, so this plugin
  writes a short explicit title (derived from the prompt by default) through
  `sessionTitle.rename`, rather than leaving an untitled Session behind.
- `@deepseek-ai/dsh-llm`'s `createUserMessage` builds a frozen user-role message
  with a fresh UUID. This plugin reproduces that small value shape directly to
  avoid a runtime dependency that would not resolve from a linked local checkout.
- `sessionController.prompt()` currently always builds a `user` source. To keep
  real cross-session provenance the plugin calls `agent.followup()` or
  `agent.steer()` with the `agent-message` message, mirroring the built-in
  `session_send_message` implementation.

## Sources

- DSH `session-control` guide, installed at
  `@deepseek-ai/dsh/docs/user/session-control.md`; package README at
  `@deepseek-ai/dsh-tool-session-control/README.md`.
- [LaoYueHanNi/dsh-session-tools](https://github.com/LaoYueHanNi/dsh-session-tools)
  — commit `c23e3a66235af7cc80528ac894140839ddec021b`; 0.3 decisions in
  `docs/decisions/implemented/2026-12-13-dsh-0-3-compat-model-catalog-and-projections.md`.
- [GavinMo1/dsh-session-mailbox](https://github.com/GavinMo1/dsh-session-mailbox)
  — commit `c1d4f0f2d226c9a9a3551f28ad3a4255d198209e`.
- [a1286743184/dsh-workspace-dispatch](https://github.com/a1286743184/dsh-workspace-dispatch)
  — commit `425e1e3c807b1340778d3a81aa66dfa54888439e`.
- [heartmove/dsh-session-bridge](https://github.com/heartmove/dsh-session-bridge)
  — commit `78be33b86a690d135edf856f98402103653682dc`.
- [Grey0202/dsh-session-bridge](https://github.com/Grey0202/dsh-session-bridge)
  — commit `e11bd70a616661a42bdeef6fa50a3c5b0ad1ea6b`.
- DSH plugin store entry for
  [pmmxd/dsh-session-create](https://www.dshplugin.store/plugin/pmmxd/dsh-session-create).

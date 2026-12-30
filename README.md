# dsh-session-claude-code-style

[GitHub repository](https://github.com/titusfx/dsh-session-claude-code-style)

Claude Code-style workflow for DeepSeek Harness: an agent can open real
top-level Sessions, nest them under their creator in the sidebar, and return to
them through clickable child-session cards.

Let an agent open a **real main session** and hand work to it. The new session is
the same kind of conversation as the sidebar's **New Session** — visible in the
sidebar, bound to a workspace, with its own context and its own conversation
with the user. It is not a subagent, a job, or a hidden child.

This is built for work that is too large or too interactive for the current
chat: a broad audit in another project, a multi-question design session, or a
task where the user may need to answer questions in that session. Only the
initial brief, follow-ups you explicitly send, and any result the other session
sends back enter this conversation. Its full transcript stays there unless you
deliberately call `session_read`.

## Tools

| Tool | What it does |
|---|---|
| `session_create` | Create and start a top-level Session in this workspace or another workspace. Sets a sidebar title, attaches the Session to the workspace, and queues the first prompt. `requestReply` defaults to true. |
| `session_send` | Send a follow-up to a Session by exact id or exact title. `mode: "queue"` (default) waits for its next turn; `mode: "steer"` inserts at its next step boundary. `requestReply` defaults to false. |
| `session_list` | Discover other top-level Sessions: id, title, running/idle/cold status, workspace, directory. Archived Sessions, side conversations, subagents, and yourself are excluded. |
| `session_read` | Read recent user and assistant **text** without waking anyone. Reasoning, tool calls, images, and files are omitted. Supports `sinceSeq`, `beforeSeq` paging, and bounded `limit`. Clipped text exposes a `messageSeq`/`charOffset` continuation. |
| `session_wait` | Wait up to 5 minutes for a Session to become idle, request user input, or time out. Returns its newest assistant text and state. It never cancels the target. |
| `session_archive` | Clean up a finished Session: hide it from sidebar groupings while keeping its transcript restorable. Active Sessions are refused unless `stop: true`, which archives first and then requests a stop. |

### Parallel subsessions

The shared tool guidance tells the model: when the user asks to parallelize
independent work across Sessions, or wants to see and interact with each item's
own Session, call `session_create` once per item in the same turn and do not
use subagents for that request. No extra tagging step is needed: the Host
records each creator link and the Web client automatically renders the nested
sidebar row and clickable **Child session** card. Example:

> Use `session_create` for each video in parallel, so I can see and interact
> with its own video Session if I need a tweak.

## Sidebar tree and child-session cards

After a successful `session_create`, the Host writes a persistent creator link
to `<DSH_HOME>/session-orchestrator/tree.json`. The Web client fetches that map
from the authenticated same-origin `/api/session-orchestrator/tree` route every
2.5 seconds (and immediately when a new card mounts). Within each sidebar
container it moves the child's existing HoverCard row directly after its
parent row, indents it by depth, and draws a quiet tree rail. Existing
collapse/expand, drag, click and context-menu behaviour stays owned by DSH.
Grandchildren become deeper rows in the same way.

The card replaces only the `session_create` tool row. Its metadata is persisted
with the result; the rendered card shows **Child session**, the session title
and workspace, and **Open session** calls `uiWorkspace.openSession(sessionId)`.
Calls made before this version (text-only results) are parsed as a fallback and
still get a card. A failed call stays a visible compact error row.

The sidebar integration is deliberately conservative:

- A child is nested only when its row and its parent's row are managed in the
  **same Workspace group container** (or the same flat list). A child in a
  different Workspace stays in its own Workspace group, so the plugin never
  moves a React-owned node across parent containers. It still gets a card in
  the parent conversation, and its own children can nest in its group.
- Only visible rows are moved. If a Workspace or parent row is collapsed,
  archived, missing, or hidden by search, nothing is moved; rows are decorated
  again when they return.
- This is a DOM augmentation because DSH 0.3 has no slot for a nested Session
  row. It is scoped to the sidebar's `role="tree"` rows. A future DSH DOM change
  degrades to the normal flat sidebar (the Host tools are unaffected).

## Typical flow

### Offload a large task to another workspace, asynchronously

```json
{
  "workspace": "alpha",
  "title": "Audit alpha permissions",
  "prompt": "Audit the permission checks in this project. Read its AGENTS.md first. When finished, report the three highest-risk findings with file paths."
}
```

`workspace` can be an existing workspace id, an exact workspace title, or an
existing directory path. A path that is not yet registered becomes a workspace;
nonexistent directories are **not** created. Omit `workspace` to use the calling
Session's workspace.

The call returns the new `sessionId` and queues the prompt. With the default
`requestReply: true`, the new Session is told to send its final result back with
`session_send`. That reply arrives in this conversation as a message from that
Session. The calling agent does not need to wait or poll.

### Keep a conversation available for the user's answers

Create the Session with a prompt such as "Work through the migration plan in
this session; ask me whenever a decision is needed." The user can open the new
Session in the sidebar and answer there. This conversation stays lean. The new
Session's ordinary assistant replies stay there; the caller receives only what
the Session explicitly sends.

### Follow up, steer, inspect, or wait

```
session_list({ "query": "alpha" })
session_send({ "target": "Audit alpha permissions", "message": "Also check the admin routes.", "requestReply": true })
session_read({ "target": "<session-id>", "sinceSeq": 18 })
session_read({ "target": "<session-id>", "beforeSeq": 18, "limit": 4 })
session_read({ "target": "<session-id>", "messageSeq": 31, "charOffset": 4000 })
session_wait({ "target": "<session-id>", "timeoutMs": 60000 })
session_archive({ "target": "<session-id>" })
```

`session_create` and `session_send` return a `cursor`. Pass it as `afterSeq` to
`session_wait` so the wait returns only assistant output produced after that
message. Without `afterSeq`, an already-idle target returns immediately with
its latest assistant text, which may predate the call. `session_read` returns
oldest-first pages; `beforeSeq` walks to older messages and
`messageSeq` + `charOffset` continues a clipped message (each call returns up to
4000 characters). Runtime context, skill catalogs, and time snapshots are
filtered out of reads.

`session_wait` is the only tool that blocks this agent. Call it only when you
intentionally need to wait; a timeout does not cancel the other Session. If it
returns `input-required`, the user must open that Session and answer the
question or approval — the agent must not answer on the user's behalf.

## What a message looks like

Messages sent by this plugin use DSH's `agent-message` source
(`{ kind: 'agent-message', form: 'relay', senderSessionId }`). In the transcript
the model sees:

```
Session <caller-session-id> sent a message: <text>
```

That is durably attributed to the sending Session, not presented as a human
user message. A request for a report appends a short `[Reply requested]` block
telling the recipient how to send its final result back. The recipient can use
any tool it normally has, including asking the user questions in its own
Session.

To avoid acknowledgement loops, replies requested via `session_send` should use
`requestReply: false`; the `[Reply requested]` block already says this.

## Boundaries and choices

- **Top-level only.** The caller and the target must be ordinary top-level
  Sessions. A subagent caller is refused (use its own `send_message` /
  `list_agents`); subagent and side-conversation targets are refused.
- **No hidden work.** A created Session is attached to a registered Workspace
  through `sessionController.create({ workspaceId })`. It is not a subagent,
  fork, or background job.
- **Own context.** Only the brief you send and what the other Session chooses to
  send back reach this conversation. `session_read` is deliberate and returns
  visible text only.
- **No automatic watcher.** `requestReply: true` relies on the other Session
  calling `session_send`; it is a request, not a guarantee. Use `session_wait`
  or `session_read` if you need to inspect it yourself. There is no background
  task in this plugin.
- **Bounded output.** `session_read` returns at most 20 messages (4 by default),
  each clipped to 4000 characters. `session_wait` returns at most 2 assistant
  messages. Its timeout is 30 seconds by default and capped at 5 minutes.
- **Title.** When `title` is omitted, a short title is derived from the first
  prompt and written through `sessionTitle.rename` (a user-owned title, so it is
  not later overwritten by automatic title generation). Supply `title` to choose
  your own.
- **Model and preset.** The new Session uses the Host default model selection
  and the chosen `agentPreset`, just like the sidebar's New Session. This
  version does not offer per-Session model overrides. A preset that hides the
  session tools may prevent the new Session from calling `session_send` back;
  in that case the caller can still use `session_read` or `session_wait`.
- **Workspace registration.** Passing an existing, unregistered directory
  registers it as a Workspace. That is an intentional sidebar change; use an
  existing workspace id/title to avoid it. Missing directories are errors and
  are never created.
- **Cleanup is explicit.** `session_archive` hides a Session while keeping its
  transcript; it is the only lifecycle tool here. Use it only for cleanup the
  user asked for or for a Session you created for this task — ownership is not
  enforced in code. `stop: true` records the archive and then asks the Host's
  activity providers to stop work; that stop may fail or settle asynchronously,
  so it is not a confirmation of quiescence. Rename, restore, and delete stay
  in the sidebar. Send and read refuse archived Sessions. A Session you create
  remains in the sidebar until someone archives it.
- **Web augmentation is scoped.** The browser half adds indentation/nesting for
  existing sidebar rows and replaces only the `session_create` result with a
  child-session card. It does not add a `/` command, a separate panel, or a
  replacement sidebar. The sidebar tree still belongs to DSH.
- **No change to approvals or sandbox policy.** The new Session is a normal
  Session under the same Host settings.

## Installing this local bundle

This checkout is a DSH bundle. Clone the public repository:

```sh
git clone https://github.com/titusfx/dsh-session-claude-code-style.git
```

Then install the cloned directory from DSH's **Plugins → Add plugin** interface
(or with `plugin_manager` `install_bundle` pointing at it). It has no install
scripts and no third-party dependencies. Re-applying the plugin row with HMR
recomposes unchanged identifiers; a Host restart is the fallback for a changed
Host module. In this desktop profile the package is already installed from the
matching local checkout as `dsh-session-claude-code-style`.

To uninstall, use the Plugins page and remove **Agent sessions**. Existing
Session transcripts and messages remain on disk.

## Compatibility and verification

- Built for DSH `0.3.0-rc.4`, `0.3.0-rc.5`, `0.4.0-rc.1`, and `0.4.0-rc.2`
  (declared in `engines.dsh` as `^0.3.0-rc.4 || ^0.4.0-rc.1`, which accepts
  all four tested prereleases).
- Node.js `>=22.19`; no runtime package dependencies; package is ESM with a
  Host entry point and a small Web client bundle.
- `npm test` runs the offline behavior tests with a fake Host context
  (`node --test test/*.test.mjs`); the live round-trip below checked the real
  DSH services. These tests are not a substitute for host-contract testing on a
  future DSH version.
- This checkout is installed in the active `desktop` profile as
  `dsh-session-claude-code-style`; all six schemas were delivered to the calling
  model after installation and after `set_plugin` HMR recompositions.
- **Live round-trip checked on 2026-12-23** in the `deepseek-harness`
  workspace. `session_create` opened
  `session-64cccf07-f398-421c-b75b-cb40c2be81fd` ("Orchestrator self-test");
  the new Session's log record for the brief carries
  `{ kind: "agent-message", form: "relay", senderSessionId: "session-99cada47-9ecf-4d56-9704-97aa7899e72b" }`. The test Session replied
  `SESSION_OK`; `session_wait` returned `reason: idle`, cursor 24, and that text
  in 2.6 seconds. The test Session then called `session_send` back to the
  calling Session with `requestReply: false` (accepted by the Host). `session_read`
  returned only the attributed brief and the assistant's text — DSH runtime
  context / skill-catalog / time-context records were filtered out. Finally
  `session_archive` hid the test Session and `session_list` no longer showed it.
- A second live pass after the final recomposition created
  `session-aaa2583b-1909-4dde-8c3a-c3d6b3254d49` with `requestReply: false` and
  cursor 6. `session_wait` with `afterSeq: 6` returned only its
  `SESSION_OK_2` assistant message at seq 16 (cursor 18), and the Session was
  archived. This checked the new-output cursor behavior on the live Host.
- A hierarchy live pass created
  `session-82ebb17c-d28d-4f3d-9cd6-171072fc13b8` in the parent's workspace;
  `tree.json` recorded its parent as
  `session-99cada47-9ecf-4d56-9704-97aa7899e72b`, and after reload the client
  slot registry showed the `session_create` toolview occupant active. The
  child answered `HIERARCHY_OK` and was archived after the check.
- The final live DOM check then created
  `session-7905c07d-72d5-4d10-b816-36ea7d9388dc` ("Hierarchy UI self-test").
  The page's own `ui-report.json` — written by the Web client after decorating
  the real sidebar — reported `nested: 1`, the child with
  `parentId: session-99cada47-9ecf-4d56-9704-97aa7899e72b` and
  `indent: 18px`, immediately after its parent in the DOM row order. It also
  reported `cards: 5` / `cardButtons: 4` in the mounted conversation, proving
  that the custom `session_create` child-session cards rendered. The child
  answered `TREE_UI_OK`; it was then archived, which removed its sidebar row.
  After that cleanup the diagnostic naturally reads `nested: 0` again because
  the test child row is no longer visible.
- **DSH 0.3.0-rc.5 compatibility pass (2026-12-23).** After the app update,
  `cordis_inspect` `Runtime.getVersion` returned `0.3.0-rc.5`; the plugin was
  still loaded from the existing profile without a version exemption. The
  upstream rc.5 notes mention only pwsh `description` compatibility and shell
  timeout-status display; the source diff for this plugin's relevant packages
  showed no Host API break (the toolview change was confined to the stock bash
  terminal card). All 23 tests passed. A live Session
  `session-3449199c-f77b-4968-aadc-5bb20742a768` answered `RC5_OK`; a
  `session_send` follow-up produced `RC5_SEND_OK`; `session_read` and
  `session_wait` returned both texts. A second Session
  `session-1a2233db-9bb3-45f4-bd45-ee08ca54ec15` answered `RC5_CARD_OK`; the
  page's `ui-report.json` reported `nested: 2`, `cards: 7`, `cardButtons: 6`,
  with both test children immediately after the parent at `indent: 18px`.
  Both test Sessions were then archived. No plugin code fix was required for
  rc.5; the compatibility record and client diagnostics were updated.
- **DSH 0.4.0-rc.1 / rc.2 compatibility pass (2026-12-30).** DSH 0.4 removed
  `Workspace.path`: a workspace's directory now lives in its default
  environment. `session_create` now resolves the path through
  `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`,
  with the `workspace.path` fallback kept for DSH 0.3; basename matching and
  error listings use the same helper. The remaining Host and client contracts
  this plugin uses are unchanged in 0.4. The rc.1→rc.2 package diff changed
  only unrelated chat fork-button and Windows sidebar/frame CSS details; the
  official notes list a file-mode fix and a fork-button fix.
- **Live check on isolated DSH 0.4.0-rc.2.** A fresh `DSH_HOME`, a temporary
  workspace, and a scripted local mock Messages model exercised the real Web
  UI and Host without the desktop profile. All six tools were called from a
  test parent Session: `session_create` returned the environment-backed
  workspace path and created `Compat 0.4.0-rc.2 self-test`
  (`session-457f1ca1-0b0c-40f8-ae39-356377042c91`); its log shows `MOCK_CHILD_OK`,
  `session_list` found it, and `session_send` queued a follow-up. `session_wait`
  returned idle with both `MOCK_CHILD_OK` texts, `session_read` returned the
  peer-attributed texts, and `session_archive` archived only that child. All
  six tool results in the parent log had `isError: false`. Before archival the
  page's own `ui-report.json` reported `nested: 1` at `indent: "18px"`,
  `cards: 1`, `cardButtons: 1`, `visibility: "visible"`, and `treeFetch` HTTP
  200; after all isolated test Sessions were archived it reported `nested: 0`
  and `rows: []`. An isolated 0.4.0-rc.1 pass also booted the bundle and Web
  client, posted the tree diagnostic, and completed a regular mock-model turn
  before that runtime was updated to rc.2.
- `npm test` covers the sidebar DOM ordering/indentation logic with a fake DOM
  and the Host hierarchy route with a fake web-server registration
  plus both legacy `workspace.path` and DSH 0.4 environment-backed workspace
  shapes (**25 tests passing**).
- The profile also contains the unrelated `dsh-session-relocate` plugin; it was
  not modified.

The 0.4 pass used a headless Chromium screenshot plus the page's own DOM
diagnostic; no desktop GUI automation or pixel-diff review was performed. The
earlier live checks used the active client slot occupant and DOM report.
Metadata paths, locale JSON and the SVG were inspected locally.

The Web client writes its latest sidebar/card observation to
`<DSH_HOME>/session-orchestrator/ui-report.json` through the authenticated
`/api/session-orchestrator/ui-report` route. It contains row ids, order, depth
and card counts, plus visibility/focus and tree-fetch for diagnosing a hidden
or background window. It is useful for re-checking this DOM integration after
a future DSH sidebar change.

## Compatibility automation

The public repository includes `.github/workflows/ci.yml` (Node 22/24 tests on
every push) and `.github/workflows/dsh-compat-check.yml` (daily 08:15 UTC). The
latter checks both the `latest` and `next` npm dist-tags of `@deepseek-ai/dsh`
against `compatibility.dshReleases` and opens one GitHub issue titled
`DSH compatibility check: <version>` for each untested version. Watching
`next` matters: the Desktop installed rc.5 from that channel while `latest`
still pointed at rc.4.

A scheduled DSH session (`new_once`, daily 09:00 Europe/Madrid) reads
[`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) and [`AGENTS.md`](AGENTS.md),
checks the new DSH APIs, adapts code if necessary, updates the declared
compatible version, runs tests, pushes, tags, and closes the matching issue.
See `docs/COMPATIBILITY.md` for the exact checklist and guardrails.

The plugin metadata is in `locale/en.json` and `locale/zh.json`; the icon is
`icon.svg`. No optional detail document is declared, so DSH uses this README as
the plugin detail page.

## Research and provenance

Before writing this local plugin, the existing DSH session-orchestration options
were reviewed. The comparison, links, licenses, and reasons for not installing
any of them are in [`docs/RESEARCH.md`](docs/RESEARCH.md). This implementation
also follows the built-in `@deepseek-ai/dsh-tool-session-control` pattern for
`agent-message` provenance and the projection/title-reading approach used by
`LaoYueHanNi/dsh-session-tools` (MIT). It is a local, focused implementation,
not an installed upstream package.

## License

MIT. See [`LICENSE`](LICENSE).

# Changelog

## 0.2.3 — 2026-12-23

- Tightened the shared tool guidance and `session_create` description: when the
  user asks for parallel work across Sessions or to see and interact with each
  item's own Session, call `session_create` once per item in the same turn and
  do not use subagents. The text now states that successful calls automatically
  create the sidebar nesting and the clickable Child session card.

## 0.2.2 — 2026-12-23

- Verified against DSH `0.3.0-rc.5`; requested compatibility record now lists
  both `0.3.0-rc.4` and `0.3.0-rc.5`. The existing `engines.dsh` range already
  accepts rc.5, and the plugin loaded after the app update without a fix.
- Live rc.5 check exercised create, send, wait, read, list, archive, the nested
  sidebar row, and mounted child-session cards (23 offline tests also pass).
- Client diagnostic now records visibility/focus, origin, and tree-fetch status
  so a hidden-window refresh path is visible.
- Compatibility automation watches both `latest` and `next` npm dist-tags and
  runs its npm lookup on Windows as well as GitHub's Linux runners.

## 0.2.1 — 2026-12-23

- Sidebar hierarchy: sessions created by `session_create` are nested under their
  creator and indented by depth inside the same Workspace group (or flat list).
- Persistent creator links at `<DSH_HOME>/session-orchestrator/tree.json`, served
  to the Web client through the authenticated same-origin
  `/api/session-orchestrator/tree` route.
- `session_create` results now carry `presentationMeta`; the Web client replaces
  the generic tool row with a full clickable **Child session** card that opens
  the child through `uiWorkspace.openSession()`. Older text-only results are
  parsed as a fallback so cards work for earlier calls too.
- Client module registered as a web bundle. Host/client source remains
  dependency-free; 23 host/client tests pass.
- Client-side DOM diagnostic report confirms the live sidebar nested the child
  row directly after its parent and that the custom session card is mounted.

## 0.1.0 — 2026-12-23

- Initial local build for DSH 0.3.0-rc.4.
- `session_create`: real top-level Session, joined to a registered Workspace, with
  a first prompt attributed as `agent-message`.
- `session_send`, `session_list`, `session_read`, `session_wait`.
- `session_archive`: cleanup for finished Sessions, with an opt-in `stop` for
  active work.
- Explicit reply request; no polling or background watcher.
- Source-provenance and failure-path tests.
- Applied review fixes: cancellation-aware mutation paths; explicit
  `stopRequested` archive result; counted-paging and clipped-text continuation
  for `session_read`; a baseline cursor on create/send; scoped tool guidance;
  effective working-directory display; runtime-context filtering.

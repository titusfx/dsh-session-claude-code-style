# Changelog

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

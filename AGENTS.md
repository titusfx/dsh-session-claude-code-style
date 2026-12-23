# Working in dsh-session-claude-code-style

This is a public DeepSeek Harness (DSH) plugin repository:
<https://github.com/titusfx/dsh-session-claude-code-style>.

Read `README.md`, `docs/RESEARCH.md` and `docs/COMPATIBILITY.md` before
changing behavior. The current verified DSH release is recorded in
`package.json` → `compatibility.dshReleases`; `engines.dsh` is the load gate.

## Fast checks

```sh
npm test          # 23 Node tests; no npm install, no runtime dependencies
npm pack --dry-run --json
```

The tests use a fake Host and a fake DOM. They do not prove a new DSH release
is compatible. For a compatibility claim, also inspect the published DSH
package sources and (when safe) exercise the live Host. Record what was
actually run; never call a version compatible on tests alone if the APIs
changed.

## Layout

- `index.js` — Host plugin: six tools, creator-link store, web-server routes.
  It imports Node built-ins only on purpose: a locally linked profile cannot
  resolve `@deepseek-ai/*` from this directory at runtime.
- `lib/client.js` — lazy-CJS browser bundle (`window.__ModuleLoader__.load`):
  sidebar tree decoration, the `session_create` card, DOM diagnostic.
- `test/` — Host contract-ish tests and client DOM/rewiring tests.
- `docs/COMPATIBILITY.md` — how to handle a new DSH release.
- `.github/workflows/` — test CI and the daily upstream-release issue opener.

## Traps that already cost us time

1. **`sessionController.prompt` is the wrong send path for peer messages.**
   It records source `{kind:'user'}`. Use `agent.followup()` / `agent.steer()`
   with a frozen user-role message whose source is
   `{kind:'agent-message', form:'relay', senderSessionId}` (see
   `peerMessage` in `index.js`).
2. **Agent messages do not trigger normal human auto-titling.** Call
   `sessionTitle.rename()` with a title derived from the prompt or the caller.
3. **`sessionQuery.listSessions()` includes subagent/side rows.** Filter
   `origin === 'subagent' || origin === 'side'` and honor
   `workspaceRegistry.archivedSessionIds` before presenting a target.
4. **`sessionQuery.readSurface()` includes context snapshots in user-role
   messages** (`runtime-context`, `skill-catalog`, `time-context`). Only
   `source.kind === 'user'` and `'agent-message'` are conversation text.
5. **DSH's sidebar has no nested-session slot.** `lib/client.js` moves only
   the existing HoverCard wrapper within one shared container (same
   workspace group or flat list). Never move a React-owned row across
   workspace-group containers; children in different workspaces stay in
   their own group.
6. **The sidebar integration is marked by `data-row-key="session:<id>"`.** If
   DSH changes that DOM contract, the safe fallback is a normal flat sidebar.
   `ui-report.json` is written by the page after decoration and makes this
   check visible without a screenshot.
7. **The client bundle is not ESM and its loader id must equal the package
   name.** After a host/client edit, call `plugin_manager` `set_plugin` on
   `include:session-orchestrator`; the client HMR poll is 500 ms. If an icon
   or old conversation result predates `presentationMeta`, the card falls back
   to parsing the text.
8. **Working state lives in `DSH_HOME`, not the repo**:
   `<DSH_HOME>/session-orchestrator/tree.json` and `ui-report.json`. Do not
   delete them; they hold only session-id relations/counts.
9. **No destructive cleanup inside automation.** Never archive, delete, or
   stop unrelated user sessions. If a compatibility test needs a Session,
   give it an obvious title and archive only that Session when done.
10. **`latest` is not always what the Desktop is running.** rc.5 shipped on
    `next` while `latest` remained rc.4. Check both dist-tags and the running
    `cordis_inspect` Runtime version before saying there is no DSH update.
11. **A hidden Desktop window pauses sidebar polling.** After an app restart
    the client report can show `visibility: "hidden"` and old parent marks
    until the window is visible or the plugin row is reloaded. The report's
    `treeFetch` status distinguishes that from a real route failure.

## Publishing a change

1. Run `npm test` and `npm pack --dry-run --json`.
2. Bump the package version (minor for a feature/compatibility change).
3. Update `compatibility.dshReleases`; broaden `engines.dsh` only after the
   compatibility check passes. Keep README and `docs/COMPATIBILITY.md` honest.
4. Commit to `main`, push, and add a matching `v<version>` tag/release.
5. Close the corresponding `DSH compatibility check: <version>` issue when
   one exists.

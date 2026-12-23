# DSH compatibility automation

The plugin is verified against DeepSeek Harness `0.3.0-rc.4` and `0.3.0-rc.5`.
Two independent checks watch for new upstream versions:

1. **GitHub Actions → `.github/workflows/dsh-compat-check.yml`** runs daily
   (08:15 UTC) and on `workflow_dispatch`. It reads the exact versions in
   `package.json` → `compatibility.dshReleases`. Each of npm's `latest` and
   `next` dist-tags that is not in that list gets one GitHub issue titled
   `DSH compatibility check: <version>`. (`next` matters: the Desktop moved to
   rc.5 from `next` while `latest` still pointed at rc.4.)
2. **A scheduled DSH session** (created with `schedule_create`, `new_once`
   target) wakes daily to perform the actual check/fix/version update using
   this checklist and `AGENTS.md`.

## Checklist for a new DSH version

1. **Find the new version.** Run `npm view @deepseek-ai/dsh dist-tags --json`
   and check both `latest` and `next`. Also ask the running Host for
   `cordis_inspect` → Runtime → `getVersion` and check that actual version.
   Compare all of them with `compatibility.dshReleases` and open compatibility
   issues. No untested version → report "no DSH update" and stop; do not touch
   files or versions.
2. **Read the changes.** Check the official DSH release notes and inspect the
   changed published package sources/types. At minimum verify the APIs this
   plugin uses:
   - Host: `sessionController.create`, `resolveAgent`, `wait`, `archive`;
     `sessionQuery.listSessions`, `readSurface`; `sessionTitle.rename`;
     `workspaceRegistry.list`, `get`, `create`, `archivedSessionIds`;
     `sessionProjections.getProjections[FromCache]`; `ctx.webServer.register`;
     optional `workingDirectory.get`.
   - Client: `tool.call.toolview` keyed slot; occupancy/injection shape;
     `uiWorkspace.openSession`; `ctx.locale.register`; client module
     `__ModuleLoader__.load`; the sidebar row DOM contract
     (`[role="tree"] [data-row-key^="session:"]` inside a HoverCard wrapper).
   - `@deepseek-ai/dsh-tools` definitions: `output.render/presentationMeta`,
     `timeoutMs`, `guidance`, and whether raw JSON-Schema parameters are still
     accepted.
3. **Run** `npm test` and `npm pack --dry-run --json`.
4. **Verify against the real new DSH when feasible.** Prefer an isolated
   package/profile check; if a live test is needed, use an obvious temporary
   title, keep to text-only replies, and archive only that test Session.
   State the exact evidence; do not call it live-verified otherwise.
5. **Decide:**
   - **Code still works unchanged** → add the new exact version to
     `compatibility.dshReleases` (compatible) and make sure `engines.dsh`
     admits it; widen that range only if needed so the plugin can load there.
     Update README/CHANGELOG.
   - **Something broke** → fix Host/client code & tests, run the checks, bump
     the package version (minor), add the new version as compatible, widen
     `engines.dsh` only then. Never claim compatibility before it is tested.
6. Commit to `main`, push, tag/release the version (`gh release create`), and
   close the matching issue `DSH compatibility check: <version>` with the
   commit/release link.

## Rules

- Never install a third-party DSH plugin as part of this automation.
- Never touch unrelated Sessions, workspace registrations, or credentials.
- Keep the plugin's zero-runtime-dependency design and Node-built-in-only
  Host imports.
- Do not remove safety checks just to make a compatibility test pass.
- The GitHub issue is a reminder only; the DSH scheduled session does the fix.
- After a Desktop restart the window can be hidden, in which case the sidebar
  polling is paused until it becomes visible again; the `ui-report.json`
  `visibility` / `treeFetch` fields distinguish this from a real UI failure.

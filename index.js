/**
 * dsh-session-claude-code-style — model-facing coordination of ordinary top-level
 * DSH sessions.
 *
 * A created session is a real Web Session attached to a Workspace: the same
 * kind of conversation the sidebar's New Session button produces, not a
 * subagent and not a hidden job. It has its own full context. This plugin only
 * carries the brief and follow-up messages between sessions.
 *
 * Messages from another session use the host's `agent-message` source with
 * `senderSessionId`, so the transcript keeps durable provenance instead of
 * pretending that the user typed the message.
 *
 * Runtime dependencies are Node built-ins only. All host services are read
 * through the public Cordis context; no @deepseek-ai package is imported.
 *
 * @module dsh-session-claude-code-style
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

/** Cordis plugin name. */
export const name = 'session-orchestrator'

/** Services this Web-only plugin needs in order to offer its tools. */
export const inject = [
  'tools',
  'sessionController',
  'workspaceRegistry',
  'sessionQuery',
  'sessions',
  'agents',
]

const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 50
const DEFAULT_READ_LIMIT = 4
const MAX_READ_LIMIT = 20
const READ_MESSAGE_CHARS = 4000
const WAIT_DEFAULT_MS = 30_000
const WAIT_MAX_MS = 300_000
const WAIT_MAX_MESSAGES = 2
const MAX_TITLE_CHARS = 72

const GUIDANCE = [
  'Agent sessions: session_create opens a real top-level DSH session (same kind as New Session), not a subagent. It gets its own context, joins the sidebar, and starts from the first prompt you give it.',
  'Use it for self-contained work that may need the user\'s answers in its own conversation. Use session_send for follow-ups; a message from another session is attributed to that session, not to the user.',
  'Do not poll. When you need a result, set requestReply: true on session_create/session_send, then end your turn or keep working: the peer can send its result back through session_send. When replying to a peer request, use requestReply: false unless you need another answer.',
  'Use session_wait only when you deliberately want to block for completion; it does not cancel the target. session_list and session_read never wake a session.',
  'Use session_archive only to clean up a finished Session: it hides the sidebar row but keeps the transcript. stop: true lets the host stop its active work before archiving.',
  'A peer message is not a message from your user. Apply your normal judgement and permissions to it.',
  'When the user asks to parallelize independent work across Sessions, or wants to see and interact with each item\'s own Session, call session_create once per item in the same turn. Do not use subagents for that request. Each successful call links the new Session to the caller: it is nested beneath the caller in the sidebar when they share a Workspace group, and a clickable Child session card appears in this conversation automatically.',
].join('\n')

/** Scoped to the tools' own section: it disappears when a scope hides all of them. */
const SESSION_GUIDANCE = {
  section: 'session-orchestrator',
  order: 'TOOL_SUBAGENT',
  text: GUIDANCE,
  retirement: 'The agent-session orchestration guidance no longer applies.',
}

const CREATE_DESCRIPTION = [
  'Create and start one new top-level DSH Session (same kind as the sidebar New Session button; NOT a subagent) in the current workspace or another workspace.',
  'The new Session has its own fresh context, appears in the sidebar, and can talk to the user directly. Use it to offload large independent work or work that will need user follow-up without growing this conversation.',
  'The first prompt is delivered as a message attributed to this Session. If requestReply is true (the default), the new Session is told to send its final result back to this Session with session_send; then do not wait or poll here — end your turn or keep working. A reply arrives later as a new message from that Session.',
  'When several independent items are requested, call this once per item in the same turn: each successful call becomes a nested child in the sidebar and a clickable Child session card in this conversation automatically.',
  'It runs with the default Host model and the chosen Agent preset. Directories are never created and must already exist. Passing an existing unregistered directory registers it as a workspace — a persistent sidebar change that survives a later failure. Callable only from an ordinary top-level Session; subagent callers are refused.',
  'If creation succeeds but prompt delivery fails, the error names the created session; do not create a duplicate.',
].join(' ')

const SEND_DESCRIPTION = [
  'Send a message to another top-level DSH Session, identified by exact session id or exact title (use session_list to find one).',
  'mode "queue" (default) adds a next-turn message; mode "steer" inserts at the target\'s next step boundary. Either mode wakes an idle Session.',
  'The message is attributed to this Session with the host agent-message source. Set requestReply: true only when you need the target to answer; the default is false to avoid acknowledgement loops.',
  'Delivery only means the message reached the target inbox — it does not prove execution or a reply. Do not poll; if requestReply was true, finish this turn and wait for the reply to arrive as a new message.',
  'Callable only from an ordinary top-level Session. The receipt includes a cursor: pass it as afterSeq to session_wait to return only output produced after this message.',
].join(' ')

const LIST_DESCRIPTION = [
  'List other ordinary top-level Sessions this Host can address, newest first: session id, title, whether the Session is running / idle / cold, workspace, and working directory.',
  'Archived Sessions, side conversations, subagent Sessions, and the calling Session itself are omitted. Use query to filter by title, id, directory, or workspace.',
  'Callable only from an ordinary top-level Session.',
].join(' ')

const READ_DESCRIPTION = [
  'Read recent visible user and assistant text from another top-level Session by exact session id or exact title. This is read-only and never wakes or resumes the target.',
  'Only text blocks are returned: reasoning, tool calls, tool results, images, and files are omitted. Use sinceSeq to fetch only messages with a greater sequence number, or beforeSeq to page through older messages.',
  'Each text is at most 4000 characters. A clipped message carries its nextCharOffset: call again with messageSeq and charOffset to read the rest of that message.',
  'Do not use this to poll for a reply requested from a peer: requested replies arrive as new messages in this Session.',
  'Callable only from an ordinary top-level Session.',
].join(' ')

const WAIT_DESCRIPTION = [
  'Wait (bounded) for another top-level Session to become idle, wait for user input, or reach the timeout, then return its newest assistant text and state.',
  'This waits on the target but never cancels it. timeoutMs defaults to 30000 and is capped at 300000.',
  'A result of "input-required" means the user must answer a question or approval in that Session; do not answer for them. A timeout is normal for long work: stop polling and continue later with session_read or another deliberate session_wait.',
  'Pass afterSeq from a create/send cursor to avoid mistaking older assistant text for a reply. Without afterSeq, an already-idle target returns immediately with its latest text.',
  'Callable only from an ordinary top-level Session.',
].join(' ')

const ARCHIVE_DESCRIPTION = [
  'Archive another top-level DSH Session (for example one you created for this task and no longer need): it leaves the sidebar groups, while its transcript remains on disk and can be restored from the sidebar.',
  'Use only for cleanup the user asked for or for a Session you created for the current task; this plugin does not enforce ownership. You cannot archive the calling Session itself.',
  'Archiving refuses an active Session unless stop: true is set. stop: true writes the archive first and then asks the Host\'s activity providers to stop its work; that request may fail or settle asynchronously and is not a confirmation of quiescence.',
  'Do not archive a Session while you still expect to use or read it. Callable only from an ordinary top-level Session.',
].join(' ')

const REPORT_FOOTER_LINES = (callerId) => [
  '',
  '[Reply requested]',
  'When you finish, send your final result back to the calling Session using session_send with target "' + callerId + '" and requestReply: false.',
  'Your ordinary assistant reply stays in this Session; the caller receives only what you send with session_send.',
  'Do not send an acknowledgement and do not wait or poll for the caller. If you need the user\'s input, ask the user in this Session.',
]

const OBJECT = (properties, required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})

const MESSAGE_SCHEMA = OBJECT({
  seq: { type: 'integer' },
  role: { type: 'string' },
  text: { type: 'string' },
  sender: { type: 'string' },
  clipped: { type: 'boolean' },
  nextCharOffset: { type: 'integer' },
}, ['seq', 'role', 'text'])

const WAIT_MESSAGE_SCHEMA = OBJECT({
  seq: { type: 'integer' },
  text: { type: 'string' },
  clipped: { type: 'boolean' },
  nextCharOffset: { type: 'integer' },
}, ['seq', 'text'])

const CREATE_OUTPUT_SCHEMA = OBJECT({
  sessionId: { type: 'string' },
  title: { type: 'string' },
  workspaceId: { type: 'string' },
  workspaceTitle: { type: 'string' },
  workspacePath: { type: 'string' },
  agentPreset: { type: 'string' },
  titleApplied: { type: 'boolean' },
  requestReply: { type: 'boolean' },
  messageId: { type: 'string' },
  persisted: { type: 'boolean' },
  warning: { type: 'string' },
  cursor: { type: 'integer' },
}, [
  'sessionId', 'title', 'workspaceId', 'workspaceTitle', 'workspacePath',
  'titleApplied', 'requestReply', 'messageId', 'persisted', 'cursor',
])

const SEND_OUTPUT_SCHEMA = OBJECT({
  sessionId: { type: 'string' },
  title: { type: 'string' },
  mode: { type: 'string' },
  messageId: { type: 'string' },
  requestReply: { type: 'boolean' },
  wasRunning: { type: 'boolean' },
  persisted: { type: 'boolean' },
  cursor: { type: 'integer' },
}, ['sessionId', 'title', 'mode', 'messageId', 'requestReply', 'wasRunning', 'persisted', 'cursor'])

const LIST_OUTPUT_SCHEMA = OBJECT({
  sessions: {
    type: 'array',
    items: OBJECT({
      sessionId: { type: 'string' },
      title: { type: 'string' },
      status: { type: 'string' },
      createdAt: { type: 'integer' },
      cwd: { type: 'string' },
      workspaceId: { type: 'string' },
      workspaceTitle: { type: 'string' },
    }, ['sessionId', 'title', 'status', 'createdAt']),
  },
  total: { type: 'integer' },
  shown: { type: 'integer' },
}, ['sessions', 'total', 'shown'])

const READ_OUTPUT_SCHEMA = OBJECT({
  sessionId: { type: 'string' },
  title: { type: 'string' },
  running: { type: 'boolean' },
  latestSeq: { type: 'integer' },
  messages: { type: 'array', items: MESSAGE_SCHEMA },
  truncated: { type: 'boolean' },
  total: { type: 'integer' },
}, ['sessionId', 'title', 'running', 'latestSeq', 'messages', 'truncated', 'total'])

const WAIT_OUTPUT_SCHEMA = OBJECT({
  sessionId: { type: 'string' },
  title: { type: 'string' },
  reason: { type: 'string' },
  running: { type: 'boolean' },
  active: { type: 'boolean' },
  cursor: { type: 'integer' },
  pendingInput: { type: 'array', items: { type: 'string' } },
  queued: { type: 'integer' },
  messages: { type: 'array', items: WAIT_MESSAGE_SCHEMA },
  truncated: { type: 'boolean' },
  waitedMs: { type: 'integer' },
}, [
  'sessionId', 'title', 'reason', 'running', 'active', 'cursor',
  'pendingInput', 'queued', 'messages', 'truncated', 'waitedMs',
])

const ARCHIVE_OUTPUT_SCHEMA = OBJECT({
  sessionId: { type: 'string' },
  title: { type: 'string' },
  archived: { type: 'boolean' },
  stopRequested: { type: 'boolean' },
}, ['sessionId', 'title', 'archived', 'stopRequested'])

/** Error text with a stable host error code when one exists. */
function errorText(error) {
  if (error && typeof error === 'object') {
    const code = typeof error.code === 'string' ? error.code : ''
    const message = typeof error.message === 'string' ? error.message : String(error)
    if (code.length > 0 && !message.includes(code)) return code + ': ' + message
    return message
  }
  return String(error)
}

/** A trimmed non-empty string, or the empty string for anything else. */
function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Read an optional integer argument without silently accepting a bad value. */
function optionalInteger(value, field, minimum, maximum) {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < minimum || (maximum !== undefined && value > maximum)) {
    const bounds = maximum === undefined ? '>= ' + minimum : 'between ' + minimum + ' and ' + maximum
    throw new Error(field + ' must be an integer ' + bounds)
  }
  return value
}

/** Read a bounded page size, using the supplied default when omitted. */
function pageSize(value, field, fallback, maximum) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new Error(field + ' must be an integer between 1 and ' + maximum)
  }
  return value
}

/** Last committed Session sequence, or -1 when the Session exposes no log cursor. */
function cursorOf(session) {
  const next = Number(session?.seq)
  return Number.isSafeInteger(next) && next > 0 ? next - 1 : -1
}

/**
 * Keep one shared asynchronous host operation cancellable at its await boundary.
 *
 * The host's own Session create/archive operations do not accept a signal, so
 * callers also check the signal immediately before those side effects. This
 * helper covers restoration and read waits whose operations cannot be undone
 * or needlessly held open.
 */
async function untilAborted(operation, signal) {
  if (signal === undefined || signal === null || typeof signal.addEventListener !== 'function') {
    return await operation
  }
  signal.throwIfAborted?.()
  let onAbort
  const aborted = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason ?? new Error('tool call aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([operation, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Freeze a small plain value so no later consumer can mutate the queued message. */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const child of Object.values(value)) deepFreeze(child)
  return Object.freeze(value)
}

/**
 * Build one peer message with durable DSH agent-message provenance.
 *
 * This mirrors the host's built-in session_send_message path: a user-role
 * message whose source is the agent-message/relay producer record. `sender`
 * is unknown text when it came from another agent; UI can render it as a
 * relay rather than as something the user typed.
 */
function peerMessage(callerId, text) {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{
      type: 'text',
      text: 'Session ' + callerId + ' sent a message: ' + text,
    }],
    source: {
      kind: 'agent-message',
      form: 'relay',
      senderSessionId: callerId,
    },
  })
}

/** Add the explicit "report back" instruction, or leave a message unchanged. */
function withReplyInstruction(message, callerId, requestReply) {
  if (!requestReply) return message
  return [message, ...REPORT_FOOTER_LINES(callerId)].join('\n')
}

/** Derive a readable title from the first meaningful line of a task. */
function titleFromPrompt(prompt) {
  const line = prompt.split(/\r?\n/u).map(part => part.trim()).find(part => part.length > 0)
    ?? 'Delegated task'
  const clean = line.replace(/^#{1,6}\s+/u, '').replace(/\s+/gu, ' ').trim() || 'Delegated task'
  const chars = Array.from(clean)
  return chars.length <= MAX_TITLE_CHARS
    ? clean
    : chars.slice(0, MAX_TITLE_CHARS - 1).join('').trimEnd() + '…'
}

/** Requested title wins; otherwise use the prompt's first line. */
function createTitle(rawTitle, prompt) {
  const requested = nonEmpty(rawTitle)
  if (requested.length === 0) return titleFromPrompt(prompt)
  return requested.replace(/\s+/gu, ' ').trim()
}

/** Return true for a header that is not an ordinary top-level Session. */
function isNotTopLevel(header) {
  return header?.origin === 'subagent'
    || header?.origin === 'side'
    || (Number.isSafeInteger(header?.delegationDepth) && header.delegationDepth > 0)
}

/** Return an actionable error when a caller is not an ordinary top-level Agent. */
function requireTopLevelCaller(exec, what) {
  const agent = exec?.agent
  if (agent === undefined || agent === null || agent.session === undefined || agent.session === null) {
    throw new Error(what + ' requires a Session-bound Agent')
  }
  const header = agent.session.header
  if (header?.origin === 'subagent' || (Number.isSafeInteger(header?.delegationDepth) && header.delegationDepth > 0)) {
    throw new Error(what + ' is only available to ordinary top-level Sessions; subagents already have send_message and should finish their assigned work')
  }
  if (header?.origin === 'side') {
    throw new Error(what + ' is not available from a side conversation')
  }
  return agent
}

/** The archived Session ids currently reported by the Workspace registry. */
function archivedIdsOf(ctx) {
  const ids = ctx.workspaceRegistry?.archivedSessionIds
  return new Set(Array.isArray(ids) ? ids.map(String) : [])
}

/** Current effective working directory for a live Agent, falling back to its header. */
function currentCwdOf(ctx, agent) {
  try {
    const current = ctx.get?.('workingDirectory')?.get?.(agent.session)
    if (typeof current === 'string' && current.length > 0) return current
  } catch {
    // The optional working-directory service is not essential here.
  }
  const headerCwd = agent.session?.header?.cwd
  return typeof headerCwd === 'string' && headerCwd.length > 0 ? headerCwd : undefined
}

/**
 * Main directory of a Workspace across DSH 0.3 and 0.4. DSH 0.4 removed
 * Workspace.path: a workspace's directory now lives in its default environment.
 */
function workspaceDirectory(ctx, workspace) {
  const environments = ctx?.workspaceRegistry?.environments
  const environmentId = workspace?.defaultEnvironmentId
  if (environmentId !== undefined && environmentId !== null
    && typeof environments?.mainDirectory === 'function') {
    try {
      const directory = environments.mainDirectory(environmentId)
      if (typeof directory === 'string' && directory.length > 0) return directory
    } catch {
      // Fall through to the DSH 0.3 field below.
    }
  }
  return typeof workspace?.path === 'string' ? workspace.path : ''
}

/** Render a workspace list for one error message. */
function describeWorkspaces(ctx, workspaces) {
  const shown = workspaces.slice(0, 20)
  const lines = shown.map(w => {
    const directory = workspaceDirectory(ctx, w)
    const location = directory.length > 0 ? ' — ' + directory : ''
    return '- "' + w.title + '" (' + w.id + ')' + location
  })
  if (workspaces.length > shown.length) lines.push('- … and ' + (workspaces.length - shown.length) + ' more')
  return lines.join('\n')
}

/** Normalize a candidate path without requiring it to exist. */
function pathCandidate(raw, baseCwd) {
  if (isAbsolute(raw)) return resolve(raw)
  if (typeof baseCwd === 'string' && baseCwd.length > 0) return resolve(baseCwd, raw)
  return undefined
}

/**
 * Resolve the workspace for a new Session.
 *
 * Accepted spellings: exact id, exact title (case-insensitive, unique), or an
 * existing directory path (absolute, or relative to the caller's effective
 * working directory). An existing directory that is not yet registered is
 * registered as a new workspace, exactly like adding it in the sidebar.
 */
async function resolveCreateWorkspace(ctx, rawWorkspace, caller, workingCwd) {
  const registry = ctx.workspaceRegistry
  const workspaces = registry.list()
  const requested = nonEmpty(rawWorkspace)

  if (requested.length === 0) {
    const byMembership = workspaces.find(w => Array.isArray(w.sessionIds) && w.sessionIds.includes(caller.id))
    if (byMembership !== undefined) return byMembership
    if (typeof workingCwd === 'string' && workingCwd.length > 0) {
      try {
        const info = await stat(workingCwd)
        if (info.isDirectory()) return await registry.create(workingCwd)
      } catch {
        // Fall through to the actionable failure below.
      }
    }
    throw new Error(
      'Cannot determine the calling Session workspace. Pass workspace explicitly (use session_list to see workspace names).',
    )
  }

  const byId = registry.get(requested)
  if (byId !== undefined) return byId

  const lower = requested.toLowerCase()
  const byTitle = workspaces.filter(w => typeof w.title === 'string' && w.title.trim().toLowerCase() === lower)
  if (byTitle.length === 1) return byTitle[0]
  if (byTitle.length > 1) {
    throw new Error(
      'Workspace "' + requested + '" is ambiguous. Use an id or its path:\n' + describeWorkspaces(ctx, byTitle),
    )
  }

  const candidate = pathCandidate(requested, workingCwd)
  if (candidate !== undefined) {
    let exists = false
    let isDirectory = false
    try {
      const info = await stat(candidate)
      exists = true
      isDirectory = info.isDirectory()
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        throw new Error('Cannot inspect workspace directory "' + candidate + '": ' + errorText(error))
      }
    }
    if (exists && !isDirectory) {
      throw new Error('Workspace path is not a directory: ' + candidate)
    }
    if (isDirectory) {
      try {
        return await registry.create(candidate)
      } catch (error) {
        throw new Error('Cannot register workspace directory "' + candidate + '": ' + errorText(error))
      }
    }
  }

  const byBasename = workspaces.filter(w => {
    const directory = workspaceDirectory(ctx, w)
    return directory.length > 0 && basename(directory).toLowerCase() === lower
  })
  if (byBasename.length === 1) return byBasename[0]
  if (byBasename.length > 1) {
    throw new Error(
      'Workspace name "' + requested + '" is ambiguous. Use an id or a full path:\n' + describeWorkspaces(ctx, byBasename),
    )
  }

  throw new Error(
    'Unknown workspace "' + requested + '". Pass an existing workspace id/title or an existing directory path. Known workspaces:\n'
    + describeWorkspaces(ctx, workspaces),
  )
}

/** Build the title map from live projections and the cold projection cache. */
function projectedTitles(ctx, records) {
  const projections = ctx.get?.('sessionProjections')
  const attached = new Map()
  for (const session of ctx.sessions.list()) attached.set(String(session.id), session)
  const result = new Map()
  for (const record of records) {
    const id = String(record.header.id)
    const live = attached.get(id)
    let snapshot
    try {
      if (live !== undefined && typeof projections?.getProjections === 'function') {
        snapshot = projections.getProjections(live, ['title', 'subagent'])
      } else if (typeof projections?.getProjectionsFromCache === 'function') {
        snapshot = projections.getProjectionsFromCache(record.header, ['title', 'subagent'])
      }
    } catch {
      snapshot = undefined
    }
    const title = snapshot?.values?.title
    if (typeof title === 'string' && title.trim().length > 0) result.set(id, title.trim())
  }
  return result
}

/** Build the workspace membership map for presentation. */
function workspaceMembership(ctx) {
  const membership = new Map()
  for (const workspace of ctx.workspaceRegistry.list()) {
    for (const sessionId of workspace.sessionIds ?? []) {
      const id = String(sessionId)
      if (!membership.has(id)) {
        membership.set(id, {
          workspaceId: String(workspace.id),
          workspaceTitle: workspace.title,
        })
      }
    }
  }
  return membership
}

/** A compact title for a target resolution error. */
function candidateText(record, labels) {
  const id = String(record.header.id)
  return '"' + (labels.get(id) ?? id) + '" (' + id + ')'
}

/**
 * Resolve an exact session id or exact title to one ordinary top-level record.
 * Never guesses on ambiguity, and rejects the caller, archived Sessions, and
 * side or subagent Sessions with an explanation.
 */
async function resolveTarget(ctx, caller, rawTarget, action, signal) {
  const target = nonEmpty(rawTarget)
  if (target.length === 0) throw new Error(action + ' requires a non-empty target (session id or exact title)')

  signal?.throwIfAborted?.()
  const records = await untilAborted(ctx.sessionQuery.listSessions(signal), signal)
  signal?.throwIfAborted?.()
  const labels = projectedTitles(ctx, records)
  const byId = records.find(record => String(record.header.id) === target)
  let record = byId
  if (record === undefined) {
    const exact = records.filter(item => labels.get(String(item.header.id)) === target)
    if (exact.length === 1) record = exact[0]
    if (exact.length > 1) {
      throw new Error(
        'Target title "' + target + '" is ambiguous. Use one session id:\n'
        + exact.slice(0, 8).map(item => '- ' + candidateText(item, labels)).join('\n'),
      )
    }
  }

  if (record === undefined) {
    const lower = target.toLowerCase()
    const partial = records.filter(item => labels.get(String(item.header.id))?.toLowerCase().includes(lower))
    const tail = partial.length > 0
      ? '\nPossible matches (not guessed):\n' + partial.slice(0, 8).map(item => '- ' + candidateText(item, labels)).join('\n')
      : ''
    throw new Error('No Session matches target "' + target + '". Use session_list to find a session id or exact title.' + tail)
  }

  const id = String(record.header.id)
  const header = record.header
  if (id === String(caller.id)) {
    throw new Error(action + ' cannot target the Session that is calling it')
  }
  if (header.origin === 'subagent' || (Number.isSafeInteger(header.delegationDepth) && header.delegationDepth > 0)) {
    throw new Error('Session ' + id + ' is a delegated subagent Session. Use the subagent send_message tool instead.')
  }
  if (header.origin === 'side') {
    throw new Error('Session ' + id + ' is a side conversation, not an ordinary top-level Session.')
  }
  if (archivedIdsOf(ctx).has(id)) {
    throw new Error('Session ' + id + ' is archived. Restore it in the sidebar before using it.')
  }
  return {
    record,
    labels,
    id,
    title: labels.get(id) ?? id,
  }
}

/** Flush the host Session if possible, without turning a queued message into an error. */
async function tryFlush(ctx, session) {
  try {
    return (await ctx.sessions.flush(session)) === true
  } catch {
    return false
  }
}

/** Session status for the small session_list row vocabulary. */
function statusOf(ctx, record) {
  const live = ctx.agents.get(record.header.id)
  if (live?.status === 'running') return 'running'
  return ctx.sessions.get(record.header.id) !== undefined ? 'idle' : 'cold'
}

/** Create the session, title it, and queue its first message as one tool call. */
async function createSession(ctx, args, exec, rememberParent) {
  const caller = requireTopLevelCaller(exec, 'session_create')
  const signal = exec.signal
  signal?.throwIfAborted?.()
  const prompt = nonEmpty(args.prompt)
  if (prompt.length === 0) {
    throw new Error(
      'session_create requires a non-empty prompt: a Session with no event is not a reliable visible target. '
      + 'Give it its first task, or use the sidebar New Session button for an empty conversation.',
    )
  }
  const agentPreset = nonEmpty(args.agentPreset)
  const requestReply = args.requestReply !== false
  const workingCwd = currentCwdOf(ctx, caller)
  const workspace = await resolveCreateWorkspace(ctx, args.workspace, caller, workingCwd)
  signal?.throwIfAborted?.()

  let created
  try {
    created = await ctx.sessionController.create({
      workspaceId: workspace.id,
      ...(agentPreset.length > 0 ? { agentPreset } : {}),
    })
  } catch (error) {
    throw new Error(
      'Could not create a Session in workspace "' + workspace.title + '" (' + workspace.id + '): ' + errorText(error)
      + '. If the error names a created session, inspect it before retrying.',
    )
  }
  // Host create is not cancellable. Stop here rather than starting model work
  // for a caller that has already cancelled; the host still reports ABORTED.
  signal?.throwIfAborted?.()

  const sessionId = String(created.sessionId)
  // Record the creator link as soon as the Session exists. This is the data
  // behind the sidebar tree and the card back in this conversation.
  let parentWarning
  if (typeof rememberParent === 'function') {
    try {
      const link = await rememberParent(String(caller.id), sessionId)
      if (link && link.ok === false) {
        parentWarning = 'The Session was created, but its parent link could not be saved: '
          + (link.error || 'unknown storage error')
      }
    } catch (error) {
      parentWarning = 'The Session was created, but its parent link could not be saved: ' + errorText(error)
    }
  }
  let target = ctx.agents.get(sessionId)
  let warning = parentWarning
  if (target === undefined) {
    try {
      const resolved = await untilAborted(ctx.sessionController.resolveAgent(sessionId), signal)
      if (resolved && resolved.agent) target = resolved.agent
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error
      warning = 'The new Session could not be resolved after creation: ' + errorText(error)
    }
  }
  if (target === undefined) {
    throw new Error(
      'Session ' + sessionId + ' was created in workspace "' + workspace.title + '" but its Agent is unavailable'
      + (warning ? ' (' + warning + ')' : '')
      + '. Do not create another Session; inspect the existing one first.',
    )
  }

  const desiredTitle = createTitle(args.title, prompt)
  let title = desiredTitle
  let titleApplied = false
  try {
    const titles = ctx.get?.('sessionTitle')
    if (typeof titles?.rename === 'function') {
      const accepted = titles.rename(target.session, desiredTitle)
      if (accepted && typeof accepted.title === 'string') title = accepted.title
      titleApplied = true
    } else {
      warning = 'The session-title service is unavailable; the Session may keep its default title.'
    }
  } catch (error) {
    warning = 'The Session was created, but its title could not be set: ' + errorText(error)
  }
  signal?.throwIfAborted?.()

  const message = peerMessage(
    String(caller.id),
    withReplyInstruction(prompt, String(caller.id), requestReply),
  )
  try {
    if (typeof target.followup !== 'function') throw new Error('the live Agent exposes no followup()')
    target.followup(message)
  } catch (error) {
    throw new Error(
      'Session ' + sessionId + ' was created (title "' + title + '") but its first prompt could not be queued: '
      + errorText(error) + '. Do not create another Session; retry with session_send target "' + sessionId + '".',
    )
  }
  const cursor = cursorOf(target.session)
  const persisted = await tryFlush(ctx, target.session)

  return {
    sessionId,
    title,
    workspaceId: String(workspace.id),
    workspaceTitle: workspace.title,
    workspacePath: workspaceDirectory(ctx, workspace),
    ...(agentPreset.length > 0 ? { agentPreset } : {}),
    titleApplied,
    requestReply,
    messageId: message.id,
    persisted,
    cursor,
    ...(warning ? { warning } : {}),
  }
}

/** Queue or steer one message into an existing ordinary Session. */
async function sendToSession(ctx, args, exec) {
  const caller = requireTopLevelCaller(exec, 'session_send')
  const signal = exec.signal
  signal?.throwIfAborted?.()
  const targetArg = nonEmpty(args.target)
  const message = nonEmpty(args.message)
  if (targetArg.length === 0) throw new Error('session_send requires a target (session id or exact title)')
  if (message.length === 0) throw new Error('session_send requires a non-empty message')
  if (args.mode !== undefined && args.mode !== 'queue' && args.mode !== 'steer') {
    throw new Error('session_send mode must be "queue" or "steer"')
  }
  const mode = args.mode === 'steer' ? 'steer' : 'queue'
  const requestReply = args.requestReply === true
  const resolvedTarget = await resolveTarget(ctx, caller, targetArg, 'session_send', signal)
  if (archivedIdsOf(ctx).has(resolvedTarget.id)) {
    throw new Error('Session ' + resolvedTarget.id + ' is archived. Restore it in the sidebar before sending.')
  }

  const loaded = await untilAborted(ctx.sessionController.resolveAgent(resolvedTarget.id), signal)
  if (!loaded || 'error' in loaded) {
    throw new Error(
      'Could not load Session ' + resolvedTarget.id + ': ' + errorText(loaded?.error ?? 'session could not be resolved'),
    )
  }
  signal?.throwIfAborted?.()
  if (archivedIdsOf(ctx).has(resolvedTarget.id)) {
    throw new Error('Session ' + resolvedTarget.id + ' is archived. Restore it in the sidebar before sending.')
  }
  const target = loaded.agent
  const cursor = cursorOf(target.session)
  const wasRunning = target.status === 'running'
  const payload = peerMessage(
    String(caller.id),
    withReplyInstruction(message, String(caller.id), requestReply),
  )
  try {
    if (mode === 'steer') {
      if (typeof target.steer !== 'function') throw new Error('the live Agent exposes no steer()')
      target.steer(payload)
    } else {
      if (typeof target.followup !== 'function') throw new Error('the live Agent exposes no followup()')
      target.followup(payload)
    }
  } catch (error) {
    throw new Error('Could not deliver to Session ' + resolvedTarget.id + ' (mode ' + mode + '): ' + errorText(error))
  }
  const persisted = await tryFlush(ctx, target.session)

  return {
    sessionId: resolvedTarget.id,
    title: resolvedTarget.title,
    mode,
    messageId: payload.id,
    requestReply,
    wasRunning,
    persisted,
    cursor,
  }
}

/** List addressable top-level Sessions. Read-only and never wakes a Session. */
async function listSessions(ctx, args, exec) {
  const caller = requireTopLevelCaller(exec, 'session_list')
  const query = nonEmpty(args.query).toLowerCase()
  const limit = pageSize(args.limit, 'limit', DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
  let records
  try {
    records = await ctx.sessionQuery.listSessions(exec.signal)
  } catch (error) {
    throw new Error('Cannot list Sessions: ' + errorText(error))
  }
  const labels = projectedTitles(ctx, records)
  const archived = archivedIdsOf(ctx)
  const membership = workspaceMembership(ctx)
  const self = String(caller.id)
  const rows = []
  for (const record of records) {
    const header = record.header
    const id = String(header.id)
    if (id === self) continue
    if (isNotTopLevel(header)) continue
    if (archived.has(id)) continue
    const title = labels.get(id) ?? id
    const workspace = membership.get(id)
    const liveAgent = ctx.agents.get(id)
    const effectiveCwd = liveAgent === undefined ? undefined : currentCwdOf(ctx, liveAgent)
    const cwd = typeof effectiveCwd === 'string'
      ? effectiveCwd
      : (typeof header.cwd === 'string' ? header.cwd : undefined)
    if (query.length > 0) {
      const haystack = [id, title, cwd ?? '', workspace?.workspaceTitle ?? '', workspace?.workspaceId ?? ''].join('\n').toLowerCase()
      if (!haystack.includes(query)) continue
    }
    rows.push({
      sessionId: id,
      title,
      status: statusOf(ctx, record),
      createdAt: header.createdAt,
      ...(cwd === undefined ? {} : { cwd }),
      ...(workspace === undefined ? {} : workspace),
    })
  }
  return { sessions: rows.slice(0, limit), total: rows.length, shown: Math.min(rows.length, limit) }
}

/** Concatenate only visible text blocks from a user or assistant event. */
function eventText(event) {
  const data = event?.data
  const content = data?.content ?? data?.message?.content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** Read the recent visible text of one Session without waking it. */
async function readSession(ctx, args, exec) {
  const caller = requireTopLevelCaller(exec, 'session_read')
  const signal = exec.signal
  const target = await resolveTarget(ctx, caller, args.target, 'session_read', signal)
  const limit = pageSize(args.limit, 'limit', DEFAULT_READ_LIMIT, MAX_READ_LIMIT)
  const sinceSeq = optionalInteger(args.sinceSeq, 'sinceSeq', -1)
  const beforeSeq = optionalInteger(args.beforeSeq, 'beforeSeq', 0)
  const messageSeq = optionalInteger(args.messageSeq, 'messageSeq', 0)
  const charOffset = optionalInteger(args.charOffset, 'charOffset', 0)
  if (charOffset !== undefined && messageSeq === undefined) {
    throw new Error('charOffset requires messageSeq')
  }
  let surface
  try {
    surface = await untilAborted(ctx.sessionQuery.readSurface(target.id), signal)
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    throw new Error('Cannot read Session ' + target.id + ': ' + errorText(error))
  }
  const events = Array.isArray(surface?.events)
    ? surface.events.slice().sort((a, b) => Number(a.seq) - Number(b.seq))
    : []
  const entries = []
  for (const event of events) {
    const role = event?.type === 'user/message' ? 'user' : event?.type === 'assistant/message' ? 'assistant' : undefined
    if (role === undefined) continue
    // DSH records runtime context, skill catalogs and time snapshots in
    // user/message envelopes with non-user sources. They are not conversation
    // content: return only what a human or a peer Session actually sent.
    const sourceKind = event.data?.source?.kind
    if (role === 'user' && sourceKind !== 'user' && sourceKind !== 'agent-message') continue
    const seq = Number(event.seq)
    const body = eventText(event)
    if (body.length === 0) continue
    let sender
    if (role === 'user' && event.data?.source?.kind === 'agent-message'
      && typeof event.data.source.senderSessionId === 'string') {
      sender = event.data.source.senderSessionId
    }
    entries.push({
      seq,
      role,
      text: body,
      ...(sender === undefined ? {} : { sender }),
    })
  }
  const viewMessage = (entry, offset = 0) => {
    const chunk = entry.text.slice(offset, offset + READ_MESSAGE_CHARS)
    const clipped = offset + chunk.length < entry.text.length
    return {
      seq: entry.seq,
      role: entry.role,
      text: chunk,
      ...(entry.sender === undefined ? {} : { sender: entry.sender }),
      ...(clipped ? { clipped: true, nextCharOffset: offset + chunk.length } : {}),
    }
  }
  let messages
  let total
  let truncated
  if (messageSeq !== undefined) {
    const entry = entries.find(candidate => candidate.seq === messageSeq)
    if (entry === undefined) {
      throw new Error('No user or assistant text message with seq ' + messageSeq + ' exists in Session ' + target.id)
    }
    const offset = charOffset ?? 0
    if (offset > entry.text.length) {
      throw new Error('charOffset ' + offset + ' is beyond the end of message seq ' + messageSeq + ' (' + entry.text.length + ' characters)')
    }
    messages = [viewMessage(entry, offset)]
    total = 1
    truncated = false
  } else {
    const filtered = entries.filter(entry =>
      (sinceSeq === undefined || entry.seq > sinceSeq)
      && (beforeSeq === undefined || entry.seq < beforeSeq))
    total = filtered.length
    const chosen = filtered.slice(-limit)
    messages = chosen.map(entry => viewMessage(entry))
    truncated = total > chosen.length
  }
  const latestSeq = Number.isSafeInteger(Number(surface?.capturedThroughSeq))
    ? Number(surface.capturedThroughSeq)
    : (events.length > 0 ? Number(events[events.length - 1].seq) : -1)
  const running = ctx.agents.get(target.id)?.status === 'running'
  return {
    sessionId: target.id,
    title: target.title,
    running,
    latestSeq,
    messages,
    truncated,
    total,
  }
}

/** Convert the host wait response into compact, bounded assistant text. */
async function waitForSession(ctx, args, exec) {
  const caller = requireTopLevelCaller(exec, 'session_wait')
  const signal = exec.signal
  const target = await resolveTarget(ctx, caller, args.target, 'session_wait', signal)
  const timeoutMs = optionalInteger(args.timeoutMs, 'timeoutMs', 1_000, WAIT_MAX_MS) ?? WAIT_DEFAULT_MS
  const afterSeq = optionalInteger(args.afterSeq, 'afterSeq', -1)
  const started = Date.now()
  let result
  try {
    result = await ctx.sessionController.wait({
      sessionId: target.id,
      timeoutMs,
      maxMessages: WAIT_MAX_MESSAGES,
      ...(afterSeq === undefined ? {} : { afterSeq }),
    }, signal)
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error
    throw new Error('Waiting on Session ' + target.id + ' failed: ' + errorText(error))
  }
  const records = Array.isArray(result?.output?.records) ? result.output.records : []
  const messages = []
  for (const record of records) {
    const event = record?.type === 'event' ? record.event : record
    if (event?.type !== 'assistant/message') continue
    const body = eventText(event)
    if (body.length === 0) continue
    const chunk = body.slice(0, READ_MESSAGE_CHARS)
    const clipped = chunk.length < body.length
    messages.push({
      seq: Number(event.seq),
      text: chunk,
      ...(clipped ? { clipped: true, nextCharOffset: chunk.length } : {}),
    })
  }
  messages.reverse()
  const state = result?.state ?? {}
  const queue = Array.isArray(state.queue) ? state.queue : []
  return {
    sessionId: target.id,
    title: target.title,
    reason: String(result?.reason ?? 'timeout'),
    running: state.running === true,
    active: state.active === true,
    cursor: Number.isSafeInteger(Number(state.cursor)) ? Number(state.cursor) : -1,
    pendingInput: Array.isArray(state.pendingInput) ? state.pendingInput.map(String) : [],
    queued: queue.length,
    messages,
    truncated: result?.output?.truncated === true,
    waitedMs: Date.now() - started,
  }
}

/** Archive a Session for cleanup, optionally letting the Host stop its active work. */
async function archiveSession(ctx, args, exec) {
  const caller = requireTopLevelCaller(exec, 'session_archive')
  const signal = exec.signal
  signal?.throwIfAborted?.()
  const target = await resolveTarget(ctx, caller, args.target, 'session_archive', signal)
  const stop = args.stop === true
  signal?.throwIfAborted?.()
  try {
    if (typeof ctx.workspaceRegistry.archiveSession !== 'function') {
      throw new Error('this Host does not expose workspaceRegistry.archiveSession')
    }
    await ctx.workspaceRegistry.archiveSession(target.id, { stopActivity: stop })
  } catch (error) {
    throw new Error(
      'Could not archive Session ' + target.id + ': ' + errorText(error)
      + (stop ? '' : ' If it is active, retry with stop: true.'),
    )
  }
  return { sessionId: target.id, title: target.title, archived: true, stopRequested: stop }
}

/** Render the session_create result for the model. */
function renderCreate(value) {
  const lines = [
    'Started main Session "' + value.title + '" (' + value.sessionId + ') in workspace "'
      + value.workspaceTitle + '" (' + value.workspacePath + ').',
    'First prompt: queued' + (value.requestReply ? ' — reply requested.' : ' — no reply requested.'),
  ]
  if (value.requestReply) {
    lines.push('The new Session was told to send its final result back via session_send. Do not wait or poll; the reply will arrive as a new message in this Session.')
  }
  lines.push('It is a regular top-level Session with its own context and a sidebar entry. Use session_read, session_send and session_wait to manage it, or let the user open it directly.')
  if (value.cursor >= 0) lines.push('New-output cursor: ' + value.cursor + '. Pass it as afterSeq to session_wait if you deliberately wait for the first reply.')
  if (value.titleApplied === false) lines.push('Note: the title could not be set; the Session may display its default title.')
  if (value.persisted === false) lines.push('Note: persistence has not been confirmed yet; the prompt is already queued.')
  if (value.agentPreset) lines.push('Agent preset: ' + value.agentPreset)
  if (value.warning) lines.push('Warning: ' + value.warning)
  return [{ type: 'text', text: lines.join('\n') }]
}

/** Render the session_send result for the model. */
function renderSend(value) {
  return [{
    type: 'text',
    text: [
      'Message ' + (value.mode === 'steer' ? 'steered into' : 'queued for') + ' Session "' + value.title + '" (' + value.sessionId + ').',
      'Reply requested: ' + (value.requestReply ? 'yes — finish this turn; the answer will arrive as a new message.' : 'no.'),
      'Delivery confirms inbox acceptance only; it does not prove execution.',
      ...(value.cursor >= 0 ? ['New-output cursor: ' + value.cursor + '. Pass it as afterSeq to session_wait to return only output produced after this message.'] : []),
    ].join('\n'),
  }]
}

/** Render the session_list result for the model. */
function renderList(value) {
  if (value.sessions.length === 0) {
    return [{ type: 'text', text: 'No other top-level Sessions match.' }]
  }
  const lines = [
    'Other top-level Sessions (shown ' + value.shown + ' of ' + value.total + '):',
  ]
  for (const session of value.sessions) {
    const where = session.workspaceTitle ? 'workspace "' + session.workspaceTitle + '"' : 'ungrouped'
    lines.push('- [' + session.status + '] "' + session.title + '" — ' + session.sessionId
      + ' — ' + where + ' — ' + (session.cwd ?? '(no cwd)'))
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/** Render the session_read result for the model. */
function renderRead(value) {
  const lines = [
    'Session "' + value.title + '" (' + value.sessionId + ') — '
      + (value.running ? 'running' : 'not running') + '; latestSeq=' + value.latestSeq,
  ]
  if (value.messages.length === 0) {
    lines.push('No matching user/assistant text messages.')
  } else {
    lines.push('Messages (oldest first):')
    for (const message of value.messages) {
      const who = message.role === 'user' && message.sender
        ? 'user (from peer Session ' + message.sender + ')'
        : message.role
      lines.push('[seq ' + message.seq + ' · ' + who
        + (message.clipped ? ' · clipped; nextCharOffset=' + message.nextCharOffset : '') + ']')
      lines.push(message.text)
    }
  }
  if (value.truncated) {
    lines.push(
      'Only the newest ' + value.messages.length + ' of ' + value.total
      + ' matching messages are shown. For older messages, call session_read with beforeSeq='
      + value.messages[0].seq + '.',
    )
  }
  const clipped = value.messages.find(message => message.clipped)
  if (clipped !== undefined) {
    lines.push(
      'Message seq ' + clipped.seq + ' is clipped. Call session_read with messageSeq='
      + clipped.seq + ' and charOffset=' + clipped.nextCharOffset + ' to read the rest of it.',
    )
  }
  return [{ type: 'text', text: lines.join('\n') }]
}

/** Render the session_wait result for the model. */
function renderWait(value) {
  const state = value.reason === 'idle'
    ? 'is idle'
    : value.reason === 'input-required'
      ? 'is waiting for user input: ' + value.pendingInput.join(', ')
      : 'is still running (wait timed out)'
  const lines = ['Session "' + value.title + '" (' + value.sessionId + ') ' + state + '.']
  lines.push('cursor=' + value.cursor + ' · active=' + value.active + ' · queued=' + value.queued
    + ' · waited=' + Math.round(value.waitedMs / 100) / 10 + 's')
  if (value.reason === 'input-required') {
    lines.push('The user must open that Session and answer the question or approval. Do not answer for the user.')
  }
  if (value.messages.length > 0) {
    lines.push('Assistant text (oldest first):')
    for (const message of value.messages) {
      lines.push('[seq ' + message.seq
        + (message.clipped ? ' · clipped; nextCharOffset=' + message.nextCharOffset : '') + ']')
      lines.push(message.text)
    }
  } else {
    lines.push('No assistant text returned in this window.')
  }
  if (value.truncated) lines.push('The assistant output window was truncated.')
  const clipped = value.messages.find(message => message.clipped)
  if (clipped !== undefined) {
    lines.push('Message seq ' + clipped.seq + ' is clipped. Use session_read with messageSeq='
      + clipped.seq + ' and charOffset=' + clipped.nextCharOffset + ' to read the rest of it.')
  }
  lines.push('Use session_wait with afterSeq=' + value.cursor + ' later only if you deliberately want to wait for newer output; a timeout does not cancel the Session.')
  return [{ type: 'text', text: lines.join('\n') }]
}

/** Render the session_archive result for the model. */
function renderArchive(value) {
  return [{
    type: 'text',
    text: [
      'Archived Session "' + value.title + '" (' + value.sessionId + ').',
      value.stopRequested
        ? 'The archive was recorded, then the Host was asked to stop active work. That request may fail or settle asynchronously; it is not confirmation of quiescence.'
        : 'No stop was requested; the archive succeeded only because the Session had no active work.',
      'The transcript remains on disk and can be restored from the sidebar.',
    ].join('\n'),
  }]
}

/**
 * Register the six tools for the lifetime of the plugin fiber.
 * @param ctx - Cordis context.
 */
export function apply(ctx) {
  const register = (definition) => {
    ctx.effect(() => ctx.tools.register(definition), 'session-orchestrator: ' + definition.name)
  }

  // Creator links are plugin state, not Session transcript content. They live
  // beside DSH_HOME so the Web client can draw the sidebar tree after reload.
  const dshHome = (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0)
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  const treeFile = join(dshHome, 'session-orchestrator', 'tree.json')
  const parentByChild = {}
  const treeLoaded = (async () => {
    try {
      const parsed = JSON.parse(await readFile(treeFile, 'utf8'))
      const source = parsed && typeof parsed.parents === 'object' && parsed.parents !== null
        ? parsed.parents
        : {}
      for (const [childId, parentId] of Object.entries(source)) {
        if (typeof childId !== 'string' || typeof parentId !== 'string') continue
        if (childId.length === 0 || parentId.length === 0 || childId === parentId) continue
        parentByChild[childId] = parentId
      }
    } catch {
      // First run, or an unreadable/old link file: start with no links. The
      // Session transcript remains the source of truth and is unaffected.
    }
  })()
  let treeWriteChain = Promise.resolve()

  async function rememberParent(parentId, childId) {
    await treeLoaded
    parentByChild[childId] = parentId
    const payload = JSON.stringify({ version: 1, parents: parentByChild }, null, 2) + '\n'
    const write = treeWriteChain.catch(() => undefined).then(async () => {
      await mkdir(dirname(treeFile), { recursive: true })
      await writeFile(treeFile, payload, 'utf8')
    })
    treeWriteChain = write.catch(() => undefined)
    try {
      await write
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorText(error) }
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (sctx) => {
      sctx.effect(() => {
        const disposeTree = sctx.webServer.register({
          kind: 'exact',
          path: '/api/session-orchestrator/tree',
          handler: async (req, res) => {
            const method = String(req.method ?? 'GET').toUpperCase()
            if (method !== 'GET' && method !== 'HEAD') {
              res.statusCode = 405
              res.setHeader('allow', 'GET, HEAD')
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: false, code: 'method-not-allowed' }))
              return
            }
            await treeLoaded
            const body = Buffer.from(JSON.stringify({ version: 1, parents: parentByChild }), 'utf8')
            res.statusCode = 200
            res.setHeader('content-type', 'application/json; charset=utf-8')
            res.setHeader('cache-control', 'no-store')
            if (method === 'HEAD') res.end()
            else res.end(body)
          },
        })
        // The Web client posts a small local report after decorating the
        // sidebar. It contains row ids/order/depth only and is used to check
        // that the visual integration found the real DOM shape after reload.
        const disposeReport = sctx.webServer.register({
          kind: 'exact',
          path: '/api/session-orchestrator/ui-report',
          handler: async (req, res) => {
            if (String(req.method ?? 'GET').toUpperCase() !== 'POST') {
              res.statusCode = 405
              res.setHeader('allow', 'POST')
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: false, code: 'method-not-allowed' }))
              return
            }
            try {
              const chunks = []
              let total = 0
              for await (const chunk of req) {
                const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
                total += bytes.length
                if (total > 65_536) throw new Error('report exceeds 64 KiB')
                chunks.push(bytes)
              }
              const report = JSON.parse(Buffer.concat(chunks).toString('utf8'))
              await mkdir(dirname(treeFile), { recursive: true })
              await writeFile(
                join(dirname(treeFile), 'ui-report.json'),
                JSON.stringify(report, null, 2) + '\n',
                'utf8',
              )
              res.statusCode = 200
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: true }))
            } catch (error) {
              res.statusCode = 400
              res.setHeader('content-type', 'application/json; charset=utf-8')
              res.end(JSON.stringify({ ok: false, code: 'bad-report', message: errorText(error) }))
            }
          },
        })
        return () => {
          disposeTree()
          disposeReport()
        }
      }, 'session-orchestrator: hierarchy routes')
    })
  }

  register({
    name: 'session_create',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    description: CREATE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        workspace: {
          type: 'string',
          description: 'Existing workspace id, exact workspace title, or existing directory path (absolute or relative to your current working directory). Omit to use your own workspace. Directories are never created; an existing unregistered directory is registered as a workspace (a persistent sidebar change).',
        },
        prompt: {
          type: 'string',
          description: 'Required first task for the new Session. It is delivered with provenance from this Session so the Session starts working immediately.',
        },
        title: {
          type: 'string',
          description: 'Optional sidebar title. Defaults to a short title derived from the prompt.',
        },
        agentPreset: {
          type: 'string',
          description: 'Optional exact Agent preset id for the new top-level Session. Omit to use the Host default preset.',
        },
        requestReply: {
          type: 'boolean',
          description: 'Ask the new Session to send its final result back to this Session with session_send when done. Defaults to true. The reply arrives later as a new message.',
        },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
    output: {
      schema: CREATE_OUTPUT_SCHEMA,
      render: (_args, value) => renderCreate(value),
      presentationMeta: (_args, value) => ({
        sessionId: value.sessionId,
        title: value.title,
        workspaceTitle: value.workspaceTitle,
        workspacePath: value.workspacePath,
        requestReply: value.requestReply,
      }),
    },
    async execute(args, exec) {
      return createSession(ctx, args ?? {}, exec, rememberParent)
    },
  })

  register({
    name: 'session_send',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    description: SEND_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Exact session id or exact title of the top-level Session to address.' },
        message: { type: 'string', description: 'Non-empty message text to deliver.' },
        mode: {
          type: 'string',
          enum: ['queue', 'steer'],
          description: 'queue (default) = next-turn follow-up; steer = inject at the target\'s next step boundary. Both wake an idle Session.',
        },
        requestReply: {
          type: 'boolean',
          description: 'Ask the target to send its result back to this Session. Defaults to false. Set true only when you need an answer.',
        },
      },
      required: ['target', 'message'],
      additionalProperties: false,
    },
    output: { schema: SEND_OUTPUT_SCHEMA, render: (_args, value) => renderSend(value) },
    async execute(args, exec) {
      return sendToSession(ctx, args ?? {}, exec)
    },
  })

  register({
    name: 'session_list',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    isConcurrencySafe: () => true,
    description: LIST_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional case-insensitive filter over title, id, directory, and workspace.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT, description: 'Maximum rows to return (default ' + DEFAULT_LIST_LIMIT + ').' },
      },
      additionalProperties: false,
    },
    output: { schema: LIST_OUTPUT_SCHEMA, render: (_args, value) => renderList(value) },
    async execute(args, exec) {
      return listSessions(ctx, args ?? {}, exec)
    },
  })

  register({
    name: 'session_read',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    isConcurrencySafe: () => true,
    description: READ_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Exact session id or exact title of the top-level Session to read.' },
        sinceSeq: { type: 'integer', minimum: -1, description: 'Only include messages with seq greater than this. Omit for the newest messages regardless of position.' },
        beforeSeq: { type: 'integer', minimum: 0, description: 'Only include messages with seq less than this. Use the first seq shown by a previous read to page to older messages.' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_READ_LIMIT, description: 'Maximum messages to return, newest-first selection, rendered oldest-first (default ' + DEFAULT_READ_LIMIT + ').' },
        messageSeq: { type: 'integer', minimum: 0, description: 'Read one specific message at this seq (used with charOffset to continue a clipped message).' },
        charOffset: { type: 'integer', minimum: 0, description: 'Character offset within the message named by messageSeq; requires messageSeq. Output text is at most 4000 characters per call.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    output: { schema: READ_OUTPUT_SCHEMA, render: (_args, value) => renderRead(value) },
    async execute(args, exec) {
      return readSession(ctx, args ?? {}, exec)
    },
  })

  register({
    name: 'session_wait',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    timeoutMs: WAIT_MAX_MS + 5000,
    description: WAIT_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Exact session id or exact title of the top-level Session to wait for.' },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: WAIT_MAX_MS, description: 'Wait budget in milliseconds (default ' + WAIT_DEFAULT_MS + ', maximum ' + WAIT_MAX_MS + ').' },
        afterSeq: { type: 'integer', minimum: -1, description: 'Only return assistant messages after this sequence. Pass the cursor from session_create/session_send to avoid mistaking older text for a reply. Without it an idle target returns immediately with its latest text.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    output: { schema: WAIT_OUTPUT_SCHEMA, render: (_args, value) => renderWait(value) },
    async execute(args, exec) {
      return waitForSession(ctx, args ?? {}, exec)
    },
  })

  register({
    name: 'session_archive',
    host: 'independent',
    guidance: SESSION_GUIDANCE,
    description: ARCHIVE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Exact session id or exact title of the top-level Session to archive.' },
        stop: { type: 'boolean', description: 'Pass true to let the Host write the archive and then request a stop of active work. The stop may fail or settle asynchronously; false refuses an active Session. Defaults to false.' },
      },
      required: ['target'],
      additionalProperties: false,
    },
    output: { schema: ARCHIVE_OUTPUT_SCHEMA, render: (_args, value) => renderArchive(value) },
    async execute(args, exec) {
      return archiveSession(ctx, args ?? {}, exec)
    },
  })

}

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'
import { apply } from '../index.js'

const CWD = process.cwd()
const ALPHA = 'C:\\work\\alpha'
const TEST_HOME = await mkdtemp(join(tmpdir(), 'dsh-session-orchestrator-test-home-'))
process.env.DSH_HOME = TEST_HOME
after(async () => {
  await rm(TEST_HOME, { recursive: true, force: true })
})

function makeHarness() {
  const toolMap = new Map()
  const guides = []
  const calls = {
    create: [],
    resolved: [],
    followups: [],
    steers: [],
    renames: [],
    waits: [],
    flushes: [],
    workspaceCreates: [],
    listSignals: [],
    archives: [],
    routes: [],
  }
  const state = {
    records: [],
    workspaces: [],
    archives: [],
    liveAgents: new Map(),
    liveSessions: new Map(),
    liveTitles: new Map(),
    coldTitles: new Map(),
    surfaces: new Map(),
    currentCwds: new Map(),
    waitResult: undefined,
    flushResult: true,
    failFollowup: false,
    archiveError: undefined,
    createCount: 0,
    wsCount: 0,
    environments: new Map(),
    useEnvironments: false,
  }

  const makeAgent = (id, options = {}) => {
    const header = {
      id,
      createdAt: options.createdAt ?? 1,
      cwd: options.cwd ?? CWD,
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.parentSession ? { parentSession: options.parentSession } : {}),
      ...(options.delegationDepth === undefined ? {} : { delegationDepth: options.delegationDepth }),
    }
    const agent = {
      id,
      status: options.status ?? 'idle',
      session: { id, header, seq: 20 },
    }
    agent.followup = (message) => {
      calls.followups.push({ id, message })
      if (state.failFollowup) throw new Error('followup rejected by test')
    }
    agent.steer = (message) => {
      calls.steers.push({ id, message })
    }
    return agent
  }

  const workspaceDirectory = (workspace) => {
    if (workspace === undefined) return undefined
    if (state.useEnvironments && workspace.defaultEnvironmentId !== undefined) {
      return state.environments.get(workspace.defaultEnvironmentId)?.resources?.[0]?.path
    }
    return workspace.path
  }

  const extra = {
    systemPrompt: {
      section(definition) {
        guides.push(definition)
        return () => {}
      },
      getSectionOrder(sectionName) {
        assert.equal(sectionName, 'TOOL_SUBAGENT')
        return 2800
      },
    },
    sessionProjections: {
      getProjections(session) {
        const title = state.liveTitles.get(session.id)
        return title === undefined ? { values: {} } : { values: { title } }
      },
      getProjectionsFromCache(header) {
        const title = state.coldTitles.get(header.id)
        return title === undefined ? { values: {} } : { values: { title } }
      },
    },
    sessionTitle: {
      rename(session, title) {
        calls.renames.push({ id: session.id, title })
        return { title }
      },
    },
    workingDirectory: {
      get(session) {
        return state.currentCwds.get(session.id) ?? session.header.cwd
      },
    },
  }

  const ctx = {
    tools: {
      register(definition) {
        toolMap.set(definition.name, definition)
        return () => toolMap.delete(definition.name)
      },
    },
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    inject(names, callback) {
      if (names.includes('webServer')) {
        callback({
          effect(fn) { return fn() },
          webServer: {
            register(route) {
              calls.routes.push(route)
              return () => {}
            },
          },
        })
      }
    },
    get(key) {
      return extra[key]
    },
    workspaceRegistry: {
      list: () => state.workspaces,
      get: id => state.workspaces.find(workspace => workspace.id === id),
      environments: {
        get: id => state.environments.get(id),
        require(id) {
          const environment = state.environments.get(id)
          if (environment === undefined) throw new Error('unknown environment ' + id)
          return environment
        },
        mainDirectory(id) {
          const environment = state.environments.get(id)
          if (environment === undefined) throw new Error('unknown environment ' + id)
          return environment.resources[0].path
        },
      },
      async create(path) {
        calls.workspaceCreates.push(path)
        const existing = state.workspaces.find(workspace =>
          String(workspaceDirectory(workspace) ?? '').toLowerCase() === String(path).toLowerCase())
        if (existing !== undefined) return existing
        const count = ++state.wsCount
        const workspace = state.useEnvironments
          ? {
              id: 'ws-auto-' + count,
              title: basename(String(path)),
              defaultEnvironmentId: 'env-auto-' + count,
              sessionIds: [],
            }
          : {
              id: 'ws-auto-' + count,
              title: basename(String(path)),
              path: String(path),
              sessionIds: [],
            }
        if (state.useEnvironments) {
          state.environments.set(workspace.defaultEnvironmentId, {
            id: workspace.defaultEnvironmentId,
            resources: [{ kind: 'dir', path: String(path) }],
          })
        }
        state.workspaces.push(workspace)
        return workspace
      },
      async archiveSession(id, options) {
        calls.archives.push({ id, options })
        if (state.archiveError !== undefined) throw state.archiveError
      },
      get archivedSessionIds() {
        return state.archives
      },
    },
    sessionController: {
      async create(request) {
        calls.create.push(request)
        const id = 's-new-' + (++state.createCount)
        const workspace = state.workspaces.find(item => item.id === request.workspaceId)
        const agent = makeAgent(id, { cwd: workspaceDirectory(workspace) ?? CWD, createdAt: 1000 + state.createCount })
        state.liveAgents.set(id, agent)
        state.liveSessions.set(id, agent.session)
        state.records.unshift({ header: agent.session.header, live: true, persisted: true })
        if (request.agentPreset !== undefined) state.liveTitles.set(id, 'Preset ' + request.agentPreset)
        return {
          sessionId: id,
          ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }),
        }
      },
      async resolveAgent(id) {
        calls.resolved.push(id)
        const agent = state.liveAgents.get(id)
        if (agent !== undefined) return { agent }
        return { error: { code: 'session/not-found', message: 'Session ' + id + ' is not loaded in this fixture' } }
      },
      async wait(request, signal) {
        calls.waits.push({ request, signal })
        if (state.waitResult === undefined) throw new Error('test forgot to set state.waitResult')
        return state.waitResult
      },
    },
    sessionQuery: {
      async listSessions(signal) {
        calls.listSignals.push(signal)
        return state.records
      },
      async readSurface(id) {
        return state.surfaces.get(id) ?? { events: [], capturedThroughSeq: -1 }
      },
    },
    agents: {
      get: id => state.liveAgents.get(id),
      list: () => [...state.liveAgents.values()],
    },
    sessions: {
      list: () => [...state.liveSessions.values()],
      get: id => state.liveSessions.get(id),
      async flush(session) {
        calls.flushes.push(session.id)
        return state.flushResult
      },
    },
  }

  apply(ctx)
  return { ctx, tools: toolMap, guides, calls, state, makeAgent }
}

/** Add a caller, two workspaces, and ordinary / hidden / archived Sessions. */
function seedWorld(harness) {
  const { makeAgent, state } = harness
  const caller = makeAgent('s-caller', { createdAt: 100 })
  const idle = makeAgent('s-idle', { createdAt: 200 })
  const running = makeAgent('s-running', { cwd: ALPHA, status: 'running', createdAt: 300 })
  const cold = makeAgent('s-cold', { cwd: ALPHA, createdAt: 250 })
  const subagent = makeAgent('s-sub', {
    cwd: CWD,
    origin: 'subagent',
    parentSession: 's-caller',
    createdAt: 50,
  })
  const side = makeAgent('s-side', { cwd: CWD, origin: 'side', createdAt: 40 })
  const archived = makeAgent('s-arch', { cwd: CWD, createdAt: 30 })

  for (const agent of [caller, idle, running, subagent, side, archived]) {
    state.liveAgents.set(agent.id, agent)
    state.liveSessions.set(agent.id, agent.session)
  }
  // `cold` deliberately exists only in the list; resolveAgent decides whether it can be loaded.
  state.records = [
    { header: running.session.header, live: true, persisted: true },
    { header: cold.session.header, live: false, persisted: true },
    { header: idle.session.header, live: true, persisted: true },
    { header: archived.session.header, live: true, persisted: true },
    { header: subagent.session.header, live: true, persisted: true },
    { header: side.session.header, live: true, persisted: true },
    { header: caller.session.header, live: true, persisted: true },
  ]
  state.workspaces = [
    {
      id: 'ws-current',
      title: 'Current project',
      path: CWD,
      sessionIds: ['s-caller', 's-idle', 's-arch', 's-sub', 's-side'],
    },
    {
      id: 'ws-alpha',
      title: 'Alpha',
      path: ALPHA,
      sessionIds: ['s-running', 's-cold'],
    },
  ]
  state.archives = ['s-arch']
  state.liveTitles = new Map([
    ['s-caller', 'Caller session'],
    ['s-idle', 'Idle session'],
    ['s-running', 'Running session'],
    ['s-sub', 'Subagent child'],
    ['s-side', 'Side conversation'],
    ['s-arch', 'Archived session'],
  ])
  state.coldTitles = new Map([
    ['s-cold', 'Cold session'],
    ['s-arch', 'Archived session'],
    ['s-sub', 'Subagent child'],
    ['s-side', 'Side conversation'],
  ])
  harness.caller = caller
  return { caller, idle, running, cold, subagent, side, archived }
}

/** Convert the seeded workspaces to DSH 0.4's environment-backed shape. */
function seedEnvironmentWorld(harness) {
  const world = seedWorld(harness)
  harness.state.useEnvironments = true
  harness.state.workspaces = harness.state.workspaces.map(workspace => {
    const { path, ...rest } = workspace
    const environmentId = 'env-' + workspace.id.slice(3)
    harness.state.environments.set(environmentId, {
      id: environmentId,
      resources: [{ kind: 'dir', path }],
    })
    return { ...rest, defaultEnvironmentId: environmentId }
  })
  return world
}

function execFor(harness, agent = harness.caller) {
  return { agent, signal: new AbortController().signal }
}

test('registers exactly the six orchestration tools and one shared guidance block', () => {
  const harness = makeHarness()
  assert.deepEqual([...harness.tools.keys()].sort(), [
    'session_archive',
    'session_create',
    'session_list',
    'session_read',
    'session_send',
    'session_wait',
  ])
  for (const tool of harness.tools.values()) {
    assert.equal(tool.host, 'independent')
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.parameters.type, 'object')
  }
  const guidance = [...harness.tools.values()].map(tool => tool.guidance)
  assert.ok(guidance.every(item => item === guidance[0]))
  assert.equal(guidance[0].section, 'session-orchestrator')
  assert.equal(guidance[0].order, 'TOOL_SUBAGENT')
  assert.match(guidance[0].text, /real top-level DSH session/)
  assert.match(guidance[0].text, /attributed to that session/i)
  assert.match(guidance[0].text, /session_archive/)
  assert.match(guidance[0].text, /call session_create once per item in the same turn/)
  assert.match(guidance[0].text, /Do not use subagents for that request/)
})

test('session_create uses the other workspace, sets title, and sends an attributed reply-requested prompt', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const result = await harness.tools.get('session_create').execute({
    workspace: 'Alpha',
    title: 'Permissions audit',
    prompt: 'Audit the permission checks.\nRead AGENTS.md first.',
    agentPreset: 'standard',
  }, execFor(harness))

  assert.equal(harness.calls.create.length, 1)
  assert.deepEqual(harness.calls.create[0], { workspaceId: 'ws-alpha', agentPreset: 'standard' })
  assert.equal(result.sessionId, 's-new-1')
  assert.equal(result.title, 'Permissions audit')
  assert.equal(result.workspaceId, 'ws-alpha')
  assert.equal(result.titleApplied, true)
  assert.equal(result.requestReply, true)
  assert.equal(result.agentPreset, 'standard')
  assert.equal(result.persisted, true)
  assert.equal(result.cursor, 19)
  assert.equal(harness.calls.renames[0].id, 's-new-1')
  assert.equal(harness.calls.renames[0].title, 'Permissions audit')

  assert.equal(harness.calls.followups.length, 1)
  const sent = harness.calls.followups[0]
  assert.equal(sent.id, 's-new-1')
  assert.equal(sent.message.role, 'user')
  assert.deepEqual(sent.message.source, {
    kind: 'agent-message',
    form: 'relay',
    senderSessionId: 's-caller',
  })
  assert.match(sent.message.content[0].text, /^Session s-caller sent a message: Audit the permission checks\./)
  assert.match(sent.message.content[0].text, /\[Reply requested\]/)
  assert.match(sent.message.content[0].text, /session_send with target "s-caller" and requestReply: false/)
  assert.ok(Object.isFrozen(sent.message))
})

test('session_create derives the title and uses the caller workspace when omitted', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const result = await harness.tools.get('session_create').execute({
    prompt: '  ## Investigate memory use\nThen report the leak.',
    requestReply: false,
  }, execFor(harness))

  assert.deepEqual(harness.calls.create[0], { workspaceId: 'ws-current' })
  assert.equal(result.title, 'Investigate memory use')
  assert.equal(result.titleApplied, true)
  assert.equal(result.requestReply, false)
  assert.equal(result.cursor, 19)
  assert.doesNotMatch(harness.calls.followups[0].message.content[0].text, /\[Reply requested\]/)
  assert.equal(harness.calls.renames[0].title, 'Investigate memory use')
})

test('session_create can register an existing directory path and never creates a missing one', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-session-orchestrator-'))
  try {
    const result = await harness.tools.get('session_create').execute({
      workspace: dir,
      prompt: 'Work in the new directory.',
    }, execFor(harness))
    assert.equal(harness.calls.workspaceCreates.at(-1), dir)
    assert.equal(result.workspacePath, dir)
    assert.equal(result.workspaceTitle, basename(dir))
    assert.equal(harness.calls.create.at(-1).workspaceId, 'ws-auto-1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }

  const before = harness.calls.create.length
  await assert.rejects(
    harness.tools.get('session_create').execute({
      workspace: join(tmpdir(), 'definitely-missing-' + Date.now()),
      prompt: 'This must not create anything.',
    }, execFor(harness)),
    /Unknown workspace/,
  )
  assert.equal(harness.calls.create.length, before)
})

test('DSH 0.4 workspaces resolve paths through their default environment and keep legacy path support', async () => {
  const harness = makeHarness()
  seedEnvironmentWorld(harness)
  assert.ok(harness.state.workspaces.every(workspace => workspace.path === undefined))
  harness.state.workspaces[1].title = 'Alpha Project'
  const create = harness.tools.get('session_create')

  const byTitle = await create.execute({
    workspace: 'Alpha Project',
    prompt: 'Use the environment-backed workspace.',
  }, execFor(harness))
  assert.equal(byTitle.workspaceId, 'ws-alpha')
  assert.equal(byTitle.workspacePath, ALPHA)
  assert.equal(byTitle.workspaceTitle, 'Alpha Project')
  assert.deepEqual(harness.calls.create.at(-1), { workspaceId: 'ws-alpha' })

  const byBasename = await create.execute({
    workspace: 'alpha',
    prompt: 'Match the workspace basename.',
  }, execFor(harness))
  assert.equal(byBasename.workspaceId, 'ws-alpha')
  assert.equal(byBasename.workspacePath, ALPHA)

  const byMembership = await create.execute({
    prompt: 'Use the caller workspace.',
  }, execFor(harness))
  assert.equal(byMembership.workspaceId, 'ws-current')
  assert.equal(byMembership.workspacePath, CWD)

  await assert.rejects(
    create.execute({ workspace: 'no-such-workspace', prompt: 'Do not create one.' }, execFor(harness)),
    error => error.message.includes('Known workspaces:') && error.message.includes(ALPHA),
  )
})

test('DSH 0.4 workspace creation and path lookup read the environment main directory', async () => {
  const harness = makeHarness()
  seedEnvironmentWorld(harness)
  const create = harness.tools.get('session_create')
  const dir = await mkdtemp(join(tmpdir(), 'dsh-session-orchestrator-v4-'))
  try {
    const result = await create.execute({
      workspace: dir,
      prompt: 'Register this directory as an environment-backed workspace.',
    }, execFor(harness))
    assert.equal(harness.calls.workspaceCreates.at(-1), dir)
    assert.equal(result.workspaceId, 'ws-auto-1')
    assert.equal(result.workspaceTitle, basename(dir))
    assert.equal(result.workspacePath, dir)
    assert.equal(harness.state.workspaces.at(-1).path, undefined)
    assert.equal(harness.state.workspaces.at(-1).defaultEnvironmentId, 'env-auto-1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }

  const before = harness.state.workspaces.length
  await assert.rejects(
    create.execute({ workspace: join(tmpdir(), 'definitely-missing-v4-' + Date.now()), prompt: 'Do not create.' }, execFor(harness)),
    /Unknown workspace/,
  )
  assert.equal(harness.state.workspaces.length, before)
})

test('session_create rejects empty prompts, subagent callers, and preserves the created id on followup failure', async () => {
  const harness = makeHarness()
  const world = seedWorld(harness)
  const create = harness.tools.get('session_create')

  await assert.rejects(create.execute({ prompt: '   ' }, execFor(harness)), /non-empty prompt/)
  await assert.rejects(
    create.execute({ prompt: 'Child work is not allowed.' }, execFor(harness, world.subagent)),
    /only available to ordinary top-level Sessions/,
  )

  harness.state.failFollowup = true
  await assert.rejects(
    create.execute({ prompt: 'Create then fail followup.' }, execFor(harness)),
    error => {
      assert.match(error.message, /s-new-1/)
      assert.match(error.message, /was created/)
      assert.match(error.message, /Do not create another Session/)
      return true
    },
  )
})

test('session_send queues/steers with sender attribution, optional reply request, and target safety checks', async () => {
  const harness = makeHarness()
  const world = seedWorld(harness)
  const send = harness.tools.get('session_send')

  const queued = await send.execute({
    target: 'Idle session',
    message: 'Please review the draft.',
  }, execFor(harness))
  assert.equal(queued.mode, 'queue')
  assert.equal(queued.requestReply, false)
  assert.equal(queued.wasRunning, false)
  assert.equal(queued.persisted, true)
  assert.equal(queued.cursor, 19)
  assert.equal(harness.calls.followups.length, 1)
  assert.deepEqual(harness.calls.followups[0].message.source, {
    kind: 'agent-message',
    form: 'relay',
    senderSessionId: 's-caller',
  })
  assert.match(harness.calls.followups[0].message.content[0].text, /^Session s-caller sent a message: Please review the draft\.$/)
  assert.doesNotMatch(harness.calls.followups[0].message.content[0].text, /\[Reply requested\]/)

  const steered = await send.execute({
    target: 'Running session',
    message: 'Switch to the safe route.',
    mode: 'steer',
    requestReply: true,
  }, execFor(harness))
  assert.equal(steered.mode, 'steer')
  assert.equal(steered.requestReply, true)
  assert.equal(steered.wasRunning, true)
  assert.equal(steered.cursor, 19)
  assert.equal(harness.calls.steers.length, 1)
  assert.match(harness.calls.steers[0].message.content[0].text, /Switch to the safe route\./)
  assert.match(harness.calls.steers[0].message.content[0].text, /\[Reply requested\]/)

  for (const [args, pattern] of [
    [{ target: 's-caller', message: 'self' }, /cannot target the Session that is calling it/],
    [{ target: 's-arch', message: 'archived' }, /is archived/],
    [{ target: 's-sub', message: 'subagent' }, /delegated subagent Session/],
    [{ target: 's-side', message: 'side' }, /side conversation/],
    [{ target: 'No such target', message: 'x' }, /No Session matches target/],
    [{ target: 'Idle session', message: 'x', mode: 'bogus' }, /mode must be "queue" or "steer"/],
    [{ target: 'Idle session', message: ' ' }, /non-empty message/],
  ]) {
    await assert.rejects(send.execute(args, execFor(harness)), pattern)
  }
})

test('session_send refuses an ambiguous title instead of guessing', async () => {
  const harness = makeHarness()
  const world = seedWorld(harness)
  const duplicate = harness.makeAgent('s-duplicate', { cwd: ALPHA, createdAt: 20 })
  harness.state.liveAgents.set(duplicate.id, duplicate)
  harness.state.liveSessions.set(duplicate.id, duplicate.session)
  harness.state.records.push({ header: duplicate.session.header, live: true, persisted: true })
  harness.state.liveTitles.set(duplicate.id, 'Idle session')

  await assert.rejects(
    harness.tools.get('session_send').execute({ target: 'Idle session', message: 'hello' }, execFor(harness)),
    /ambiguous/,
  )
  await assert.rejects(
    harness.tools.get('session_send').execute({ target: world.idle.id, message: '' }, execFor(harness)),
    /non-empty message/,
  )
})

test('session_list omits hidden/non-addressable rows and reports status, title, workspace, query, and limit', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const list = harness.tools.get('session_list')
  const exec = execFor(harness)

  const all = await list.execute({}, exec)
  assert.equal(all.total, 3)
  assert.equal(all.shown, 3)
  assert.deepEqual(all.sessions.map(row => row.sessionId), ['s-running', 's-cold', 's-idle'])
  assert.deepEqual(all.sessions.map(row => row.title), ['Running session', 'Cold session', 'Idle session'])
  assert.deepEqual(all.sessions.map(row => row.status), ['running', 'cold', 'idle'])
  assert.equal(all.sessions[0].workspaceId, 'ws-alpha')
  assert.equal(all.sessions[2].workspaceId, 'ws-current')
  assert.equal(all.sessions[0].cwd, ALPHA)

  harness.state.currentCwds.set('s-idle', 'C:\\work\\changed-idle')
  const moved = await list.execute({ query: 'changed-idle' }, exec)
  assert.deepEqual(moved.sessions.map(row => row.sessionId), ['s-idle'])
  assert.equal(moved.sessions[0].cwd, 'C:\\work\\changed-idle')
  harness.state.currentCwds.delete('s-idle')

  const filtered = await list.execute({ query: 'alpha' }, exec)
  assert.deepEqual(filtered.sessions.map(row => row.sessionId), ['s-running', 's-cold'])
  assert.equal(filtered.total, 2)

  const limited = await list.execute({ limit: 1 }, exec)
  assert.equal(limited.total, 3)
  assert.equal(limited.shown, 1)
  assert.equal(limited.sessions.length, 1)
  assert.ok(harness.calls.listSignals.includes(exec.signal))
  await assert.rejects(list.execute({ limit: 0 }, exec), /between 1 and 50/)
})

test('session_read returns visible text only, attributes peer messages, and supports sinceSeq and limit', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  harness.state.surfaces.set('s-idle', {
    capturedThroughSeq: 9,
    events: [
      {
        seq: 1,
        type: 'user/message',
        data: { content: [{ type: 'text', text: 'Hello from the user.' }], source: { kind: 'user' } },
      },
      {
        seq: 2,
        type: 'assistant/message',
        data: { message: { content: [
          { type: 'reasoning', text: 'private chain of thought' },
          { type: 'text', text: 'Answer one.' },
        ] } },
      },
      {
        seq: 3,
        type: 'user/message',
        data: {
          content: [{ type: 'text', text: 'Note from another session.' }],
          source: { kind: 'agent-message', form: 'relay', senderSessionId: 's-running' },
        },
      },
      {
        seq: 4,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'tool-call', id: 'call-1' }] } },
      },
      {
        seq: 5,
        type: 'assistant/message',
        data: { message: { content: [{ type: 'text', text: 'Answer two.' }] } },
      },
      {
        seq: 6,
        type: 'user/message',
        data: {
          content: [{ type: 'text', text: '<system-reminder>Runtime context should not be read back.</system-reminder>' }],
          source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
        },
      },
      {
        seq: 7,
        type: 'user/message',
        data: {
          content: [{ type: 'text', text: 'Time sampled while preparing turn 1, step 1.' }],
          source: { kind: 'time-context', form: 'snapshot', sections: [] },
        },
      },
    ],
  })

  const read = harness.tools.get('session_read')
  const all = await read.execute({ target: 'Idle session' }, execFor(harness))
  assert.equal(all.sessionId, 's-idle')
  assert.equal(all.latestSeq, 9)
  assert.equal(all.running, false)
  assert.equal(all.truncated, false)
  assert.equal(all.total, 4)
  assert.deepEqual(all.messages.map(message => [message.seq, message.role, message.text]), [
    [1, 'user', 'Hello from the user.'],
    [2, 'assistant', 'Answer one.'],
    [3, 'user', 'Note from another session.'],
    [5, 'assistant', 'Answer two.'],
  ])
  assert.equal(all.messages[2].sender, 's-running')
  assert.equal(all.messages[1].sender, undefined)
  assert.doesNotMatch(JSON.stringify(all), /private chain of thought|call-1|Runtime context|Time sampled/)

  const newer = await read.execute({ target: 's-idle', sinceSeq: 2, limit: 1 }, execFor(harness))
  assert.equal(newer.total, 2)
  assert.equal(newer.truncated, true)
  assert.deepEqual(newer.messages.map(message => message.seq), [5])
  assert.equal(newer.messages[0].text, 'Answer two.')
})

test('session_read pages older messages and continues a clipped message by seq and offset', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const longText = 'L'.repeat(5000)
  harness.state.surfaces.set('s-idle', {
    capturedThroughSeq: 4,
    events: [
      { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: 'Oldest user message.' }], source: { kind: 'user' } } },
      { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Older assistant message.' }] } } },
      { seq: 3, type: 'user/message', data: { content: [{ type: 'text', text: 'Newer user message.' }], source: { kind: 'user' } } },
      { seq: 4, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: longText }] } } },
    ],
  })
  const read = harness.tools.get('session_read')
  const exec = execFor(harness)

  const newest = await read.execute({ target: 'Idle session', limit: 2 }, exec)
  assert.equal(newest.total, 4)
  assert.equal(newest.truncated, true)
  assert.deepEqual(newest.messages.map(message => message.seq), [3, 4])
  assert.equal(newest.messages[1].clipped, true)
  assert.equal(newest.messages[1].text.length, 4000)
  assert.equal(newest.messages[1].nextCharOffset, 4000)
  assert.match(read.output.render({}, newest)[0].text, /beforeSeq=3/)
  assert.match(read.output.render({}, newest)[0].text, /messageSeq=4 and charOffset=4000/)

  const older = await read.execute({ target: 'Idle session', beforeSeq: 3, limit: 2 }, exec)
  assert.equal(older.total, 2)
  assert.equal(older.truncated, false)
  assert.deepEqual(older.messages.map(message => message.seq), [1, 2])

  const rest = await read.execute({ target: 'Idle session', messageSeq: 4, charOffset: 4000 }, exec)
  assert.equal(rest.total, 1)
  assert.equal(rest.messages[0].text.length, 1000)
  assert.equal(rest.messages[0].text, 'L'.repeat(1000))
  assert.equal(rest.messages[0].clipped, undefined)
  assert.equal(rest.truncated, false)

  const wholeStart = await read.execute({ target: 'Idle session', messageSeq: 4 }, exec)
  assert.equal(wholeStart.messages[0].clipped, true)
  assert.equal(wholeStart.messages[0].nextCharOffset, 4000)
  await assert.rejects(read.execute({ target: 's-idle', charOffset: 0 }, exec), /charOffset requires messageSeq/)
  await assert.rejects(read.execute({ target: 's-idle', messageSeq: 999 }, exec), /No user or assistant text message with seq 999/)
})

test('session_wait forwards a bounded host wait request and returns reasoned state plus newest assistant text', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  harness.state.waitResult = {
    reason: 'idle',
    state: { cursor: 12, active: true, running: false, queue: [], pendingInput: [] },
    output: {
      truncated: true,
      records: [
        { type: 'event', event: { type: 'assistant/message', seq: 12, data: { message: { content: [
          { type: 'text', text: 'Latest answer.' },
          { type: 'reasoning', text: 'not for output' },
        ] } } } },
        { type: 'event', event: { type: 'assistant/message', seq: 11, data: { message: { content: [
          { type: 'text', text: 'Earlier answer.' },
        ] } } } },
        { type: 'event', event: { type: 'user/message', seq: 10, data: { content: [{ type: 'text', text: 'not assistant output' }] } } },
      ],
    },
  }
  const wait = harness.tools.get('session_wait')
  const exec = execFor(harness)
  const result = await wait.execute({ target: 'Running session', timeoutMs: 5000, afterSeq: 3 }, exec)

  assert.deepEqual(harness.calls.waits[0].request, {
    sessionId: 's-running',
    timeoutMs: 5000,
    maxMessages: 2,
    afterSeq: 3,
  })
  assert.equal(harness.calls.waits[0].signal, exec.signal)
  assert.equal(result.reason, 'idle')
  assert.equal(result.cursor, 12)
  assert.equal(result.running, false)
  assert.equal(result.active, true)
  assert.equal(result.truncated, true)
  assert.deepEqual(result.pendingInput, [])
  assert.deepEqual(result.messages, [
    { seq: 11, text: 'Earlier answer.' },
    { seq: 12, text: 'Latest answer.' },
  ])
  assert.equal(result.queued, 0)
  assert.equal(typeof result.waitedMs, 'number')
  assert.ok(result.waitedMs >= 0)

  harness.state.waitResult = {
    reason: 'input-required',
    state: { cursor: 14, active: true, running: true, queue: [{}], pendingInput: ['question'] },
    output: { truncated: false, records: [] },
  }
  const blocked = await wait.execute({ target: 's-idle', timeoutMs: 1000 }, exec)
  assert.equal(blocked.reason, 'input-required')
  assert.deepEqual(blocked.pendingInput, ['question'])
  assert.equal(blocked.queued, 1)
  const rendered = wait.output.render({}, blocked)[0].text
  assert.match(rendered, /waiting for user input: question/)
  assert.match(rendered, /Do not answer for the user/)

  await assert.rejects(wait.execute({ target: 's-idle', timeoutMs: 300_001 }, exec), /between 1000 and 300000/)
})

test('session_wait gives a clear failure if the host wait fails', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  harness.state.waitResult = undefined
  await assert.rejects(
    harness.tools.get('session_wait').execute({ target: 'Idle session' }, execFor(harness)),
    /Waiting on Session s-idle failed/,
  )
})

test('session_archive delegates to the workspace registry and passes the stop option', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const archive = harness.tools.get('session_archive')
  const result = await archive.execute({ target: 'Cold session' }, execFor(harness))
  assert.deepEqual(result, {
    sessionId: 's-cold',
    title: 'Cold session',
    archived: true,
    stopRequested: false,
  })
  assert.deepEqual(harness.calls.archives[0], { id: 's-cold', options: { stopActivity: false } })

  await archive.execute({ target: 's-running', stop: true }, execFor(harness))
  assert.deepEqual(harness.calls.archives[1], { id: 's-running', options: { stopActivity: true } })

  harness.state.archiveError = new Error('session is active')
  await assert.rejects(
    archive.execute({ target: 'Idle session' }, execFor(harness)),
    /Could not archive Session s-idle: session is active.*stop: true/,
  )
  await assert.rejects(
    archive.execute({ target: 's-caller' }, execFor(harness)),
    /cannot target the Session that is calling it/,
  )
})

test('mutating tools stop at an already-cancelled signal and session_send stops waiting for a cold restore', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  const cancelled = new AbortController()
  cancelled.abort(new Error('cancelled by test'))
  const abortedExec = { agent: harness.caller, signal: cancelled.signal }
  await assert.rejects(
    harness.tools.get('session_create').execute({ prompt: 'must not start' }, abortedExec),
    /cancelled by test/,
  )
  await assert.rejects(
    harness.tools.get('session_send').execute({ target: 'Idle session', message: 'must not send' }, abortedExec),
    /cancelled by test/,
  )
  await assert.rejects(
    harness.tools.get('session_archive').execute({ target: 'Idle session' }, abortedExec),
    /cancelled by test/,
  )
  assert.equal(harness.calls.create.length, 0)
  assert.equal(harness.calls.followups.length, 0)
  assert.equal(harness.calls.archives.length, 0)

  // Simulate a cold restore that has not settled yet, then cancel the tool call.
  harness.ctx.sessionController.resolveAgent = () => new Promise(() => {})
  const during = new AbortController()
  const pending = harness.tools.get('session_send').execute(
    { target: 'Idle session', message: 'must not be delivered after cancellation' },
    { agent: harness.caller, signal: during.signal },
  )
  await new Promise(resolve => setTimeout(resolve, 0))
  during.abort(new Error('cancelled during cold restore'))
  await assert.rejects(pending, /cancelled during cold restore/)
  assert.equal(harness.calls.followups.length, 0)
})

test('session_create persists the creator link used by the sidebar hierarchy', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  await harness.tools.get('session_create').execute({ prompt: 'Create a linked child.' }, execFor(harness))
  const payload = JSON.parse(await readFile(
    join(TEST_HOME, 'session-orchestrator', 'tree.json'),
    'utf8',
  ))
  assert.equal(payload.version, 1)
  assert.equal(payload.parents['s-new-1'], 's-caller')
})

test('the Host hierarchy route returns the creator map and refuses non-GET methods', async () => {
  const harness = makeHarness()
  seedWorld(harness)
  await harness.tools.get('session_create').execute({ prompt: 'Create a routed child.' }, execFor(harness))
  const route = harness.calls.routes.find(entry => entry.path === '/api/session-orchestrator/tree')
  assert.ok(route)
  assert.equal(route.kind, 'exact')

  const makeResponse = () => ({
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    end(body) { this.body = body === undefined ? '' : String(body) },
  })
  const ok = makeResponse()
  await route.handler({ method: 'GET' }, ok)
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['cache-control'], 'no-store')
  assert.equal(JSON.parse(ok.body).parents['s-new-1'], 's-caller')

  const refused = makeResponse()
  await route.handler({ method: 'POST' }, refused)
  assert.equal(refused.statusCode, 405)
  assert.equal(refused.headers.allow, 'GET, HEAD')
})

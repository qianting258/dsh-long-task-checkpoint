import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN_DIR, deadPid, errorResult, execFor, makeTemp, okResult, silentLogger, startInput } from './helpers.mjs'

const MARKER = '@@LONG_TASK_CHECKPOINT@@'

async function copyPlugin() {
  const temp = await makeTemp('dsh-checkpoint-plugin-')
  const plugin = path.join(temp, 'plugin')
  await fs.cp(PLUGIN_DIR, plugin, {
    recursive: true,
    filter(source) {
      return !(path.dirname(source) === PLUGIN_DIR && path.basename(source) === 'checkpoint')
    },
  })
  return { temp, plugin }
}

function fakeAgentContext(profileContext) {
  const tools = new Map()
  const commands = new Map()
  const hooks = new Map()
  const promptCalls = []
  const createCalls = []
  const resolveCalls = []
  const promptSections = []
  const listCalls = []
  const projectionCalls = []
  const mutable = { createError: null, promptError: null, resolveError: null, listError: null, projectionError: null, missing: new Set(), created: 0, sessions: [], projectionTitles: {} }
  const ctx = {
    tools: { register(definition) { tools.set(definition.name, definition) } },
    commands: { register(definition) { commands.set(definition.name, definition) } },
    on(name, listener) {
      hooks.set(name, [...(hooks.get(name) ?? []), listener])
    },
    sessionController: {
      async resolveAgent(sessionId) {
        resolveCalls.push(sessionId)
        if (mutable.resolveError) throw mutable.resolveError
        if (mutable.missing.has(sessionId)) {
          return { error: { code: 'session/not-found', message: `session ${sessionId} not found` } }
        }
        const row = mutable.sessions.find(item => item.sessionId === sessionId)
        return { agent: { session: { id: sessionId, header: { cwd: row?.cwd || '/tmp/checkpoint-test-workspace', agentPreset: row?.agentPreset || 'standard' } } } }
      },
      async list(_request, signal) {
        listCalls.push(signal)
        if (mutable.listError) throw mutable.listError
        return { items: mutable.sessions.map(item => ({ ...item, projections: item.projections ?? { kind: 'cached', asOfSeq: 1, values: item.title == null ? {} : { title: item.title } } })) }
      },
      async projections(request, signal) {
        projectionCalls.push({ sessionId: request.sessionId, signal })
        if (mutable.projectionError) throw mutable.projectionError
        return { kind: 'sequenced', values: { title: mutable.projectionTitles[request.sessionId] ?? null } }
      },
      async create(request) {
        createCalls.push(request)
        if (mutable.createError) throw mutable.createError
        mutable.created += 1
        return { sessionId: `s-restored-${mutable.created}`, agentPreset: request.agentPreset }
      },
      async prompt(request, signal) {
        promptCalls.push({ request, signal })
        if (mutable.promptError) throw mutable.promptError
        return { accepted: true }
      },
    },
    systemPrompt: {
      getSectionOrder(sectionName) {
        return sectionName === 'TEAM_POLICY' ? 600 : 0
      },
      section(definition) {
        promptSections.push(definition)
        return () => {}
      },
    },
    get(name) {
      return name === 'profileContext' ? profileContext : undefined
    },
    provide() {},
  }
  return { ctx, tools, commands, hooks, promptCalls, createCalls, resolveCalls, promptSections, listCalls, projectionCalls, mutable }
}

async function loadPlugin(plugin, label) {
  delete globalThis[Symbol.for('dsh.long-task-checkpoint.host-runtime-id')]
  const url = `${pathToFileURL(path.join(plugin, 'index.js')).href}?test=${label}-${Date.now()}-${Math.random()}`
  return await import(url)
}

function payloadFrom(commandResult) {
  const at = commandResult.text.lastIndexOf(MARKER)
  assert.ok(at >= 0, `marker missing: ${commandResult.text}`)
  return JSON.parse(commandResult.text.slice(at + MARKER.length))
}

function isolateProfile(t, temp) {
  const previous = process.env.DSH_PROFILE_DIR
  const profile = path.join(temp, 'profile')
  process.env.DSH_PROFILE_DIR = profile
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
  })
  return path.join(profile, 'plugin-data', 'long-task-checkpoint')
}

function invocation(sessionId = 's1', rawInput = '') {
  return {
    commandId: 'cmd-test',
    agent: { session: { id: sessionId, header: { cwd: '/tmp/checkpoint-test-workspace', agentPreset: 'standard' } } },
    rawInput,
    attachments: [],
  }
}

async function command(ctx, commandDef, sessionId, request) {
  return await commandDef.handler(invocation(sessionId, typeof request === 'string' ? request : JSON.stringify(request)))
}

async function preTool(hooks, exec) {
  let called = false
  const decision = await hooks.get('tools/pre-execute')[0](exec, async () => {
    called = true
    return { kind: 'accept', called: true }
  })
  return { decision, called }
}

async function postTool(hooks, exec, result) {
  return await hooks.get('tools/post-execute')[0](exec, result, async () => result)
}

test('registered tools/commands persist only inside the plugin data profile and resume in the original conversation', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const root = isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'main')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, { everyTurns: 2 })
  assert.equal(fake.promptSections.length, 1)
  assert.equal(fake.promptSections[0].name, 'long-task-checkpoint:workflow')
  assert.equal(fake.promptSections[0].order, 650)
  assert.equal(fake.promptSections[0].interpolate, false)
  assert.match(fake.promptSections[0].text, /checkpoint_start/)
  assert.match(fake.promptSections[0].text, /tools\.checkpoint_declare/)
  const start = fake.tools.get('checkpoint_start')
  const update = fake.tools.get('checkpoint_update')
  const declare = fake.tools.get('checkpoint_declare')
  const status = fake.tools.get('checkpoint_status')
  assert.ok(start && update && declare && status && fake.commands.get('checkpoint'))
  const started = await start.execute(startInput(), execFor('checkpoint_start', {}, 's1', 'start-call'))
  assert.equal(started.ok, true)
  const taskId = started.taskId
  const dir = path.join(root, taskId)
  assert.equal(started.checkpointDir, dir)
  assert.equal((await fs.stat(path.join(dir, 'checkpoint.json'))).isFile(), true)
  assert.equal((await fs.stat(path.join(dir, 'checkpoint.md'))).isFile(), true)
  await assert.rejects(() => fs.stat(path.join(plugin, 'checkpoint')), { code: 'ENOENT' })

  const sendArgs = { to: 'ops', body: 'once' }
  const declared = await declare.execute(
    { toolName: 'send_notification', arguments: sendArgs },
    execFor('checkpoint_declare', {}, 's1', 'declare-1'),
  )
  assert.equal(declared.ok, true)
  assert.equal(declared.effectStatus, 'declared')
  const send = execFor('send_notification', sendArgs, 's1', 'send-1')
  assert.equal((await preTool(fake.hooks, send)).called, true)
  assert.equal((await status.execute({}, execFor('checkpoint_status', {}, 's1', 'status-1'))).checkpoint.runtime.frozen, false)
  const persistedInFlight = await status.execute({}, execFor('checkpoint_status', {}, 's1', 'status-2'))
  assert.equal(persistedInFlight.checkpoint.sideEffects[0].status, 'in_flight')
  await postTool(fake.hooks, send, okResult())
  const persistedDone = await status.execute({}, execFor('checkpoint_status', {}, 's1', 'status-3'))
  assert.equal(persistedDone.checkpoint.sideEffects[0].status, 'done')
  const duplicate = await preTool(fake.hooks, execFor('send_notification', { body: 'once', to: 'ops' }, 's1', 'send-2'))
  assert.equal(duplicate.called, false)
  assert.equal(duplicate.decision.kind, 'deny')

  const readOnly = await preTool(fake.hooks, execFor('read', { file_path: '/tmp/whatever' }, 's1', 'read-1'))
  assert.equal(readOnly.called, true)

  const updated = await update.execute({
    steps: [
      { id: 's1', title: '准备工作目录', status: 'done' },
      { id: 's2', title: '发送通知', status: 'done', evidence: '回执已收到' },
      { id: 's3', title: '生成报告', status: 'in_progress' },
    ],
    nextStep: { stepId: 's3', action: '生成报告并校验大小' },
    addDecisions: [{ decision: '使用 JSON + Markdown', rationale: '机器恢复与人工审查兼顾', rejected: ['只保存聊天截图'] }],
  }, execFor('checkpoint_update', {}, 's1', 'update-1'))
  assert.equal(updated.ok, true)
  assert.equal(updated.summary.steps[2].status, 'in_progress')
  assert.equal(updated.summary.decisionCount, 2)

  const paused = await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'pause', taskId })
  const pausedPayload = payloadFrom(paused)
  assert.equal(pausedPayload.ok, true)
  assert.equal(pausedPayload.summary.status, 'paused')
  assert.equal(pausedPayload.summary.canResume, true)

  const resumed = await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'resume', taskId })
  const resumedPayload = payloadFrom(resumed)
  assert.equal(resumedPayload.ok, true)
  assert.equal(resumedPayload.sessionId, 's1')
  assert.equal(resumedPayload.destination, 'original')
  assert.equal(resumedPayload.summary.activeSessionId, 's1')
  assert.equal(fake.createCalls.length, 0)
  assert.deepEqual(fake.resolveCalls, ['s1'])
  assert.equal(fake.promptCalls.length, 1)
  assert.equal(fake.promptCalls[0].request.sessionId, 's1')
  const prompt = fake.promptCalls[0].request.content[0].text
  assert.match(prompt, /最小下一步/)
  assert.match(prompt, /生成报告并校验大小/)
  assert.match(prompt, /即使正在原对话中继续/)
  assert.doesNotMatch(prompt, /旧对话正文/)
  assert.equal(prompt.includes('ops@example.test'), false)

  // A second click cannot create another session while the resumed task is active in this process.
  const again = payloadFrom(await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'resume', taskId }))
  assert.equal(again.ok, false)
  assert.equal(again.error.code, 'ORIGINAL_ACTIVE')
  assert.equal(fake.createCalls.length, 0)
  // Resuming in place keeps the original conversation as the authoritative one.
  const continuedUpdate = await update.execute({ nextStep: '原对话里的下一步' }, execFor('checkpoint_update', {}, 's1', 'update-2'))
  assert.equal(continuedUpdate.ok, true)
  assert.equal(continuedUpdate.summary.nextStep.action, '原对话里的下一步')

  const humanStatus = await command(fake.ctx, fake.commands.get('checkpoint'), 's1', 'status')
  assert.equal(humanStatus.kind, 'success')
  assert.match(humanStatus.text, /## 最小下一步/)
  assert.equal(humanStatus.text.includes(MARKER), false)
})

test('resume can continue in the current conversation, explicitly open a clean one, then switch back', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'destinations')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const checkpoint = fake.commands.get('checkpoint')
  const started = await fake.tools.get('checkpoint_start').execute(startInput(), execFor('checkpoint_start', {}, 's1', 'start'))
  const taskId = started.taskId

  await command(fake.ctx, checkpoint, 's1', { op: 'pause', taskId })
  let result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'current' }))
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's1')
  assert.equal(result.destination, 'current')
  assert.equal(result.summary.activeSessionId, 's1')
  assert.equal(fake.createCalls.length, 0)
  assert.equal(fake.promptCalls.length, 1)

  await command(fake.ctx, checkpoint, 's1', { op: 'pause', taskId })
  result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'new' }))
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's-restored-1')
  assert.equal(result.destination, 'new')
  assert.equal(result.summary.activeSessionId, 's-restored-1')
  assert.equal(fake.createCalls.length, 1)
  assert.equal(fake.promptCalls.length, 2)
  assert.equal(fake.promptCalls[1].request.sessionId, 's-restored-1')

  await command(fake.ctx, checkpoint, 's-restored-1', { op: 'pause', taskId })
  result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'current' }))
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's1')
  assert.equal(result.summary.activeSessionId, 's1')
  assert.equal(fake.createCalls.length, 1)
  assert.equal(fake.promptCalls.length, 3)
  const staleUpdate = await fake.tools.get('checkpoint_update').execute({ nextStep: '旧会话里的下一步' }, execFor('checkpoint_update', {}, 's-restored-1', 'update-stale'))
  assert.equal(staleUpdate.ok, false)
  assert.equal(staleUpdate.error.code, 'SUPERSEDED_SESSION')
})

test('resume refuses a conversation already bound to another unfinished task', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'session-conflict')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const checkpoint = fake.commands.get('checkpoint')
  const start = fake.tools.get('checkpoint_start')
  await start.execute(startInput({ goal: '任务 A' }), execFor('checkpoint_start', {}, 's1', 'start-a'))
  const taskB = await start.execute(startInput({ goal: '任务 B' }), execFor('checkpoint_start', {}, 's2', 'start-b'))
  await command(fake.ctx, checkpoint, 's2', { op: 'pause', taskId: taskB.taskId })

  const result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId: taskB.taskId, destination: 'current' }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'SESSION_IN_USE')
  assert.match(result.error.message, /未完成任务/)
  assert.equal(fake.createCalls.length, 0)
  assert.equal(fake.promptCalls.length, 0)
  const after = await fake.tools.get('checkpoint_status').execute({ taskId: taskB.taskId }, execFor('checkpoint_status', {}, 's2', 'status-b'))
  assert.equal(after.checkpoint.status, 'paused')
  assert.equal(after.checkpoint.runtime.activeSessionId, 's2')
})

test('a missing original conversation leaves the checkpoint paused instead of silently creating a new chat', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'missing-original')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const checkpoint = fake.commands.get('checkpoint')
  const started = await fake.tools.get('checkpoint_start').execute(startInput(), execFor('checkpoint_start', {}, 's1', 'start'))
  const taskId = started.taskId
  await command(fake.ctx, checkpoint, 's1', { op: 'pause', taskId })
  fake.mutable.missing.add('s1')

  const result = payloadFrom(await command(fake.ctx, checkpoint, 's2', { op: 'resume', taskId }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'RESUME_SESSION_UNAVAILABLE')
  assert.match(result.error.message, /改选/)
  assert.equal(fake.createCalls.length, 0)
  assert.equal(fake.promptCalls.length, 0)
  let state = (await fake.tools.get('checkpoint_status').execute({}, execFor('checkpoint_status', {}, 's2', 'status'))).checkpoint
  assert.equal(state.status, 'paused')
  assert.equal(state.runtime.activeSessionId, 's1')
  assert.match(state.runtime.lastResumeError, /not found/)

  const explicitNew = payloadFrom(await command(fake.ctx, checkpoint, 's2', { op: 'resume', taskId, destination: 'new' }))
  assert.equal(explicitNew.ok, true)
  assert.equal(explicitNew.sessionId, 's-restored-1')
  assert.equal(fake.createCalls.length, 1)
})

test('prompt/create failures leave the task paused and resumable; a restart clears stale blockers', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'failure')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const started = await fake.tools.get('checkpoint_start').execute(startInput(), execFor('checkpoint_start', {}, 's1', 'start'))
  const taskId = started.taskId
  await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'pause', taskId })

  fake.mutable.createError = new Error('quota exhausted')
  let result = payloadFrom(await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'resume', taskId, destination: 'new' }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'RESUME_CREATE_FAILED')
  let state = (await fake.tools.get('checkpoint_status').execute({}, execFor('checkpoint_status', {}, 's1', 'status'))).checkpoint
  assert.equal(state.status, 'paused')
  assert.match(state.runtime.lastResumeError, /quota exhausted/)

  fake.mutable.createError = null
  fake.mutable.promptError = new Error('network down')
  result = payloadFrom(await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'resume', taskId, destination: 'new' }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'RESUME_PROMPT_FAILED')
  assert.equal(fake.createCalls.length, 2)
  const afterPromptFailure = await fake.tools.get('checkpoint_status').execute({}, execFor('checkpoint_status', {}, 's1', 'status2'))
  assert.equal(afterPromptFailure.checkpoint.status, 'paused')
  assert.equal(afterPromptFailure.checkpoint.runtime.activeSessionId, 's-restored-1')
  assert.equal(afterPromptFailure.checkpoint.runtime.sessionIds.length, 2)

  fake.mutable.promptError = null
  result = payloadFrom(await command(fake.ctx, fake.commands.get('checkpoint'), 's1', { op: 'resume', taskId }))
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, 's-restored-1')
  assert.equal(result.destination, 'original')
  assert.equal(fake.createCalls.length, 2)
  assert.equal(fake.promptCalls.length, 2)
})

test('an interrupted in-flight effect on process restart is frozen and the resume prompt tells the Agent to wait', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const firstModule = await loadPlugin(plugin, 'before-crash')
  const first = fakeAgentContext()
  const crashedPid = deadPid()
  firstModule.apply(first.ctx, { runtimeId: `p${crashedPid}-before-crash` })
  const started = await first.tools.get('checkpoint_start').execute(startInput(), execFor('checkpoint_start', {}, 's1', 'start'))
  const taskId = started.taskId
  const interrupted = execFor('write_file', { file_path: '/tmp/checkpoint-test-workspace/out.txt' }, 's1', 'write-1')
  const declared = await first.tools.get('checkpoint_declare').execute(
    { toolName: 'write_file', arguments: { file_path: '/tmp/checkpoint-test-workspace/out.txt' } },
    execFor('checkpoint_declare', {}, 's1', 'declare-1'),
  )
  assert.equal(declared.ok, true)
  assert.equal((await preTool(first.hooks, interrupted)).called, true)
  // The process disappears before tools/post-execute: no afterTool call and no status pause.

  const secondModule = await loadPlugin(plugin, 'after-crash')
  const second = fakeAgentContext()
  secondModule.apply(second.ctx, { runtimeId: `p${process.pid}-after-crash-${Date.now()}` })
  const result = payloadFrom(await command(second.ctx, second.commands.get('checkpoint'), 's1', { op: 'resume', taskId }))
  assert.equal(result.ok, true)
  assert.equal(result.convertedUncertain, 1)
  assert.equal(result.frozen, true)
  assert.equal(result.summary.pendingCount, 1)
  assert.equal(result.summary.sideEffects[0].status, 'uncertain')
  assert.equal(result.summary.sideEffects[0].attempts, 1)
  const prompt = second.promptCalls[0].request.content[0].text
  assert.match(prompt, /安全闸门为冻结/)
  assert.match(prompt, /待确认/)
  assert.match(prompt, /fx-1/)
  assert.match(prompt, /绝不能猜测或重试/)
  // No automatic retry command/tool was dispatched anywhere in either fake context.
  assert.equal(first.promptCalls.length, 0)
  assert.equal(second.promptCalls.length, 1)
})

test('sidebar operations list tasks, save immediately, and grant at most one user-approved repeat', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const checkpointRoot = isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'ui-ops')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, { runtimeId: `p${process.pid}-ui-ops-${Date.now()}` })
  const checkpoint = fake.commands.get('checkpoint')
  const started = await fake.tools.get('checkpoint_start').execute(
    startInput(), execFor('checkpoint_start', {}, 's1', 'ui-start'),
  )
  assert.equal(started.ok, true)
  const taskId = started.taskId
  const args = { to: 'ops', body: 'ui-once' }
  await fake.tools.get('checkpoint_declare').execute(
    { toolName: 'send_notification', arguments: args },
    execFor('checkpoint_declare', {}, 's1', 'ui-declare'),
  )
  const firstExec = execFor('send_notification', args, 's1', 'ui-send-1')
  assert.equal((await preTool(fake.hooks, firstExec)).called, true)
  await postTool(fake.hooks, firstExec, okResult())

  const status = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'status' }))
  assert.equal(status.ok, true)
  assert.equal(status.tasks.length, 1)
  assert.equal(status.tasks[0].taskId, taskId)
  assert.equal(status.summary.checkpointPath, path.join(checkpointRoot, taskId, 'checkpoint.json'))
  assert.equal(status.summary.markdownPath, path.join(checkpointRoot, taskId, 'checkpoint.md'))
  assert.equal(status.summary.completedEffects.length, 1)
  assert.equal(status.summary.completedEffects[0].toolName, 'send_notification')

  const beforeSave = status.summary.revision
  const saved = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'save', taskId }))
  assert.equal(saved.ok, true)
  assert.equal(saved.revision, beforeSave + 1)
  assert.equal(saved.savedAt, saved.summary.updatedAt)

  const protectedAgain = await preTool(fake.hooks, execFor('send_notification', args, 's1', 'ui-send-2'))
  assert.equal(protectedAgain.called, false)
  assert.equal(protectedAgain.decision.kind, 'deny')
  const allowed = payloadFrom(await command(fake.ctx, checkpoint, 's1', {
    op: 'allow-repeat', taskId, effectId: 'fx-1',
  }))
  assert.equal(allowed.ok, true)
  assert.equal(allowed.summary.sideEffects[0].status, 'approved_retry')
  assert.equal(allowed.continuation.queued, true)
  assert.equal(fake.promptCalls.length, 1)
  const repeatExec = execFor('send_notification', args, 's1', 'ui-send-3')
  assert.equal((await preTool(fake.hooks, repeatExec)).called, true)
  await postTool(fake.hooks, repeatExec, okResult())
  const finalStatus = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'status' }))
  assert.equal(finalStatus.summary.completedEffects.length, 1)
  assert.equal(finalStatus.summary.completedEffects[0].attempts, 2)
  assert.equal((await preTool(fake.hooks, execFor('send_notification', args, 's1', 'ui-send-4'))).called, false)

  const missingSelection = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume' }))
  assert.equal(missingSelection.ok, false)
  assert.equal(missingSelection.error.code, 'INVALID_INPUT')
})

test('the Host uses the launcher profileContext directory when DSH_PROFILE_DIR is absent', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  const previous = process.env.DSH_PROFILE_DIR
  delete process.env.DSH_PROFILE_DIR
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previous
  })
  const profileDir = path.join(temp, 'profile-context')
  const fake = fakeAgentContext({ dir: profileDir })
  const mod = await loadPlugin(plugin, 'profile-context-root')
  mod.apply(fake.ctx, { runtimeId: `p${process.pid}-profile-context-${Date.now()}` })
  const started = await fake.tools.get('checkpoint_start').execute(startInput(), execFor('checkpoint_start', {}, 's1', 'ctx-start'))
  assert.equal(started.ok, true)
  assert.equal(
    started.checkpointPath,
    path.join(profileDir, 'plugin-data', 'long-task-checkpoint', started.taskId, 'checkpoint.json'),
  )
  const saved = await fs.readFile(started.checkpointPath, 'utf8')
  assert.match(saved, /"schemaVersion": 1/)
})

test('a PTC run_code entry is auto-recorded and its nested binding still needs declaration', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const fake = fakeAgentContext()
  const mod = await loadPlugin(plugin, 'ptc-entry')
  mod.apply(fake.ctx, { everyTurns: 2 })
  const start = fake.tools.get('checkpoint_start')
  const declare = fake.tools.get('checkpoint_declare')
  const status = fake.tools.get('checkpoint_status')
  const started = await start.execute(startInput(), execFor('checkpoint_start', {}, 's1', 'ptc-start'))
  assert.equal(started.ok, true)

  const outerArgs = { code: 'await tools.write_file({ file_path: "/tmp/ptc.txt" })', description: 'PTC root entry' }
  const outerExec = execFor('run_code', outerArgs, 's1', 'ptc-root-1')
  const outer = await preTool(fake.hooks, outerExec)
  assert.equal(outer.called, true)
  const afterOuter = await status.execute({}, execFor('checkpoint_status', {}, 's1', 'ptc-status-1'))
  assert.equal(afterOuter.checkpoint.sideEffects[0].toolName, 'run_code')
  assert.equal(afterOuter.checkpoint.sideEffects[0].status, 'in_flight')

  const nestedRead = await preTool(fake.hooks, {
    ...execFor('read', { file_path: '/tmp/anything' }, 's1', 'ptc-root-1:ptc:0'),
    parent: { token: {}, host: undefined },
  })
  assert.equal(nestedRead.called, true)

  const innerArgs = { file_path: '/tmp/ptc-output.txt', content: 'verified' }
  const innerExec = {
    ...execFor('write_file', innerArgs, 's1', 'ptc-root-1:ptc:1'),
    parent: { token: {}, host: undefined },
  }
  assert.equal((await preTool(fake.hooks, innerExec)).called, false)
  const declared = await declare.execute(
    { toolName: 'write_file', arguments: innerArgs },
    execFor('checkpoint_declare', {}, 's1', 'ptc-declare'),
  )
  assert.equal(declared.ok, true)
  assert.equal((await preTool(fake.hooks, innerExec)).called, true)
  await postTool(fake.hooks, innerExec, okResult())
  await postTool(fake.hooks, outerExec, okResult())

  const completeState = await status.execute({}, execFor('checkpoint_status', {}, 's1', 'ptc-status-2'))
  assert.deepEqual(completeState.checkpoint.sideEffects.map(effect => effect.status), ['done', 'done'])
  assert.equal(completeState.checkpoint.runtime.frozen, false)
  const replay = await preTool(fake.hooks, execFor('run_code', outerArgs, 's1', 'ptc-root-2'))
  assert.equal(replay.called, false)
  assert.equal(replay.decision.kind, 'deny')
})


test('conversation picker lists readable titles, flags unavailable choices, and resumes into the selected conversation', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'conversation-picker')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const checkpoint = fake.commands.get('checkpoint')
  const start = fake.tools.get('checkpoint_start')
  const status = fake.tools.get('checkpoint_status')
  const started = await start.execute(startInput(), execFor('checkpoint_start', {}, 's1', 'picker-start'))
  const taskId = started.taskId
  await start.execute(startInput({ goal: '另一个任务' }), execFor('checkpoint_start', {}, 's2', 'picker-start-b'))
  fake.mutable.sessions = [
    { sessionId: 's1', title: '原对话', updatedAt: 500, cwd: '/tmp/one', running: false, blank: false, agentAvailable: true },
    { sessionId: 's-target', title: '目标对话', updatedAt: 900, cwd: '/tmp/two', agentPreset: 'custom-preset', running: false, blank: false, agentAvailable: true },
    { sessionId: 's2', title: '另一个任务', updatedAt: 800, cwd: '/tmp/three', running: false, blank: false, agentAvailable: true },
    { sessionId: 's-blank', title: '空对话', updatedAt: 700, cwd: '/tmp/four', running: false, blank: true, agentAvailable: true },
    { sessionId: 's-running', title: '正在忙', updatedAt: 600, cwd: '/tmp/five', running: true, blank: false, agentAvailable: true },
    { sessionId: 's-deleted', title: '已删除', updatedAt: 550, cwd: '/tmp/gone', running: false, blank: false, agentAvailable: false },
    { sessionId: 's-sub', title: '子代理', updatedAt: 500, cwd: '/tmp/six', origin: 'subagent', running: false, blank: false, agentAvailable: true },
    { sessionId: 's-untitled', title: null, updatedAt: 400, cwd: '/tmp/seven', running: false, blank: false, agentAvailable: true },
    { sessionId: 's-nameless', title: null, updatedAt: 300, cwd: '/tmp/eight', running: false, blank: false, agentAvailable: true },
  ]
  fake.mutable.projectionTitles = { 's-untitled': '补读标题' }
  const listed = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'conversations', taskId, anchorSessionId: 's1' }))
  assert.equal(listed.ok, true)
  assert.equal(listed.activeSessionId, 's1')
  assert.equal(listed.conversations[0].isBound, true)
  assert.equal(listed.conversations[0].title, '原对话')
  const byId = Object.fromEntries(listed.conversations.map(item => [item.sessionId, item]))
  assert.equal(byId['s-sub'], undefined)
  assert.equal(byId['s1'].isCurrent, true)
  assert.equal(byId['s-target'].available, true)
  assert.equal(byId['s-target'].title, '目标对话')
  assert.equal(byId['s2'].unavailableReason, 'in-use')
  assert.equal(byId['s-blank'].unavailableReason, 'blank')
  assert.equal(byId['s-running'].unavailableReason, 'running')
  assert.equal(byId['s-deleted'].available, false)
  assert.equal(byId['s-deleted'].unavailableReason, 'agent-unavailable')
  assert.equal(byId['s-untitled'].title, '补读标题')
  assert.equal(byId['s-nameless'].title, '未命名对话 · s-namele')
  assert.equal(fake.listCalls.length, 1)

  await command(fake.ctx, checkpoint, 's1', { op: 'pause', taskId })
  const resumed = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'selected', targetSessionId: 's-target' }))
  assert.equal(resumed.ok, true)
  assert.equal(resumed.sessionId, 's-target')
  assert.equal(resumed.destination, 'selected')
  assert.equal(resumed.summary.activeSessionId, 's-target')
  assert.equal(resumed.summary.cwd, '/tmp/two')
  assert.equal(fake.createCalls.length, 0)
  assert.equal(fake.promptCalls.length, 1)
  assert.equal(fake.promptCalls[0].request.sessionId, 's-target')
  const after = (await status.execute({}, execFor('checkpoint_status', {}, 's1', 'picker-status'))).checkpoint
  assert.equal(after.runtime.activeSessionId, 's-target')
  assert.equal(after.origin.sessionId, 's1')
  assert.deepEqual(after.runtime.sessionIds, ['s1', 's-target'])
})

test('selected conversation failures leave the task paused and never fall back', async t => {
  const { temp, plugin } = await copyPlugin()
  t.after(() => fs.rm(temp, { recursive: true, force: true }))
  isolateProfile(t, temp)
  const mod = await loadPlugin(plugin, 'conversation-failures')
  const fake = fakeAgentContext()
  mod.apply(fake.ctx, {})
  const checkpoint = fake.commands.get('checkpoint')
  const start = fake.tools.get('checkpoint_start')
  const status = fake.tools.get('checkpoint_status')
  const started = await start.execute(startInput(), execFor('checkpoint_start', {}, 's1', 'fail-start'))
  const taskId = started.taskId
  await start.execute(startInput({ goal: '占用任务' }), execFor('checkpoint_start', {}, 's2', 'fail-start-b'))
  await command(fake.ctx, checkpoint, 's1', { op: 'pause', taskId })
  fake.mutable.sessions = [
    { sessionId: 's1', title: '原对话', updatedAt: 1, cwd: '/tmp/one', running: false, blank: false, agentAvailable: true },
    { sessionId: 's2', title: '被占用', updatedAt: 2, cwd: '/tmp/two', running: false, blank: false, agentAvailable: true },
    { sessionId: 's-blank', title: '空', updatedAt: 3, cwd: '/tmp/three', running: false, blank: true, agentAvailable: true },
    { sessionId: 's-running', title: '忙', updatedAt: 4, cwd: '/tmp/four', running: true, blank: false, agentAvailable: true },
    { sessionId: 's-unavail', title: '已删除', updatedAt: 5, cwd: '/tmp/five', running: false, blank: false, agentAvailable: false },
    { sessionId: 's-sub', title: '子会话', updatedAt: 6, cwd: '/tmp/six', origin: 'subagent', running: false, blank: false, agentAvailable: true },
  ]
  let result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'selected', targetSessionId: 's2' }))
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'SESSION_IN_USE')
  assert.equal(fake.promptCalls.length, 0)
  assert.equal(fake.createCalls.length, 0)
  for (const [targetId, code, pattern] of [
    ['s-blank', 'RESUME_SESSION_UNAVAILABLE', /空对话/],
    ['s-running', 'RESUME_SESSION_UNAVAILABLE', /正在运行/],
    ['s-unavail', 'RESUME_SESSION_UNAVAILABLE', /Agent 不可用/],
    ['s-sub', 'RESUME_SESSION_UNAVAILABLE', /不存在或不可见/],
    ['s-gone', 'RESUME_SESSION_UNAVAILABLE', /不存在或不可见/],
  ]) {
    result = payloadFrom(await command(fake.ctx, checkpoint, 's1', { op: 'resume', taskId, destination: 'selected', targetSessionId: targetId }))
    assert.equal(result.ok, false)
    assert.equal(result.error.code, code)
    assert.match(result.error.message, pattern)
    assert.equal(fake.promptCalls.length, 0)
    assert.equal(fake.createCalls.length, 0)
  }
  const state = (await status.execute({}, execFor('checkpoint_status', {}, 's1', 'fail-status'))).checkpoint
  assert.equal(state.status, 'paused')
  assert.equal(state.runtime.activeSessionId, 's1')
  assert.equal(state.runtime.frozen, false)
  assert.equal(state.runtime.sessionIds.includes('s-target'), false)
})

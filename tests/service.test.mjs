import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { CheckpointService } from '../src/service.js'
import { CheckpointStore } from '../src/store.js'
import { buildResumePrompt } from '../src/markdown.js'
import { deadPid, errorResult, execFor, makeTemp, okResult, session, silentLogger, startInput } from './helpers.mjs'

const everyTurns = 2

async function makeService(root, runtimeId = `p${process.pid}-runtime-A`) {
  const service = new CheckpointService({ root, runtimeId, everyTurns, logger: silentLogger() })
  await service.ready
  return service
}

test('starts a checkpoint with JSON + Markdown and keeps the previous revision', async t => {
  const root = await makeTemp('dsh-checkpoint-store-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const state = await service.newTask(startInput(), session('s1'))
  assert.equal(state.revision, 1)
  assert.equal(state.status, 'active')
  const dir = path.join(root, state.taskId)
  const json = JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8'))
  const markdown = await fs.readFile(path.join(dir, 'checkpoint.md'), 'utf8')
  assert.equal(json.taskId, state.taskId)
  assert.match(markdown, /## 目标与完成标准/)
  assert.match(markdown, /## 最小下一步/)
  const updated = await service.updateTask('s1', {
    steps: state.steps.map((step, index) => ({ ...step, status: index < 2 ? 'done' : 'in_progress' })),
    nextStep: { stepId: 's3', action: '生成并校验报告' },
  })
  assert.equal(updated.revision, 2)
  const previous = JSON.parse(await fs.readFile(path.join(dir, 'previous.json'), 'utf8'))
  assert.equal(previous.revision, 1)
  assert.equal(previous.nextStep.stepId, 's2')
  assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8')).revision, 2)
})

test('rejects path traversal, symlinked task directories and symlinked checkpoint files', async t => {
  const root = await makeTemp('dsh-checkpoint-boundary-')
  const outside = await makeTemp('dsh-checkpoint-outside-')
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { recursive: true, force: true })
  })
  const store = new CheckpointStore(root)
  await assert.rejects(() => store.read('../../etc/passwd'), error => error.code === 'INVALID_TASK_ID')
  const victim = path.join(outside, 'victim.json')
  await fs.writeFile(victim, '{"secret":"must-not-read"}')
  const linkedId = 't-evil-12345678'
  await fs.symlink(outside, path.join(root, linkedId), 'dir')
  await assert.rejects(() => store.read(linkedId), error => error.code === 'UNSAFE_PATH')

  const service = await makeService(root)
  const state = await service.newTask(startInput(), session('s1'))
  const dir = path.join(root, state.taskId)
  await fs.rename(path.join(dir, 'checkpoint.md'), path.join(dir, 'saved.md'))
  await fs.symlink(victim, path.join(dir, 'checkpoint.md'))
  await assert.rejects(
    () => service.updateTask('s1', { nextStep: '不应写入' }),
    error => error.code === 'UNSAFE_PATH',
  )
  assert.equal(await fs.readFile(victim, 'utf8'), '{"secret":"must-not-read"}')
  assert.equal((await store.read(state.taskId)).nextStep.action, '发送一次通知并核对回执')
})

test('a corrupt newest checkpoint surfaces CORRUPT instead of rolling back to an older task', async t => {
  const root = await makeTemp('dsh-checkpoint-corrupt-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const first = await service.newTask(startInput({ goal: '旧任务' }), session('s1'))
  await new Promise(resolve => setTimeout(resolve, 15))
  const second = await service.newTask(startInput({ goal: '新任务' }), session('s2'))
  assert.equal((await service.getLatest()).taskId, second.taskId)
  await fs.writeFile(path.join(root, second.taskId, 'checkpoint.json'), '{ broken json', 'utf8')
  await assert.rejects(() => service.getLatest(), error => error.code === 'CORRUPT')
  assert.equal((await service.read(first.taskId)).goal.statement, '旧任务')
})

test('overview reports a corrupt newest checkpoint without presenting an older task as the summary', async t => {
  const root = await makeTemp('dsh-checkpoint-overview-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const first = await service.newTask(startInput({ goal: '仍可单独读取的旧任务' }), session('s1'))
  await service.pause(first.taskId)
  await new Promise(resolve => setTimeout(resolve, 15))
  const second = await service.newTask(startInput({ goal: '损坏的最新任务' }), session('s2'))
  await fs.writeFile(path.join(root, second.taskId, 'checkpoint.json'), '{ broken json', 'utf8')
  const overview = await service.overview()
  assert.equal(overview.summary, null)
  assert.equal(overview.tasks.some(task => task.taskId === second.taskId), false)
  assert.equal(overview.tasks.some(task => task.taskId === first.taskId), true)
  assert.equal(overview.errors.some(error => error.code === 'CORRUPT'), true)
})

test('only declared side effects can execute, and unknown checkpoint_* names are not read-only', async t => {
  const root = await makeTemp('dsh-checkpoint-declare-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const unknown = await service.beforeTool(execFor('external_effect', { value: 1 }, 's1', 'unknown-1'))
  assert.equal(unknown.allow, false)
  assert.match(unknown.reason, /checkpoint_declare/)
  assert.equal((await service.read(task.taskId)).sideEffects.length, 0)
  assert.equal(service.isReadOnlyTool('checkpoint_status'), true)
  assert.equal(service.isReadOnlyTool('checkpoint_typo'), false)
  assert.equal(service.isReadOnlyTool('external_effect'), false)

  const args = { value: 2 }
  await service.declare('s1', { toolName: 'external_effect', arguments: args })
  const declared = await service.read(task.taskId)
  assert.equal(declared.sideEffects[0].status, 'declared')
  assert.equal(declared.sideEffects[0].attempts, 0)
  const wrongArgs = await service.beforeTool(execFor('external_effect', { value: 3 }, 's1', 'wrong-args'))
  assert.equal(wrongArgs.allow, false)
  const allowed = await service.beforeTool(execFor('external_effect', args, 's1', 'right-args'))
  assert.equal(allowed.allow, true)
  assert.equal((await service.read(task.taskId)).sideEffects[0].status, 'in_flight')
})

test('a live same-process owner and a held resume lock are never reclaimed as stale', async t => {
  const root = await makeTemp('dsh-checkpoint-live-lock-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const ownerId = `p${process.pid}-runtime-owner`
  const owner = await makeService(root, ownerId)
  const task = await owner.newTask(startInput(), session('s1'))
  const other = await makeService(root, `p${process.pid}-runtime-other`)
  await assert.rejects(() => other.claimResume(task.taskId), error => error.code === 'BUSY')
  assert.equal((await owner.read(task.taskId)).status, 'active')

  await owner.pause(task.taskId)
  const claimed = await other.claimResume(task.taskId)
  assert.equal(claimed.taskId, task.taskId)
  const third = await makeService(root, `p${process.pid}-runtime-third`)
  await assert.rejects(() => third.claimResume(task.taskId), error => error.code === 'BUSY')
  await other.releaseResume(task.taskId)
  const resumed = await third.claimResume(task.taskId)
  assert.equal(resumed.taskId, task.taskId)
  await third.releaseResume(task.taskId)
})

test('records in-flight before execution and blocks an already successful identical effect', async t => {
  const root = await makeTemp('dsh-checkpoint-effects-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { to: 'ops@example.test', body: 'done' }
  assert.equal((await service.declare('s1', { toolName: 'send_notification', arguments: args })).effect.status, 'declared')
  const firstExec = execFor('send_notification', args, 's1', 'call-1')
  const decision = await service.beforeTool(firstExec)
  assert.equal(decision.allow, true)
  let onDisk = await service.read(task.taskId)
  assert.equal(onDisk.sideEffects.length, 1)
  assert.equal(onDisk.sideEffects[0].status, 'in_flight')
  assert.equal(onDisk.sideEffects[0].attempts, 1)
  assert.equal(JSON.stringify(onDisk).includes('ops@example.test'), false, 'raw arguments must not be persisted')
  await service.afterTool(firstExec, okResult())
  onDisk = await service.read(task.taskId)
  assert.equal(onDisk.sideEffects[0].status, 'done')
  const second = await service.beforeTool(execFor('send_notification', { body: 'done', to: 'ops@example.test' }, 's1', 'call-2'))
  assert.equal(second.allow, false)
  assert.match(second.reason, /相同调用已有明确成功结果/)
  onDisk = await service.read(task.taskId)
  assert.equal(onDisk.sideEffects.length, 1)
  assert.equal(onDisk.sideEffects[0].attempts, 1)
})

test('restart recovery turns interrupted calls into uncertain, freezes side effects, and never auto-retries', async t => {
  const root = await makeTemp('dsh-checkpoint-resume-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const crashedPid = deadPid()
  const firstRuntime = await makeService(root, `p${crashedPid}-runtime-A`)
  const task = await firstRuntime.newTask(startInput(), session('s1'))
  const notificationArgs = { to: 'once' }
  await firstRuntime.declare('s1', { toolName: 'send_notification', arguments: notificationArgs })
  await firstRuntime.beforeTool(execFor('send_notification', notificationArgs, 's1', 'call-1'))
  await firstRuntime.afterTool(execFor('send_notification', notificationArgs, 's1', 'call-1'), okResult())
  const interrupted = { file_path: '/tmp/checkpoint-test-workspace/report.txt', content: 'x' }
  const interruptedExec = execFor('write_file', interrupted, 's1', 'call-2')
  await firstRuntime.declare('s1', { toolName: 'write_file', arguments: interrupted })
  assert.equal((await firstRuntime.beforeTool(interruptedExec)).allow, true)
  assert.equal((await firstRuntime.read(task.taskId)).sideEffects[1].status, 'in_flight')

  // A new service + new runtime id models a process restart. No old conversation is loaded.
  const secondRuntimeId = `p${crashedPid}-runtime-B`
  const secondRuntime = await makeService(root, secondRuntimeId)
  const claimed = await secondRuntime.claimResume(task.taskId)
  assert.equal(claimed.converted, 1)
  assert.equal(claimed.uncertain, 1)
  assert.equal(claimed.state.runtime.frozen, true)
  assert.equal(claimed.state.sideEffects[0].status, 'done')
  assert.equal(claimed.state.sideEffects[1].status, 'uncertain')
  assert.equal(claimed.state.sideEffects[1].attempts, 1)
  const prompt = buildResumePrompt(claimed.state)
  assert.match(prompt, /待确认（不得重试）/)
  assert.match(prompt, /fx-2/)
  await assert.rejects(() => secondRuntime.claimResume(task.taskId), error => error.code === 'BUSY')

  const bound = await secondRuntime.bindResumed(task.taskId, {
    sessionId: 's2', cwd: '/tmp/checkpoint-test-workspace', agentPreset: 'standard',
  })
  await secondRuntime.releaseResume(task.taskId)
  assert.equal(bound.runtime.activeSessionId, 's2')
  assert.deepEqual(bound.runtime.sessionIds, ['s1', 's2'])
  assert.equal(bound.runtime.hostRuntimeId, secondRuntimeId)
  assert.equal(bound.runtime.frozen, true)

  // The frozen gate blocks even a brand-new side effect on the resumed session.
  const blocked = await secondRuntime.beforeTool(execFor('write_file', { file_path: '/tmp/other.txt', content: 'y' }, 's2', 'call-3'))
  assert.equal(blocked.allow, false)
  assert.match(blocked.reason, /安全闸门已冻结/)
  assert.equal((await secondRuntime.read(task.taskId)).sideEffects[1].attempts, 1)

  // The old session is superseded: it cannot execute side effects either.
  const superseded = await secondRuntime.beforeTool(execFor('write_file', { file_path: '/tmp/other2.txt' }, 's1', 'call-4'))
  assert.equal(superseded.allow, false)

  const confirmed = await secondRuntime.confirm(task.taskId, 'fx-2', 'done')
  assert.equal(confirmed.runtime.frozen, false)
  assert.equal(confirmed.sideEffects[1].status, 'done')
  const afterConfirm = await secondRuntime.beforeTool(execFor('write_file', interrupted, 's2', 'call-5'))
  assert.equal(afterConfirm.allow, false)
  assert.match(afterConfirm.reason, /相同调用已有明确成功结果/)
  await secondRuntime.declare('s2', { toolName: 'write_file', arguments: { file_path: '/tmp/new.txt' } })
  const newEffect = await secondRuntime.beforeTool(execFor('write_file', { file_path: '/tmp/new.txt' }, 's2', 'call-6'))
  assert.equal(newEffect.allow, true)
  await secondRuntime.afterTool(execFor('write_file', { file_path: '/tmp/new.txt' }, 's2', 'call-6'), okResult())
  await assert.rejects(() => secondRuntime.confirm(task.taskId, 'fx-2', 'retry'), error => error.code === 'INVALID_STATE')
})

test('not_done allows a later fresh attempt; retry allows exactly one attempt and refreezes on another uncertain result', async t => {
  const root = await makeTemp('dsh-checkpoint-confirm-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { channel: 'ops', text: 'notify' }
  await service.declare('s1', { toolName: 'notify', arguments: args })
  assert.equal((await service.beforeTool(execFor('notify', args, 's1', 'a1'))).allow, true)
  await service.afterTool(execFor('notify', args, 's1', 'a1'), errorResult('TIMEOUT'))
  let state = await service.read(task.taskId)
  assert.equal(state.runtime.frozen, true)
  assert.equal(state.sideEffects[0].status, 'uncertain')

  state = await service.confirm(task.taskId, 'fx-1', 'not_done')
  assert.equal(state.runtime.frozen, false)
  assert.equal(state.sideEffects[0].status, 'cancelled')
  const beforeRedeclare = await service.beforeTool(execFor('notify', args, 's1', 'a1b'))
  assert.equal(beforeRedeclare.allow, false)
  assert.match(beforeRedeclare.reason, /checkpoint_declare/)
  await service.declare('s1', { toolName: 'notify', arguments: args })
  assert.equal((await service.beforeTool(execFor('notify', args, 's1', 'a2'))).allow, true)
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].attempts, 2)
  assert.equal(state.sideEffects[0].status, 'in_flight')
  await service.afterTool(execFor('notify', args, 's1', 'a2'), okResult())
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'done')
  assert.equal(state.runtime.frozen, false)
  assert.equal((await service.beforeTool(execFor('notify', args, 's1', 'a3'))).allow, false)
})

test('retry confirmation records an approved_retry, allows one retry, and re-freezes on failure', async t => {
  const root = await makeTemp('dsh-checkpoint-retry-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { channel: 'ops', text: 'retry-me' }
  await service.declare('s1', { toolName: 'notify', arguments: args })
  await service.beforeTool(execFor('notify', args, 's1', 'a1'))
  await service.afterTool(execFor('notify', args, 's1', 'a1'), errorResult('TIMEOUT'))
  let state = await service.confirm(task.taskId, 'fx-1', 'retry')
  assert.equal(state.sideEffects[0].status, 'approved_retry')
  assert.equal(state.runtime.frozen, false)
  assert.equal(state.sideEffects[0].attempts, 1)
  const second = await service.beforeTool(execFor('notify', args, 's1', 'a2'))
  assert.equal(second.allow, true)
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'in_flight')
  assert.equal(state.sideEffects[0].attempts, 2)
  await service.afterTool(execFor('notify', args, 's1', 'a2'), errorResult('TIMEOUT_AGAIN'))
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'uncertain')
  assert.equal(state.runtime.frozen, true)
  const third = await service.beforeTool(execFor('notify', args, 's1', 'a3'))
  assert.equal(third.allow, false)
})

test('a user exception permits exactly one repeat of a completed call before protection returns', async t => {
  const root = await makeTemp('dsh-checkpoint-repeat-done-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { channel: 'ops', text: 'known-success' }
  const firstExec = execFor('deliver_message', args, 's1', 'repeat-1')
  await service.declare('s1', { toolName: 'deliver_message', arguments: args })
  assert.equal((await service.beforeTool(firstExec)).allow, true)
  await service.afterTool(firstExec, okResult())
  await assert.rejects(
    () => service.declare('s1', { toolName: 'deliver_message', arguments: args }),
    error => error.code === 'NEEDS_USER_APPROVAL',
  )

  let state = await service.approveRepeat(task.taskId, 'fx-1')
  assert.equal(state.sideEffects[0].status, 'approved_retry')
  assert.equal(state.sideEffects[0].repeatApproval.approvedBy, 'user')
  assert.equal(state.sideEffects[0].attempts, 1)
  assert.equal(state.runtime.frozen, false)

  const repeatExec = execFor('deliver_message', args, 's1', 'repeat-2')
  assert.equal((await service.beforeTool(repeatExec)).allow, true)
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'in_flight')
  assert.equal(state.sideEffects[0].attempts, 2)
  await service.afterTool(repeatExec, okResult())
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'done')
  assert.equal((await service.beforeTool(execFor('deliver_message', args, 's1', 'repeat-3'))).allow, false)
  await assert.rejects(
    () => service.declare('s1', { toolName: 'deliver_message', arguments: args }),
    error => error.code === 'NEEDS_USER_APPROVAL',
  )
})

test('saveNow advances the revision without running a tool', async t => {
  const root = await makeTemp('dsh-checkpoint-save-now-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  await new Promise(resolve => setTimeout(resolve, 10))
  const saved = await service.saveNow(task.taskId)
  assert.equal(saved.revision, task.revision + 1)
  assert.ok(saved.updatedAt > task.updatedAt)
  assert.equal(saved.sideEffects.length, 0)
})

test('saves every N completed turns, resets on tool evidence, and pauses immediately on abnormal turn end', async t => {
  const root = await makeTemp('dsh-checkpoint-turns-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const rev = task.revision
  let outcome = await service.onTurnEnd('s1', 'completed')
  assert.equal(outcome.saved, false)
  assert.equal((await service.read(task.taskId)).revision, rev)
  outcome = await service.onTurnEnd('s1', 'completed')
  assert.equal(outcome.saved, true)
  assert.equal((await service.read(task.taskId)).revision, rev + 1)

  // Tool-result evidence resets the no-op turn counter.
  await service.declare('s1', { toolName: 'write_file', arguments: { file_path: '/tmp/x' } })
  await service.beforeTool(execFor('write_file', { file_path: '/tmp/x' }, 's1', 'c1'))
  await service.afterTool(execFor('write_file', { file_path: '/tmp/x' }, 's1', 'c1'), okResult())
  assert.equal((await service.onTurnEnd('s1', 'completed')).saved, false)
  const beforeAbort = (await service.read(task.taskId)).revision
  outcome = await service.onTurnEnd('s1', 'aborted')
  assert.equal(outcome.saved, true)
  const paused = await service.read(task.taskId)
  assert.equal(paused.revision, beforeAbort + 1)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.runtime.pausedReason, 'turn-aborted')

  // A paused same-process task is resumable; an active same-process task is not.
  const claimed = await service.claimResume(task.taskId)
  assert.equal(claimed.state.status, 'paused')
  await service.releaseResume(task.taskId)
  await service.bindResumed(task.taskId, { sessionId: 's2', cwd: '/tmp/checkpoint-test-workspace' })
  await assert.rejects(() => service.claimResume(task.taskId), error => error.code === 'ORIGINAL_ACTIVE')
})

test('completion is refused while an effect is uncertain and keeps the frozen gate', async t => {
  const root = await makeTemp('dsh-checkpoint-complete-gate-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { file_path: '/tmp/checkpoint-gate-probe.txt', content: 'may be interrupted' }
  await service.declare('s1', { toolName: 'write_file', arguments: args })
  const first = execFor('write_file', args, 's1', 'gate-call-1')
  assert.equal((await service.beforeTool(first)).allow, true)
  await service.afterTool(first, errorResult('E_INTERRUPTED'))
  const frozen = await service.read(task.taskId)
  assert.equal(frozen.runtime.frozen, true)
  assert.equal(frozen.sideEffects[0].status, 'uncertain')
  await assert.rejects(
    () => service.updateTask('s1', {
      steps: frozen.steps.map(step => ({ ...step, status: 'done' })),
      status: 'complete',
    }),
    error => error.code === 'INVALID_STATE' && /尚未明确结果/.test(error.message),
  )
  const unchanged = await service.read(task.taskId)
  assert.equal(unchanged.status, 'active')
  assert.equal(unchanged.runtime.frozen, true)
  assert.equal(unchanged.sideEffects[0].status, 'uncertain')
  assert.equal(unchanged.revision, frozen.revision)

  const confirmed = await service.confirm(task.taskId, 'fx-1', 'not_done')
  assert.equal(confirmed.runtime.frozen, false)
  const completed = await service.updateTask('s1', {
    steps: confirmed.steps.map(step => ({ ...step, status: 'done' })),
    status: 'complete',
  })
  assert.equal(completed.status, 'complete')
})

test('PTC run_code and cua_run_code entries are auto-recorded while nested bindings still require declaration', async t => {
  const root = await makeTemp('dsh-checkpoint-ptc-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const outerArgs = { code: 'await tools.write_file({ file_path: "/tmp/ptc.txt" })', description: 'PTC root entry' }
  const outerExec = execFor('run_code', outerArgs, 's1', 'ptc-root-1')

  const allowedOuter = await service.beforeTool(outerExec)
  assert.equal(allowedOuter.allow, true)
  let state = await service.read(task.taskId)
  let outer = state.sideEffects.find(effect => effect.id === allowedOuter.effectId)
  assert.equal(outer.toolName, 'run_code')
  assert.equal(outer.status, 'in_flight')
  assert.equal(outer.attempts, 1)
  assert.equal(outer.description, 'run_code → PTC root entry')

  const nestedRunCode = {
    ...execFor('run_code', { code: 'await tools.read({ file_path: "/tmp/inside" })' }, 's1', 'ptc-nested-run'),
    parent: { token: {}, host: undefined },
  }
  const nestedDenied = await service.beforeTool(nestedRunCode)
  assert.equal(nestedDenied.allow, false)
  assert.match(nestedDenied.reason, /未登记副作用/)
  assert.equal((await service.read(task.taskId)).sideEffects.length, 1)

  const innerArgs = { file_path: '/tmp/ptc-output.txt', content: 'verified' }
  const innerExec = {
    ...execFor('write_file', innerArgs, 's1', 'ptc-root-1:ptc:1'),
    parent: { token: {}, host: undefined },
  }
  const undeclaredInner = await service.beforeTool(innerExec)
  assert.equal(undeclaredInner.allow, false)
  assert.match(undeclaredInner.reason, /未登记副作用/)

  await service.declare('s1', { toolName: 'write_file', arguments: innerArgs })
  const allowedInner = await service.beforeTool(innerExec)
  assert.equal(allowedInner.allow, true)
  await service.afterTool(innerExec, okResult())
  await service.afterTool(outerExec, okResult())

  state = await service.read(task.taskId)
  outer = state.sideEffects.find(effect => effect.id === allowedOuter.effectId)
  const inner = state.sideEffects.find(effect => effect.id === allowedInner.effectId)
  assert.equal(outer.status, 'done')
  assert.equal(inner.status, 'done')
  assert.equal(inner.toolName, 'write_file')
  assert.equal(state.runtime.frozen, false)

  const replay = await service.beforeTool(execFor('run_code', outerArgs, 's1', 'ptc-root-2'))
  assert.equal(replay.allow, false)
  assert.match(replay.reason, /已有明确成功结果/)

  const cuaArgs = { code: 'const caps = await cua.getCapabilities(); inspect(caps)', description: 'CUA root entry' }
  const cuaEntry = execFor('cua_run_code', cuaArgs, 's1', 'cua-root-1')
  const allowedCua = await service.beforeTool(cuaEntry)
  assert.equal(allowedCua.allow, true)
  state = await service.read(task.taskId)
  const cuaEffect = state.sideEffects.find(effect => effect.id === allowedCua.effectId)
  assert.equal(cuaEffect.toolName, 'cua_run_code')
  assert.equal(cuaEffect.status, 'in_flight')
  assert.equal(cuaEffect.description, 'cua_run_code → CUA root entry')
  const nestedCua = {
    ...execFor('cua', { method: 'getCapabilities', params: {} }, 's1', 'cua-root-1:ptc:cua'),
    parent: { token: {}, host: undefined },
  }
  const deniedNestedCua = await service.beforeTool(nestedCua)
  assert.equal(deniedNestedCua.allow, false)
  assert.match(deniedNestedCua.reason, /未登记副作用/)
  await service.afterTool(cuaEntry, okResult())
  const replayCua = await service.beforeTool({ ...cuaEntry, callId: 'cua-root-2' })
  assert.equal(replayCua.allow, false)
  assert.match(replayCua.reason, /已有明确成功结果/)
})

test('a failed PTC program becomes uncertain and frozen instead of auto-replaying', async t => {
  const root = await makeTemp('dsh-checkpoint-ptc-fail-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const task = await service.newTask(startInput(), session('s1'))
  const args = { code: 'throw new Error("connection dropped")', description: 'PTC failure probe' }
  const first = execFor('run_code', args, 's1', 'ptc-fail-1')
  assert.equal((await service.beforeTool(first)).allow, true)
  await service.afterTool(first, errorResult('E_DISCONNECTED'))

  let state = await service.read(task.taskId)
  assert.equal(state.sideEffects[0].status, 'uncertain')
  assert.equal(state.runtime.frozen, true)
  const replay = await service.beforeTool(execFor('run_code', args, 's1', 'ptc-fail-2'))
  assert.equal(replay.allow, false)
  assert.match(replay.reason, /安全闸门已冻结/)
  state = await service.read(task.taskId)
  assert.equal(state.sideEffects.length, 1)
})

test('uiSummary exposes the active conversation and a conversation cannot be claimed by two unfinished tasks', async t => {
  const root = await makeTemp('dsh-checkpoint-session-owner-')
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const service = await makeService(root)
  const first = await service.newTask(startInput({ goal: '任务 A' }), session('s1'))
  const second = await service.newTask(startInput({ goal: '任务 B' }), session('s2'))
  assert.equal(service.uiSummary(first).activeSessionId, 's1')
  assert.equal(service.uiSummary(second).activeSessionId, 's2')

  await assert.rejects(
    () => service.assertSessionAvailable(second.taskId, 's1'),
    error => error.code === 'SESSION_IN_USE' && /任务 A|未完成任务/.test(error.message),
  )
  await assert.rejects(
    () => service.assertSessionAvailable(first.taskId, 's2'),
    error => error.code === 'SESSION_IN_USE' && /任务 B|未完成任务/.test(error.message),
  )

  await service.updateTask('s1', {
    steps: first.steps.map(step => ({ ...step, status: 'done' })),
    status: 'complete',
  })
  // A completed task does not hold a conversation hostage for an unfinished one.
  await service.assertSessionAvailable(second.taskId, 's1')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CheckpointError,
  applyUpdate,
  canonicalJson,
  confirmEffect,
  declareEffect,
  effectDigest,
  normalizeStart,
  prepareForResume,
  summaryForUi,
} from '../src/model.js'
import { buildResumePrompt, renderCheckpointMarkdown } from '../src/markdown.js'
import { startInput } from './helpers.mjs'

const context = {
  taskId: 't-abc-12345678',
  sessionId: 's1',
  cwd: '/work/demo',
  agentPreset: 'standard',
  hostRuntimeId: 'runtime-1',
}

test('start normalizes all required checkpoint sections and marks the first open step in progress', () => {
  const input = startInput({
    steps: [{ title: '一步', status: 'todo' }, { title: '二步', status: 'todo' }],
    nextStep: '先做第一步',
  })
  const state = normalizeStart(input, context)
  assert.equal(state.schemaVersion, 1)
  assert.equal(state.steps[0].status, 'in_progress')
  assert.equal(state.steps[1].status, 'todo')
  assert.equal(state.nextStep.stepId, 's1')
  assert.equal(state.runtime.activeSessionId, 's1')
  assert.equal(state.runtime.frozen, false)
  assert.equal(state.goal.statement, input.goal)
  assert.deepEqual(state.goal.successCriteria, input.successCriteria)
  assert.equal(state.decisions[0].rejected[0], '复制全部旧历史')
  assert.equal(state.unknowns[0].resolved, false)
  assert.equal(state.assumptions[0].text, '工作目录保持不变')
  assert.deepEqual(state.sideEffects, [])
  assert.equal(Object.hasOwn(state, 'messages'), false)
})

test('start adds the default environment assumption when none are supplied', () => {
  const state = normalizeStart(startInput({ assumptions: undefined }), context)
  assert.equal(state.assumptions.length, 1)
  assert.match(state.assumptions[0].text, /工作目录/)
})

test('start rejects incomplete required input', () => {
  assert.throws(() => normalizeStart(startInput({ successCriteria: [] }), context), error => error.code === 'INVALID_INPUT')
  assert.throws(() => normalizeStart(startInput({ steps: [] }), context), error => error.code === 'INVALID_INPUT')
  assert.throws(() => normalizeStart(startInput({ nextStep: { stepId: 'missing', action: 'x' } }), context), error => error.code === 'INVALID_INPUT')
})

test('refuses common credential shapes in authored text and redacts them from effect descriptions', () => {
  const samples = [
    'sk-' + 'a'.repeat(24),
    '-----BEGIN PRIVATE KEY-----',
    'password = hunter2',
    'Authorization: Bearer abcdefghijklmnop',
  ]
  for (const sample of samples) {
    assert.throws(
      () => normalizeStart(startInput({ goal: `请使用 ${sample}` }), context),
      error => error.code === 'SENSITIVE_CONTENT' && !error.message.includes(sample),
    )
  }
  const state = normalizeStart(startInput(), context)
  assert.throws(
    () => applyUpdate(state, { addUnknowns: ['token: ABCDEFGH'] }),
    error => error.code === 'SENSITIVE_CONTENT',
  )
  const secretPath = `/tmp/${'sk-' + 'b'.repeat(24)}.txt`
  const declared = declareEffect(state, {
    toolName: 'write_file', args: { file_path: secretPath },
  })
  assert.equal(declared.effect.description.includes('sk-b'), false)
  assert.match(declared.effect.description, /疑似凭据，已省略/)
  assert.equal(JSON.stringify(declared.effect).includes(secretPath), false)
})

test('update advances steps, appends decisions/unknowns and only completes when all steps are done', () => {
  let state = normalizeStart(startInput(), context)
  const next = applyUpdate(state, {
    steps: [
      { id: 's1', title: '准备工作目录', status: 'done' },
      { id: 's2', title: '发送通知', status: 'done', evidence: '收到回执 id=abc' },
      { id: 's3', title: '生成报告', status: 'in_progress' },
    ],
    addDecisions: [{ decision: '改为导出 NDJSON', rationale: '避免整表重写', rejected: ['继续追加同一个 CSV'] }],
    addUnknowns: ['导出目录是否可写'],
    resolveUnknowns: ['u1'],
    nextStep: { stepId: 's3', action: '生成报告文件并校验大小' },
  })
  assert.equal(next.steps[1].evidence, '收到回执 id=abc')
  assert.equal(next.decisions.length, 2)
  assert.equal(next.unknowns.find(item => item.id === 'u1').resolved, true)
  assert.equal(next.unknowns.some(item => item.id === 'u2' && !item.resolved), true)
  assert.throws(() => applyUpdate(next, { status: 'complete' }), error => error.code === 'INVALID_INPUT')
  const done = applyUpdate(next, {
    steps: next.steps.map(step => ({ ...step, status: 'done' })),
    status: 'complete',
  })
  assert.equal(done.status, 'complete')
  assert.equal(done.nextStep.stepId, null)
  assert.equal(done.runtime.frozen, false)
})

test('an unresolved side effect blocks completion from clearing the safety gate', () => {
  let state = normalizeStart(startInput(), context)
  state = applyUpdate(state, {
    steps: state.steps.map(step => ({ ...step, status: 'done' })),
  })
  const declared = declareEffect(state, { toolName: 'write_file', args: { file_path: '/tmp/gate-probe.txt' } })
  for (const status of ['declared', 'in_flight', 'uncertain', 'approved_retry']) {
    const pending = structuredClone(declared.state)
    pending.sideEffects[0].status = status
    if (status !== 'declared') pending.sideEffects[0].attempts = 1
    pending.runtime.frozen = status === 'uncertain'
    assert.throws(
      () => applyUpdate(pending, { status: 'complete' }),
      error => error.code === 'INVALID_STATE' && /尚未明确结果/.test(error.message),
    )
  }
  const resolved = structuredClone(declared.state)
  resolved.sideEffects[0].status = 'cancelled'
  resolved.sideEffects[0].attempts = 1
  resolved.sideEffects[0].resultSummary = '用户确认未执行'
  resolved.runtime.frozen = false
  const completed = applyUpdate(resolved, { status: 'complete' })
  assert.equal(completed.status, 'complete')
})

test('canonical digests ignore object key order but include tool name and changed values', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }))
  const a = effectDigest('send', { to: 'ops', subject: 'x' })
  const b = effectDigest('send', { subject: 'x', to: 'ops' })
  const c = effectDigest('send', { subject: 'y', to: 'ops' })
  const d = effectDigest('other', { subject: 'x', to: 'ops' })
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.notEqual(a, d)
  assert.match(a, /^[a-f0-9]{64}$/)
})

test('resume converts in-flight to uncertain and freezes without retrying; confirmations clear only their own risk', () => {
  let state = normalizeStart(startInput(), context)
  state.sideEffects.push({
    id: 'fx-1', stepId: 's2', toolName: 'send', argsDigest: effectDigest('send', { to: 'ops' }),
    description: 'send → ops', status: 'in_flight', resultSummary: '已派发', attempts: 1,
    callId: 'c1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })
  const prepared = prepareForResume(state)
  assert.equal(prepared.converted, 1)
  assert.equal(prepared.uncertain, 1)
  assert.equal(prepared.state.sideEffects[0].status, 'uncertain')
  assert.equal(prepared.state.runtime.frozen, true)
  state = confirmEffect(prepared.state, 'fx-1', 'retry', '2026-01-01T00:00:00.000Z')
  assert.equal(state.sideEffects[0].status, 'approved_retry')
  assert.equal(state.runtime.frozen, false)
  assert.equal(state.sideEffects[0].confirmedBy, 'user')
  assert.throws(() => confirmEffect(state, 'fx-1', 'done'), error => error.code === 'INVALID_STATE')
})

test('markdown and resume prompt contain every required section and do not contain raw conversation text', () => {
  let state = normalizeStart(startInput(), context)
  state = applyUpdate(state, { addUnknowns: ['是否要通知财务'] })
  state.runtime.frozen = true
  state.sideEffects.push({
    id: 'fx-1', stepId: 's2', toolName: 'write_file', argsDigest: 'a'.repeat(64),
    description: 'write_file → report.md', status: 'uncertain', resultSummary: '失败，是否产生副作用待确认',
    attempts: 1, callId: 'c1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })
  const markdown = renderCheckpointMarkdown(state)
  for (const heading of ['目标与完成标准', '步骤', '已执行的副作用及其结果', '关键决策与已排除的路径', '已知未知项', '最小下一步', '环境假设']) {
    assert.match(markdown, new RegExp(`## ${heading}`))
  }
  assert.match(markdown, /待确认（不得重试）/)
  const prompt = buildResumePrompt(state)
  assert.match(prompt, /即使正在原对话中继续/)
  assert.match(prompt, /fx-1/)
  assert.match(prompt, /先向用户说明/)
  assert.doesNotMatch(prompt, /完整对话如下/)
  assert.doesNotMatch(prompt, /api[_-]?key/i)
})

test('UI summary includes the safety gate and only the effects that still matter', () => {
  const state = normalizeStart(startInput(), context)
  state.sideEffects.push(
    { id: 'fx-1', toolName: 'x', argsDigest: 'a'.repeat(64), description: 'x', status: 'done', resultSummary: 'ok', attempts: 1, updatedAt: new Date().toISOString() },
    { id: 'fx-2', toolName: 'y', argsDigest: 'b'.repeat(64), description: 'y', status: 'uncertain', resultSummary: '?', attempts: 1, updatedAt: new Date().toISOString() },
  )
  state.runtime.frozen = true
  const summary = summaryForUi(state)
  assert.equal(summary.pendingCount, 1)
  assert.deepEqual(summary.sideEffects.map(effect => effect.id), ['fx-2'])
  assert.equal(summary.decisionCount, 1)
  assert.equal(summary.unknownCount, 1)
  assert.equal(summary.assumptionCount, 1)
})

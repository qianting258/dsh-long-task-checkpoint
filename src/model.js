import { createHash } from 'node:crypto'

export const SCHEMA_VERSION = 1
export const STEP_STATUSES = ['todo', 'in_progress', 'done', 'blocked']
export const TASK_STATUSES = ['active', 'paused', 'complete']
export const EFFECT_STATUSES = ['declared', 'in_flight', 'done', 'uncertain', 'approved_retry', 'cancelled']
export const CONFIRM_DECISIONS = ['done', 'not_done', 'retry']
export const DEFAULT_ASSUMPTION = '恢复时沿用原会话的工作目录与 agent preset；若不可用，先向用户确认。'

export class CheckpointError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'CheckpointError'
    this.code = code
  }
}

export function nowIso() {
  return new Date().toISOString()
}

function fail(code, message) {
  throw new CheckpointError(code, message)
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

const CREDENTIAL_PATTERNS = [
  ['私钥', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i],
  ['带密码的 URL', /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@[^\s]+/i],
  ['JWT', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
  ['Bearer 令牌', /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i],
  ['Basic 令牌', /\bAuthorization\s*:\s*Basic\s+[A-Za-z0-9+/=]{8,}/i],
  ['API 密钥', /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/],
  ['GitHub 令牌', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/],
  ['AWS 访问密钥', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack 令牌', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API 密钥', /\bAIza[0-9A-Za-z_-]{20,}\b/],
  ['Stripe 密钥', /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/],
  ['密码或令牌赋值', /(?:\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|pwd|token)|密码|口令|令牌|密钥)\s*(?:[:=：]|是|为)\s*["']?[^\s,，。;；]{4,}/i],
]

/** Return a category, never the matching value. This is a guard, not a vault. */
export function findCredential(value) {
  if (typeof value !== 'string') return null
  for (const [kind, pattern] of CREDENTIAL_PATTERNS) {
    if (pattern.test(value)) return kind
  }
  return null
}

function assertNoCredential(value, label) {
  const kind = findCredential(value)
  if (kind) {
    fail('SENSITIVE_CONTENT', `${label} 疑似包含凭据（${kind}）。请删除密码、令牌或密钥后重试；检查点不保存凭据。`)
  }
}

function text(value, label, max = 4000) {
  if (typeof value !== 'string') fail('INVALID_INPUT', `${label} 必须是字符串`)
  const result = value.trim()
  if (!result) fail('INVALID_INPUT', `${label} 不能为空`)
  if (result.length > max) fail('INVALID_INPUT', `${label} 不能超过 ${max} 个字符`)
  assertNoCredential(result, label)
  return result
}

function optionalText(value, max = 1000) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') fail('INVALID_INPUT', '文本字段必须是字符串')
  const result = value.trim().slice(0, max)
  assertNoCredential(result, '文本字段')
  return result
}

function stringList(value, label, { maxItems = 100, maxLength = 1000, allowEmpty = true } = {}) {
  if (!Array.isArray(value)) fail('INVALID_INPUT', `${label} 必须是字符串数组`)
  if (!allowEmpty && value.length === 0) fail('INVALID_INPUT', `${label} 至少需要一项`)
  if (value.length > maxItems) fail('INVALID_INPUT', `${label} 最多 ${maxItems} 项`)
  return value.map((item, index) => text(item, `${label}[${index}]`, maxLength))
}

function uniqueId(prefix, used, requested, reserved = new Set()) {
  if (requested !== undefined && requested !== null && requested !== '') {
    if (typeof requested !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(requested)) {
      fail('INVALID_INPUT', `id 只能包含字母、数字、下划线和连字符：${String(requested)}`)
    }
    if (used.has(requested)) fail('INVALID_INPUT', `id 重复：${requested}`)
    used.add(requested)
    return requested
  }
  let n = 1
  while (used.has(`${prefix}${n}`) || reserved.has(`${prefix}${n}`)) n += 1
  const id = `${prefix}${n}`
  used.add(id)
  return id
}

export function normalizeSteps(value, { existingIds = [] } = {}) {
  if (!Array.isArray(value) || value.length === 0) fail('INVALID_INPUT', 'steps 至少需要一个步骤')
  if (value.length > 200) fail('INVALID_INPUT', 'steps 最多 200 项')
  // Existing ids may be supplied again (updates replace the whole list while
  // preserving ids). New generated ids must not collide with either the
  // existing ids or ids already used by this replacement list.
  const used = new Set()
  const reserved = new Set(existingIds)
  return value.map((raw, index) => {
    const item = typeof raw === 'string' ? { title: raw } : raw
    if (!isRecord(item)) fail('INVALID_INPUT', `steps[${index}] 必须是对象或字符串`)
    const status = item.status ?? 'todo'
    if (!STEP_STATUSES.includes(status)) fail('INVALID_INPUT', `steps[${index}].status 无效`)
    const id = uniqueId('s', used, item.id, reserved)
    return {
      id,
      title: text(item.title, `steps[${index}].title`, 300),
      status,
      evidence: optionalText(item.evidence, 1500),
    }
  })
}

function normalizeNextStep(value, steps) {
  const raw = typeof value === 'string' ? { action: value } : value
  if (!isRecord(raw)) fail('INVALID_INPUT', 'nextStep 必须是字符串或对象')
  let stepId = raw.stepId ?? null
  if (stepId === undefined) stepId = null
  if (stepId === null || stepId === '') {
    stepId = steps.find(step => step.status === 'in_progress')?.id
      ?? steps.find(step => step.status !== 'done')?.id
      ?? null
  }
  if (stepId !== null && !steps.some(step => step.id === stepId)) {
    fail('INVALID_INPUT', `nextStep.stepId 指向不存在的步骤：${stepId}`)
  }
  return {
    stepId,
    action: text(raw.action, 'nextStep.action', 1200),
    why: optionalText(raw.why, 1000),
  }
}

function normalizeDecisions(value, startIndex = 1) {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'decisions 必须是数组')
  if (value.length > 200) fail('INVALID_INPUT', 'decisions 最多 200 项')
  return value.map((raw, index) => {
    if (!isRecord(raw)) fail('INVALID_INPUT', `decisions[${index}] 必须是对象`)
    const rejected = raw.rejected === undefined ? [] : stringList(raw.rejected, `decisions[${index}].rejected`, { maxItems: 30, maxLength: 500 })
    return {
      id: `d${startIndex + index}`,
      decision: text(raw.decision, `decisions[${index}].decision`, 1000),
      rationale: text(raw.rationale, `decisions[${index}].rationale`, 1500),
      rejected,
    }
  })
}

function normalizeUnknowns(value, startIndex = 1) {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'unknowns 必须是字符串数组')
  if (value.length > 200) fail('INVALID_INPUT', 'unknowns 最多 200 项')
  return value.map((item, index) => ({
    id: `u${startIndex + index}`,
    text: text(item, `unknowns[${index}]`, 1000),
    resolved: false,
  }))
}

function normalizeAssumptions(value, startIndex = 1) {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('INVALID_INPUT', 'assumptions 必须是字符串数组')
  if (value.length > 200) fail('INVALID_INPUT', 'assumptions 最多 200 项')
  return value.map((item, index) => ({
    id: `a${startIndex + index}`,
    text: text(item, `assumptions[${index}]`, 1000),
    status: 'assumed',
  }))
}

export function normalizeStart(input, context) {
  if (!isRecord(input)) fail('INVALID_INPUT', '参数必须是对象')
  if (!isRecord(context) || typeof context.sessionId !== 'string') {
    fail('INVALID_INPUT', '缺少当前会话，无法建立检查点绑定')
  }
  const steps = normalizeSteps(input.steps)
  if (!steps.some(step => step.status === 'in_progress')) {
    const firstOpen = steps.find(step => step.status !== 'done')
    if (firstOpen) firstOpen.status = 'in_progress'
  }
  const createdAt = nowIso()
  const assumptions = normalizeAssumptions(input.assumptions)
  if (assumptions.length === 0) {
    assumptions.push({ id: 'a1', text: DEFAULT_ASSUMPTION, status: 'assumed' })
  }
  const state = {
    schemaVersion: SCHEMA_VERSION,
    taskId: context.taskId,
    revision: 0,
    createdAt,
    updatedAt: createdAt,
    status: 'active',
    goal: {
      statement: text(input.goal, 'goal', 4000),
      successCriteria: stringList(input.successCriteria, 'successCriteria', { allowEmpty: false, maxItems: 50 }),
    },
    steps,
    sideEffects: [],
    decisions: normalizeDecisions(input.decisions),
    unknowns: normalizeUnknowns(input.unknowns),
    nextStep: normalizeNextStep(input.nextStep, steps),
    assumptions,
    environment: {
      cwd: typeof context.cwd === 'string' && context.cwd ? context.cwd : null,
      agentPreset: typeof context.agentPreset === 'string' && context.agentPreset ? context.agentPreset : null,
      platform: context.platform ?? process.platform,
    },
    origin: { sessionId: context.sessionId },
    runtime: {
      hostRuntimeId: context.hostRuntimeId,
      activeSessionId: context.sessionId,
      sessionIds: [context.sessionId],
      frozen: false,
      pausedReason: null,
      lastResumeAt: null,
      lastResumeError: null,
    },
  }
  validateState(state, context.taskId)
  return state
}

function assertStringArray(value, label, { allowEmpty = true } = {}) {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) fail('CORRUPT', `${label} 损坏`)
  if (!allowEmpty && value.length === 0) fail('CORRUPT', `${label} 为空`)
}

export function validateState(state, expectedTaskId) {
  if (!isRecord(state)) fail('CORRUPT', '检查点不是对象')
  if (state.schemaVersion !== SCHEMA_VERSION) fail('CORRUPT', `不支持的 schemaVersion：${String(state.schemaVersion)}`)
  if (typeof state.taskId !== 'string') fail('CORRUPT', '缺少 taskId')
  if (expectedTaskId !== undefined && state.taskId !== expectedTaskId) fail('CORRUPT', 'taskId 与目录不一致')
  if (!Number.isSafeInteger(state.revision) || state.revision < 0) fail('CORRUPT', 'revision 无效')
  if (typeof state.createdAt !== 'string' || typeof state.updatedAt !== 'string') fail('CORRUPT', '时间字段无效')
  if (!TASK_STATUSES.includes(state.status)) fail('CORRUPT', '任务 status 无效')
  if (!isRecord(state.goal)) fail('CORRUPT', '缺少 goal')
  if (typeof state.goal.statement !== 'string' || !state.goal.statement) fail('CORRUPT', 'goal.statement 为空')
  assertStringArray(state.goal.successCriteria, 'goal.successCriteria', { allowEmpty: false })
  if (!Array.isArray(state.steps) || state.steps.length === 0) fail('CORRUPT', 'steps 为空')
  const stepIds = new Set()
  const stepTitles = new Set()
  for (const step of state.steps) {
    if (!isRecord(step) || typeof step.id !== 'string' || !step.id || stepIds.has(step.id)) fail('CORRUPT', '步骤 id 无效或重复')
    if (typeof step.title !== 'string' || !step.title || !STEP_STATUSES.includes(step.status)) fail('CORRUPT', '步骤内容无效')
    if (typeof step.evidence !== 'string') fail('CORRUPT', '步骤 evidence 无效')
    stepIds.add(step.id)
    stepTitles.add(step.title)
  }
  if (!Array.isArray(state.sideEffects)) fail('CORRUPT', 'sideEffects 无效')
  const effectIds = new Set()
  for (const effect of state.sideEffects) {
    if (!isRecord(effect) || typeof effect.id !== 'string' || effectIds.has(effect.id)) fail('CORRUPT', '副作用 id 无效或重复')
    if (typeof effect.toolName !== 'string' || !effect.toolName) fail('CORRUPT', '副作用 toolName 无效')
    if (typeof effect.description !== 'string') fail('CORRUPT', '副作用 description 无效')
    if (typeof effect.argsDigest !== 'string' || !/^[a-f0-9]{64}$/.test(effect.argsDigest)) fail('CORRUPT', '副作用摘要无效')
    if (typeof effect.argsDigest === 'string' && effect.argsDigest.startsWith('declared:')) {
      // Declared effects are user assertions, not auto-deduplicatable calls.
    }
    if (!EFFECT_STATUSES.includes(effect.status)) fail('CORRUPT', '副作用 status 无效')
    if (typeof effect.resultSummary !== 'string') fail('CORRUPT', '副作用 resultSummary 无效')
    if (!Number.isSafeInteger(effect.attempts) || effect.attempts < 0) fail('CORRUPT', '副作用 attempts 无效')
    if (effect.status !== 'declared' && effect.attempts < 1) fail('CORRUPT', '副作用 attempts 无效')
    if (typeof effect.updatedAt !== 'string') fail('CORRUPT', '副作用 updatedAt 无效')
    effectIds.add(effect.id)
  }
  if (!Array.isArray(state.decisions)) fail('CORRUPT', 'decisions 无效')
  for (const item of state.decisions) {
    if (!isRecord(item) || typeof item.decision !== 'string' || typeof item.rationale !== 'string') fail('CORRUPT', '决策记录损坏')
    assertStringArray(item.rejected, 'decision.rejected')
  }
  if (!Array.isArray(state.unknowns)) fail('CORRUPT', 'unknowns 无效')
  for (const item of state.unknowns) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.text !== 'string' || typeof item.resolved !== 'boolean') fail('CORRUPT', '未知项损坏')
  }
  if (!isRecord(state.nextStep) || typeof state.nextStep.action !== 'string' || !state.nextStep.action) fail('CORRUPT', 'nextStep 无效')
  if (state.nextStep.stepId !== null && state.nextStep.stepId !== undefined && !stepIds.has(state.nextStep.stepId)) fail('CORRUPT', 'nextStep.stepId 不存在')
  if (typeof state.nextStep.why !== 'string') fail('CORRUPT', 'nextStep.why 无效')
  if (!Array.isArray(state.assumptions)) fail('CORRUPT', 'assumptions 无效')
  for (const item of state.assumptions) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.text !== 'string' || !['assumed', 'verified', 'invalidated'].includes(item.status)) fail('CORRUPT', '环境假设损坏')
  }
  if (!isRecord(state.environment)) fail('CORRUPT', 'environment 无效')
  if (state.environment.cwd !== null && typeof state.environment.cwd !== 'string') fail('CORRUPT', 'environment.cwd 无效')
  if (state.environment.agentPreset !== null && typeof state.environment.agentPreset !== 'string') fail('CORRUPT', 'environment.agentPreset 无效')
  if (!isRecord(state.origin) || typeof state.origin.sessionId !== 'string') fail('CORRUPT', 'origin.sessionId 无效')
  if (!isRecord(state.runtime)) fail('CORRUPT', 'runtime 无效')
  if (typeof state.runtime.hostRuntimeId !== 'string' || typeof state.runtime.activeSessionId !== 'string') fail('CORRUPT', 'runtime 会话绑定无效')
  if (!Array.isArray(state.runtime.sessionIds) || !state.runtime.sessionIds.every(id => typeof id === 'string') || !state.runtime.sessionIds.includes(state.runtime.activeSessionId)) fail('CORRUPT', 'runtime.sessionIds 无效')
  if (typeof state.runtime.frozen !== 'boolean') fail('CORRUPT', 'runtime.frozen 无效')
  return state
}

function nextNumericId(prefix, existing) {
  let n = existing.length + 1
  const used = new Set(existing.map(item => typeof item === 'string' ? item : item.id))
  while (used.has(`${prefix}${n}`)) n += 1
  return { id: `${prefix}${n}`, index: n }
}

/** Apply a structured, append-oriented update. Returns a new state; never writes disk. */
export function applyUpdate(original, patch) {
  if (!isRecord(patch)) fail('INVALID_INPUT', '更新参数必须是对象')
  const next = structuredClone(original)
  const now = nowIso()
  if (patch.goal !== undefined) next.goal.statement = text(patch.goal, 'goal', 4000)
  if (patch.successCriteria !== undefined) {
    next.goal.successCriteria = stringList(patch.successCriteria, 'successCriteria', { allowEmpty: false, maxItems: 50 })
  }
  if (patch.steps !== undefined) {
    next.steps = normalizeSteps(patch.steps, { existingIds: next.steps.map(step => step.id) })
  }
  if (patch.addDecisions !== undefined) {
    if (!Array.isArray(patch.addDecisions) || patch.addDecisions.length > 100) fail('INVALID_INPUT', 'addDecisions 必须是最多 100 项的数组')
    const start = next.decisions.length + 1
    const normalized = normalizeDecisions(patch.addDecisions, start)
    for (const item of normalized) {
      // Decision ids are positional. Keep them unique even if decisions were edited earlier.
      let n = next.decisions.length + 1
      const used = new Set(next.decisions.map(entry => entry.id))
      while (used.has(`d${n}`)) n += 1
      item.id = `d${n}`
      next.decisions.push(item)
    }
  }
  if (patch.addUnknowns !== undefined) {
    if (!Array.isArray(patch.addUnknowns) || patch.addUnknowns.length > 100) fail('INVALID_INPUT', 'addUnknowns 必须是最多 100 项的数组')
    for (const item of patch.addUnknowns) {
      const current = next.unknowns.map(entry => entry.id)
      const { id } = nextNumericId('u', current)
      next.unknowns.push({ id, text: text(item, 'addUnknowns[]', 1000), resolved: false })
    }
  }
  if (patch.resolveUnknowns !== undefined) {
    const ids = stringList(patch.resolveUnknowns, 'resolveUnknowns', { maxItems: 100, maxLength: 80 })
    for (const id of ids) {
      const item = next.unknowns.find(entry => entry.id === id)
      if (!item) fail('INVALID_INPUT', `未知项不存在：${id}`)
      item.resolved = true
    }
  }
  if (patch.addAssumptions !== undefined) {
    if (!Array.isArray(patch.addAssumptions) || patch.addAssumptions.length > 100) fail('INVALID_INPUT', 'addAssumptions 必须是最多 100 项的数组')
    for (const item of patch.addAssumptions) {
      const current = next.assumptions.map(entry => entry.id)
      const { id } = nextNumericId('a', current)
      next.assumptions.push({ id, text: text(item, 'addAssumptions[]', 1000), status: 'assumed' })
    }
  }
  if (patch.setAssumptionStatus !== undefined) {
    if (!isRecord(patch.setAssumptionStatus)) fail('INVALID_INPUT', 'setAssumptionStatus 必须是对象')
    for (const [id, status] of Object.entries(patch.setAssumptionStatus)) {
      if (!['assumed', 'verified', 'invalidated'].includes(status)) fail('INVALID_INPUT', `环境假设状态无效：${String(status)}`)
      const item = next.assumptions.find(entry => entry.id === id)
      if (!item) fail('INVALID_INPUT', `环境假设不存在：${id}`)
      item.status = status
    }
  }
  if (patch.nextStep !== undefined) next.nextStep = normalizeNextStep(patch.nextStep, next.steps)
  if (patch.status !== undefined) {
    if (!TASK_STATUSES.includes(patch.status)) fail('INVALID_INPUT', '任务 status 无效')
    next.status = patch.status
  }
  if (next.status === 'complete') {
    if (next.steps.some(step => step.status !== 'done')) {
      fail('INVALID_INPUT', '仍有未完成步骤，不能把任务标记为 complete')
    }
    if (next.sideEffects.some(effect => ['declared', 'in_flight', 'uncertain', 'approved_retry'].includes(effect.status))) {
      fail('INVALID_STATE', '仍有尚未明确结果的副作用，不能把任务标记为 complete；请先让用户确认。')
    }
    next.nextStep = { stepId: null, action: '任务已完成，无需继续。', why: '' }
    next.runtime.frozen = false
    next.runtime.pausedReason = null
  }
  if (next.status === 'paused') next.runtime.pausedReason = 'user-paused'
  next.updatedAt = now
  validateState(next, original.taskId)
  return next
}

export function canonicalJson(value) {
  if (value === null) return 'null'
  const type = typeof value
  if (type === 'string' || type === 'boolean') return JSON.stringify(value)
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (type === 'undefined') return 'null'
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (type === 'object') {
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  return 'null'
}

export function effectDigest(toolName, args) {
  return createHash('sha256').update(`${toolName}\n${canonicalJson(args)}`, 'utf8').digest('hex')
}

function effectNumber(state) {
  const used = new Set(state.sideEffects.map(effect => effect.id))
  let number = state.sideEffects.length + 1
  while (used.has(`fx-${number}`)) number += 1
  return number
}

/**
 * Register the exact tool call the model intends to make. Registration alone
 * is not permission to repeat a completed call; it only makes the following
 * execution observable and idempotency-checkable before dispatch.
 */
export function declareEffect(original, { toolName, args, stepId }, at = nowIso()) {
  if (typeof toolName !== 'string' || !toolName.trim() || toolName.length > 200) {
    fail('INVALID_INPUT', 'toolName 必须是非空字符串')
  }
  if (!isRecord(args)) fail('INVALID_INPUT', 'arguments 必须是对象')
  const next = structuredClone(original)
  const digest = effectDigest(toolName, args)
  const existing = next.sideEffects.find(effect => effect.argsDigest === digest)
  if (existing) {
    if (existing.status === 'in_flight') fail('INVALID_STATE', `相同调用正在执行中或上次执行未结束（${existing.id}）；不能再次登记。`)
    if (existing.status === 'uncertain') fail('INVALID_STATE', `相同调用结果待确认（${existing.id}）；请等待用户确认，不能重新登记。`)
    if (existing.status === 'done') fail('NEEDS_USER_APPROVAL', `相同调用已有明确成功结果（${existing.id}）。如确需再做一次，请让用户通过侧栏“允许再做一次”或 /checkpoint allow-repeat ${existing.id} 批准这一次例外。`)
    if (existing.status === 'declared' || existing.status === 'approved_retry') {
      return { state: next, changed: false, effect: existing }
    }
    // The user confirmed the previous attempt did not take effect. Registering
    // it again is explicit and starts a fresh attempt only once execution begins.
    existing.status = 'declared'
    existing.resultSummary = '用户已确认上次未执行；已重新登记，等待执行'
    existing.callId = null
    existing.confirmedBy = null
    existing.confirmedAt = null
    existing.updatedAt = at
    next.updatedAt = at
    validateState(next, next.taskId)
    return { state: next, changed: true, effect: existing }
  }
  const chosenStep = stepId === undefined ? next.nextStep.stepId ?? null : stepId
  if (chosenStep !== null && !next.steps.some(step => step.id === chosenStep)) {
    fail('INVALID_INPUT', `stepId 不存在：${String(chosenStep)}`)
  }
  const effect = {
    id: `fx-${effectNumber(next)}`,
    stepId: chosenStep,
    toolName: toolName.trim(),
    argsDigest: digest,
    description: describeEffect(toolName.trim(), args),
    status: 'declared',
    resultSummary: '已登记，等待执行；尚未产生副作用',
    attempts: 0,
    callId: null,
    createdAt: at,
    updatedAt: at,
  }
  next.sideEffects.push(effect)
  next.updatedAt = at
  validateState(next, next.taskId)
  return { state: next, changed: true, effect }
}

function safeTarget(args) {
  if (!isRecord(args)) return ''
  const safe = (value, max) => {
    const trimmed = value.trim().slice(0, max)
    return findCredential(trimmed) ? '[疑似凭据，已省略]' : trimmed
  }
  for (const key of ['file_path', 'filePath', 'path', 'target']) {
    if (typeof args[key] === 'string' && args[key].trim()) return safe(args[key], 300)
  }
  if (typeof args.url === 'string') {
    try {
      const url = new URL(args.url)
      return safe(`${url.origin}${url.pathname}`, 300)
    } catch {
      return 'URL（未记录查询参数）'
    }
  }
  for (const key of ['name', 'title', 'description']) {
    if (typeof args[key] === 'string' && args[key].trim()) return safe(args[key], 160)
  }
  return ''
}

export function describeEffect(toolName, args) {
  const target = safeTarget(args)
  return target ? `${toolName} → ${target}` : `${toolName}（参数见摘要，不保存原文）`
}

export function outcomeSummary(result) {
  if (!isRecord(result)) return { status: 'uncertain', summary: '工具返回了无法识别的结果，待确认' }
  if (result.isError) {
    const rawCode = result.error && typeof result.error === 'object'
      ? (typeof result.error.code === 'string' ? result.error.code : '')
      : ''
    const code = findCredential(rawCode) ? 'REDACTED' : rawCode
    return {
      status: 'uncertain',
      summary: code ? `失败（${code.slice(0, 80)}），是否产生副作用待确认` : '失败，是否产生副作用待确认',
    }
  }
  const value = result.value
  if (isRecord(value) && typeof value.exitCode === 'number' && value.exitCode !== 0) {
    return { status: 'uncertain', summary: `命令以退出码 ${value.exitCode} 结束，副作用结果待确认` }
  }
  return { status: 'done', summary: '成功（DSH 工具结果明确报告成功）' }
}

/** Convert every interrupted in-flight effect to uncertain. Never retries anything. */
export function prepareForResume(original) {
  const next = structuredClone(original)
  let converted = 0
  for (const effect of next.sideEffects) {
    if (effect.status === 'in_flight') {
      effect.status = 'uncertain'
      effect.resultSummary = '执行中断：结果未确认，禁止自动重试'
      effect.updatedAt = nowIso()
      converted += 1
    }
  }
  const uncertain = next.sideEffects.filter(effect => effect.status === 'uncertain').length
  next.runtime.frozen = uncertain > 0
  next.runtime.lastResumeAt = nowIso()
  next.runtime.lastResumeError = null
  next.updatedAt = nowIso()
  validateState(next, original.taskId)
  return { state: next, converted, uncertain }
}

export function confirmEffect(original, effectId, decision, at = nowIso()) {
  if (!CONFIRM_DECISIONS.includes(decision)) fail('INVALID_INPUT', 'confirm 只支持 done、not_done、retry')
  const next = structuredClone(original)
  const effect = next.sideEffects.find(item => item.id === effectId)
  if (!effect) fail('NOT_FOUND', `副作用不存在：${effectId}`)
  if (effect.status !== 'uncertain') {
    fail('INVALID_STATE', `只有“待确认”的副作用可以确认；${effectId} 当前是 ${effect.status}`)
  }
  effect.confirmedBy = 'user'
  effect.confirmedAt = at
  effect.updatedAt = at
  if (decision === 'done') {
    effect.status = 'done'
    effect.resultSummary = '用户确认：操作已完成，恢复时不得重复执行'
  } else if (decision === 'not_done') {
    effect.status = 'cancelled'
    effect.resultSummary = '用户确认：操作未执行；如需执行请作为下一步显式安排'
  } else {
    effect.status = 'approved_retry'
    effect.resultSummary = '用户已批准在解除全部阻塞后重试一次；尚未重试'
  }
  next.runtime.frozen = next.sideEffects.some(item => item.status === 'uncertain')
  next.updatedAt = at
  validateState(next, original.taskId)
  return next
}

/** Only a human-facing UI/command should call this for an effect with a known result. */
export function approveRepeat(original, effectId, at = nowIso()) {
  const next = structuredClone(original)
  if (next.status === 'complete') fail('INVALID_STATE', '任务已完成，不能批准重做已完成的操作。')
  const effect = next.sideEffects.find(item => item.id === effectId)
  if (!effect) fail('NOT_FOUND', `副作用不存在：${effectId}`)
  if (effect.status !== 'done') {
    fail('INVALID_STATE', `只有已有明确成功结果的副作用才需要“允许再做一次”；${effectId} 当前是 ${effect.status}`)
  }
  effect.repeatApproval = {
    approvedBy: 'user',
    approvedAt: at,
    previousAttempts: effect.attempts,
    previousResultSummary: effect.resultSummary,
  }
  effect.status = 'approved_retry'
  effect.resultSummary = '用户已批准对已完成的动作再执行一次；尚未重试'
  effect.confirmedBy = 'user'
  effect.confirmedAt = at
  effect.updatedAt = at
  next.runtime.frozen = next.sideEffects.some(item => item.status === 'uncertain')
  next.updatedAt = at
  validateState(next, original.taskId)
  return next
}

export function pendingEffects(state) {
  return state.sideEffects.filter(effect => effect.status === 'uncertain')
}

export function summaryForUi(state) {
  return {
    taskId: state.taskId,
    revision: state.revision,
    updatedAt: state.updatedAt,
    createdAt: state.createdAt,
    status: state.status,
    goal: state.goal,
    steps: state.steps,
    nextStep: state.nextStep,
    sideEffects: state.sideEffects.filter(effect => effect.status === 'uncertain' || effect.status === 'approved_retry' || effect.status === 'in_flight'),
    frozen: state.runtime.frozen,
    pendingCount: state.sideEffects.filter(effect => effect.status === 'uncertain').length,
    decisionCount: state.decisions.length,
    unknownCount: state.unknowns.filter(item => !item.resolved).length,
    assumptionCount: state.assumptions.length,
  }
}

export function statusCounts(state) {
  const counts = { done: 0, in_progress: 0, todo: 0, blocked: 0 }
  for (const step of state.steps) counts[step.status] += 1
  return counts
}

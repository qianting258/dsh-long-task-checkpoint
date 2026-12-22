import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { CheckpointError, pendingEffects, summaryForUi } from './src/model.js'
import { buildContinuePrompt, buildResumePrompt, renderCheckpointMarkdown } from './src/markdown.js'
import { CHECKPOINT_WORKFLOW_PROMPT } from './src/prompt.js'
import { CheckpointService } from './src/service.js'

export const name = 'long-task-checkpoint'
export const inject = ['tools', 'commands', 'sessionController', 'systemPrompt']

export const UI_MARKER = '@@LONG_TASK_CHECKPOINT@@'

const OK_OUTPUT_SCHEMA = { type: 'object', additionalProperties: true }

const STEP_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 200,
  description: '完整步骤列表，按顺序。完成一步后提交整份列表，保留原 id。',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', description: '已有步骤 id；新步骤可省略。' },
      title: { type: 'string' },
      status: { type: 'string', enum: ['todo', 'in_progress', 'done', 'blocked'] },
      evidence: { type: 'string', description: '完成证据或当前阻塞说明。' },
    },
    required: ['title', 'status'],
  },
}

const NEXT_STEP_SCHEMA = {
  description: '最小下一步；字符串或对象。对象可引用现有 stepId。',
  oneOf: [
    { type: 'string' },
    {
      type: 'object',
      additionalProperties: false,
      properties: {
        stepId: { type: ['string', 'null'] },
        action: { type: 'string' },
        why: { type: 'string' },
      },
      required: ['action'],
    },
  ],
}

const START_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['goal', 'successCriteria', 'steps', 'nextStep'],
  properties: {
    goal: { type: 'string', description: '这项长任务要达成的目标。' },
    successCriteria: {
      type: 'array', minItems: 1, maxItems: 50, items: { type: 'string' },
      description: '可验证的完成标准。',
    },
    steps: STEP_SCHEMA,
    nextStep: NEXT_STEP_SCHEMA,
    decisions: {
      type: 'array', maxItems: 200,
      description: '关键决策、原因和已排除路径。',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          decision: { type: 'string' }, rationale: { type: 'string' },
          rejected: { type: 'array', items: { type: 'string' } },
        },
        required: ['decision', 'rationale'],
      },
    },
    unknowns: { type: 'array', items: { type: 'string' }, description: '尚未解决的问题。' },
    assumptions: { type: 'array', items: { type: 'string' }, description: '环境假设；省略时记录默认的 cwd/preset 假设。' },
  },
}

const UPDATE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    taskId: { type: 'string', description: '通常省略；默认使用当前会话绑定的任务。' },
    goal: { type: 'string', description: '目标有实质变化时才更新。' },
    successCriteria: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'string' } },
    steps: STEP_SCHEMA,
    addDecisions: {
      type: 'array', items: {
        type: 'object', additionalProperties: false,
        properties: {
          decision: { type: 'string' }, rationale: { type: 'string' },
          rejected: { type: 'array', items: { type: 'string' } },
        },
        required: ['decision', 'rationale'],
      },
    },
    addUnknowns: { type: 'array', items: { type: 'string' } },
    resolveUnknowns: { type: 'array', items: { type: 'string' }, description: '要标记为已解决的未知项 id。' },
    addAssumptions: { type: 'array', items: { type: 'string' } },
    setAssumptionStatus: {
      type: 'object', additionalProperties: { type: 'string', enum: ['assumed', 'verified', 'invalidated'] },
      description: '按假设 id 更新验证状态。',
    },
    nextStep: NEXT_STEP_SCHEMA,
    status: { type: 'string', enum: ['paused', 'complete'], description: '暂停或完成。只有全部步骤 done 才能 complete。' },
  },
}

const STATUS_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    taskId: { type: 'string', description: '通常省略；默认使用当前会话绑定的任务。' },
  },
}

const DECLARE_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['toolName', 'arguments'],
  properties: {
    toolName: { type: 'string', description: '你即将调用的工具精确名称，例如 send_message 或 write。' },
    arguments: {
      type: 'object',
      additionalProperties: true,
      description: '即将发出的完整参数对象，必须与下一次实际调用完全相同（键和值都一样）。',
    },
    stepId: { type: ['string', 'null'], description: '可选：这个动作服务于哪个步骤；省略时关联最小下一步。' },
  },
}

function toolText(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

function registerTool(ctx, definition) {
  ctx.tools.register({
    ...definition,
    output: { schema: OK_OUTPUT_SCHEMA, render: (_args, value) => toolText(value) },
  })
}

function sessionInfo(invocation) {
  const agent = invocation?.agent
  const session = agent?.session
  if (!session || typeof session.id !== 'string') {
    throw new CheckpointError('NO_SESSION', '当前命令没有可用的会话。')
  }
  return {
    sessionId: session.id,
    cwd: typeof session.header?.cwd === 'string' ? session.header.cwd : null,
    agentPreset: typeof session.header?.agentPreset === 'string' ? session.header.agentPreset : null,
  }
}

function execSessionInfo(exec) {
  const session = exec?.agent?.session
  if (!session || typeof session.id !== 'string') {
    throw new CheckpointError('NO_SESSION', '当前工具调用没有可用的会话。')
  }
  return {
    sessionId: session.id,
    cwd: typeof session.header?.cwd === 'string' ? session.header.cwd : null,
    agentPreset: typeof session.header?.agentPreset === 'string' ? session.header.agentPreset : null,
  }
}

function errorPayload(error) {
  return {
    ok: false,
    error: {
      code: error instanceof CheckpointError ? error.code : 'INTERNAL',
      message: error instanceof Error ? error.message : String(error),
    },
  }
}

function safeMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function parseJsonInput(raw) {
  if (!raw || !raw.trim().startsWith('{')) return null
  try {
    return JSON.parse(raw)
  } catch (error) {
    throw new CheckpointError('INVALID_INPUT', `JSON 参数无法解析：${safeMessage(error)}`)
  }
}

function responseForUi(payload) {
  // UI parses only the last marker occurrence. A human-readable prefix keeps
  // the persisted command flow node meaningful even without the sidebar.
  return { kind: 'success', text: `检查点操作：${payload.ok ? '完成' : '失败'}\n${UI_MARKER}${JSON.stringify(payload)}` }
}

/**
 * Host half: durable state, automatic side-effect guard and command/tool entry points.
 * It performs no filesystem access outside <plugin>/checkpoint/ and never starts a
 * UI, screenshots the screen or opens a process.
 */
export function apply(ctx, config = {}) {
  // profileContext is the launcher's own absolute profile location. Host
  // plugins do not inherit the model shell's DSH_PROFILE_DIR, so prefer this
  // service and keep the environment variable only as a test/CLI fallback.
  const profileContext = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined
  const profileDir = profileContext?.dir ?? process.env.DSH_PROFILE_DIR
  if (typeof profileDir !== 'string' || !profileDir || !path.isAbsolute(profileDir)) {
    throw new Error('长任务断点插件需要启动器提供的绝对 profile 目录；拒绝在工作区任意位置落盘。')
  }
  const checkpointRoot = path.join(profileDir, 'plugin-data', 'long-task-checkpoint')
  // The pid is part of the durable runtime id so another process can prove
  // that an earlier active owner is dead after a crash/restart. A fresh
  // random id on this host runtime distinguishes a plugin reload in the same
  // process from an actually running old owner.
  // `runtimeId` is a host composition override used by tests to model a
  // previous process. Normal sessions always derive it from the live pid.
  const hostRuntimeId = typeof config.runtimeId === 'string' && config.runtimeId
    ? config.runtimeId
    : `p${process.pid}-${randomUUID()}`
  const everyTurns = Number.isSafeInteger(config.everyTurns) && config.everyTurns >= 1 && config.everyTurns <= 20
    ? config.everyTurns
    : 2
  const readOnlyTools = Array.isArray(config.readOnlyTools)
    ? config.readOnlyTools.filter(name => typeof name === 'string')
    : []
  const service = new CheckpointService({
    root: checkpointRoot,
    runtimeId: hostRuntimeId,
    everyTurns,
    readOnlyTools,
    logger: console,
  })
  const workflowBase = typeof ctx.systemPrompt?.getSectionOrder === 'function'
    ? ctx.systemPrompt.getSectionOrder('TEAM_POLICY')
    : 600
  ctx.systemPrompt.section({
    name: 'long-task-checkpoint:workflow',
    order: Number.isFinite(workflowBase) ? workflowBase + 50 : 650,
    interpolate: false,
    text: CHECKPOINT_WORKFLOW_PROMPT,
    retirement: '长任务断点保存插件已停用；这些长任务检查点规则不再适用。',
  })
  // Fail early and visibly if the profile's plugin data directory is a link or
  // otherwise not a regular directory inside this profile's plugin data area.
  void service.ready.catch((error) => console.warn('[long-task-checkpoint] 初始化失败', error))

  registerTool(ctx, {
    name: 'checkpoint_start',
    description: '开始一项长任务时建立持久化检查点。必须在第一个不可逆操作之前调用。之后插件会保护副作用并要求先登记，在每轮结束/工具完成时保存。只保存结构化状态，不保存对话原文。',
    parameters: START_PARAMETERS,
    async execute(args, exec) {
      try {
      const session = execSessionInfo(exec)
      const state = await service.newTask(args, { ...session, platform: process.platform })
      const summary = service.uiSummary(state)
      return {
        ok: true,
        taskId: state.taskId,
        revision: state.revision,
        checkpointDir: path.dirname(summary.checkpointPath),
        checkpointPath: summary.checkpointPath,
        files: ['checkpoint.json', 'checkpoint.md'],
        summary,
      }
      } catch (error) {
        return errorPayload(error)
      }
    },
  })

  registerTool(ctx, {
    name: 'checkpoint_update',
    description: '更新当前长任务检查点：完成/推进步骤、记录证据、关键决策和已排除路径、未知项、环境假设，以及新的最小下一步。步骤列表是完整替换（保留原 id）；完成全部步骤后可用 status=complete。不能确认待确认副作用（只能由用户通过 /checkpoint confirm 或侧栏按钮确认）。调用任何可能有副作用的工具之前，必须先调用 checkpoint_declare 登记完全相同的 toolName 和 arguments；PTC 模式下顶层 run_code / cua_run_code 等程序入口由插件自动登记，程序内的副作用工具仍需先登记。',
    parameters: UPDATE_PARAMETERS,
    async execute(args, exec) {
      try {
        const session = execSessionInfo(exec)
        const state = await service.updateTask(session.sessionId, args)
        return {
          ok: true,
          taskId: state.taskId,
          revision: state.revision,
          status: state.status,
          frozen: state.runtime.frozen,
          summary: summaryForUi(state),
          reminder: state.status === 'active'
            ? '继续前先核对最小下一步与安全闸门。'
            : '检查点已保存。',
        }
      } catch (error) {
        return errorPayload(error)
      }
    },
  })

  registerTool(ctx, {
    name: 'checkpoint_declare',
    description: '副作用执行前的登记（不执行目标动作）。任何非只读工具（包括未知工具）都可能被拦截；必须在真正调用前，用完全相同的 toolName 和 arguments 调一次本工具，等它返回 ok:true 再调用目标工具。PTC 模式下顶层 run_code / cua_run_code 等程序入口由插件自动登记；在程序内先用本工具登记，再调用有副作用的工具绑定。已成功(done)的相同调用不会获准再次执行；不确定(uncertain)的调用须由用户确认；用户可明确批准对 done 动作做一次例外。不要用它登记 checkpoint_* 或只读工具。',
    parameters: DECLARE_PARAMETERS,
    async execute(args, exec) {
      try {
        const session = execSessionInfo(exec)
        const result = await service.declare(session.sessionId, args ?? {})
        const effect = result.effect
        return {
          ok: true,
          changed: Boolean(result.effect?.status === 'declared'),
          effectId: effect.id,
          effectStatus: effect.status,
          stepId: effect.stepId ?? null,
          toolName: effect.toolName,
          description: effect.description,
          message: effect.status === 'declared'
            ? '已登记。现在可以调用完全相同的目标工具；若登记与实际参数有任何差别会被拒绝。'
            : effect.status === 'approved_retry'
              ? '用户已批准对已完成动作再执行一次；请立即用完全相同的参数调用。'
              : effect.status === 'done'
                ? '该动作已有成功结果，恢复时不得重复；需要用户明确批准例外。'
                : '该动作已存在，状态未改变；请遵守对应安全规则。',
        }
      } catch (error) {
        return errorPayload(error)
      }
    },
  })

  registerTool(ctx, {
    name: 'checkpoint_status',
    description: '只读查看检查点：目标、步骤、已执行副作用及待确认项、关键决策、未知项、最小下一步与环境假设。恢复或不确定是否已做过某操作时先调用它。',
    parameters: STATUS_PARAMETERS,
    async execute(args, exec) {
      try {
        const session = execSessionInfo(exec)
        const inspected = await service.inspect(args ?? {}, session.sessionId)
        return {
          ok: true,
          taskId: inspected.state.taskId,
          revision: inspected.state.revision,
          frozen: inspected.state.runtime.frozen,
          checkpoint: inspected.state,
        }
      } catch (error) {
        return errorPayload(error)
      }
    },
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec?.agent?.session?.id || service.isReadOnlyTool(exec.name)) return next()
    const decision = await service.beforeTool(exec)
    if (!decision.allow) return { kind: 'deny', reason: decision.reason }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const downstream = await next()
    if (exec?.agent?.session?.id && !service.isReadOnlyTool(exec.name)) {
      await service.afterTool(exec, result)
    }
    return downstream
  })

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const sessionId = session?.id
    const kind = event.data?.reason?.kind
    void service.onTurnEnd(sessionId, kind).then((outcome) => {
      if (outcome?.saved) {
        console.info(`[long-task-checkpoint] saved turn checkpoint for ${sessionId} (${kind})`)
      }
    }, (error) => {
      console.warn('[long-task-checkpoint] turn-end checkpoint failed', error)
    })
  })

  function listedConversationTitle(item) {
    const value = item?.projections?.values?.title
    return typeof value === 'string' && value.trim() ? value.trim() : null
  }

  async function readConversationTitle(item, signal) {
    const fromList = listedConversationTitle(item)
    if (fromList) return fromList
    try {
      if (typeof ctx.sessionController.projections === 'function') {
        const full = await ctx.sessionController.projections({ sessionId: item.sessionId }, signal)
        const value = full?.values?.title
        if (typeof value === 'string' && value.trim()) return value.trim()
      }
    } catch {
      // The list's title projection is only a convenience; a failed read must not hide the conversation.
    }
    return null
  }

  async function conversationChoices(request, session) {
    if (typeof request.taskId !== 'string' || !request.taskId) {
      throw new CheckpointError('INVALID_INPUT', '缺少要恢复的任务 id。')
    }
    const task = await service.read(request.taskId)
    if (task.status === 'complete') throw new CheckpointError('INVALID_STATE', '任务已完成，无需选择恢复对话。')
    const signal = new AbortController().signal
    let listed
    try {
      listed = await ctx.sessionController.list({}, signal)
    } catch (error) {
      throw new CheckpointError('CONVERSATIONS_UNAVAILABLE', `无法读取对话列表：${safeMessage(error)}`)
    }
    const used = await service.usedSessionIds(task.taskId)
    const anchorId = typeof request.anchorSessionId === 'string' ? request.anchorSessionId : session.sessionId
    const conversations = []
    for (const item of Array.isArray(listed?.items) ? listed.items : []) {
      if (!item || typeof item.sessionId !== 'string' || !item.sessionId) continue
      if (item.origin === 'subagent' || item.origin === 'side') continue
      let unavailableReason = null
      if (item.blank === true) unavailableReason = 'blank'
      else if (item.running === true) unavailableReason = 'running'
      else if (item.agentAvailable === false) unavailableReason = 'agent-unavailable'
      else if (used.has(item.sessionId)) unavailableReason = 'in-use'
      conversations.push({
        sessionId: item.sessionId,
        title: await readConversationTitle(item, signal) ?? `未命名对话 · ${item.sessionId.slice(0, 8)}`,
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : null,
        cwd: typeof item.cwd === 'string' ? item.cwd : '',
        origin: item.origin ?? null,
        running: item.running === true,
        blank: item.blank === true,
        agentAvailable: item.agentAvailable !== false,
        unavailableReason,
        available: unavailableReason === null,
        isBound: item.sessionId === task.runtime.activeSessionId,
        isCurrent: item.sessionId === anchorId,
      })
    }
    conversations.sort((left, right) => {
      const rank = item => item.isBound ? 0 : item.isCurrent ? 1 : 2
      return rank(left) - rank(right) || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
    })
    return { ok: true, taskId: task.taskId, activeSessionId: task.runtime.activeSessionId, conversations }
  }

  async function resumeTask(taskId, options = {}) {
    let claimed
    let reservedTarget = null
    try {
      claimed = await service.claimResume(taskId)
    } catch (error) {
      return errorPayload(error)
    }
    try {
      const previous = claimed.state
      const destination = options.destination ?? 'original'
      if (!['original', 'current', 'new', 'selected'].includes(destination)) {
        throw new CheckpointError('INVALID_INPUT', '恢复目标只能是任务绑定对话、当前对话、已有对话或新建对话。')
      }
      let targetSessionId
      let cwd = previous.environment.cwd
      let agentPreset = previous.environment.agentPreset
      if (destination === 'new') {
        const createRequest = {}
        if (previous.environment.cwd) createRequest.cwd = previous.environment.cwd
        if (previous.environment.agentPreset) createRequest.agentPreset = previous.environment.agentPreset
        let created
        try {
          created = await ctx.sessionController.create(createRequest)
        } catch (error) {
          throw new CheckpointError('RESUME_CREATE_FAILED', `无法创建恢复会话：${safeMessage(error)}`)
        }
        if (!created || typeof created.sessionId !== 'string') {
          throw new CheckpointError('RESUME_CREATE_FAILED', '无法创建恢复会话：会话服务没有返回 sessionId。')
        }
        targetSessionId = created.sessionId
        if (typeof created.agentPreset === 'string') agentPreset = created.agentPreset
      } else if (destination === 'selected') {
        if (typeof options.targetSessionId !== 'string' || !options.targetSessionId.trim()) {
          throw new CheckpointError('INVALID_INPUT', '请选择一个要恢复到的已有对话。')
        }
        targetSessionId = options.targetSessionId.trim()
        let listed
        try {
          listed = await ctx.sessionController.list({}, new AbortController().signal)
        } catch (error) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', `无法读取所选对话的状态：${safeMessage(error)}。请改选其他对话。`)
        }
        const found = (Array.isArray(listed?.items) ? listed.items : []).find(item => item?.sessionId === targetSessionId)
        if (!found || found.origin === 'subagent' || found.origin === 'side') {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', '所选对话已不存在或不可见，请改选其他对话。')
        }
        if (found.blank === true) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', '所选对话是空对话；请选择“新建最小上下文对话”或改选其他已有对话。')
        }
        if (found.running === true) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', '所选对话正在运行，请等它空闲后重试，或改选其他对话。')
        }
        if (found.agentAvailable === false) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', '所选对话当前无法恢复（Agent 不可用），请改选其他对话。')
        }
        await service.assertSessionAvailable(claimed.taskId, targetSessionId)
        let resolved
        try {
          resolved = await ctx.sessionController.resolveAgent(targetSessionId)
        } catch (error) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', `所选对话当前无法读取：${safeMessage(error)}。请改选其他对话。`)
        }
        if (!resolved || resolved.error || !resolved.agent) {
          const detail = resolved?.error?.message || resolved?.error?.code || '会话不存在或不可用'
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', `所选对话当前无法恢复：${safeMessage(detail)}。请改选其他对话。`)
        }
        const header = resolved.agent.session?.header
        if (typeof header?.cwd === 'string' && header.cwd) cwd = header.cwd
        if (typeof header?.agentPreset === 'string' && header.agentPreset) agentPreset = header.agentPreset
      } else {
        targetSessionId = destination === 'current' ? options.currentSessionId : previous.runtime.activeSessionId
        const targetLabel = destination === 'current' ? '当前对话' : '任务绑定对话'
        if (typeof targetSessionId !== 'string' || !targetSessionId) {
          throw new CheckpointError('NO_SESSION', `没有可用的${targetLabel}；请改选“新建最小上下文对话”。`)
        }
        await service.assertSessionAvailable(claimed.taskId, targetSessionId)
        let resolved
        try {
          resolved = await ctx.sessionController.resolveAgent(targetSessionId)
        } catch (error) {
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', `${targetLabel}当前无法读取：${safeMessage(error)}。请改选“当前对话”或“新建最小上下文对话”。`)
        }
        if (!resolved || resolved.error || !resolved.agent) {
          const detail = resolved?.error?.message || resolved?.error?.code || '会话不存在或不可用'
          throw new CheckpointError('RESUME_SESSION_UNAVAILABLE', `${targetLabel}当前无法恢复：${safeMessage(detail)}。请改选“当前对话”或“新建最小上下文对话”。`)
        }
        if (destination === 'current') {
          if (typeof options.currentCwd === 'string' && options.currentCwd) cwd = options.currentCwd
          if (typeof options.currentAgentPreset === 'string' && options.currentAgentPreset) agentPreset = options.currentAgentPreset
        }
        const header = resolved.agent.session?.header
        if (typeof header?.cwd === 'string' && header.cwd) cwd = header.cwd
        if (typeof header?.agentPreset === 'string' && header.agentPreset) agentPreset = header.agentPreset
      }
      service.reserveTarget(claimed.taskId, targetSessionId)
      reservedTarget = targetSessionId
      const bound = await service.bindResumed(claimed.taskId, {
        sessionId: targetSessionId,
        cwd,
        agentPreset,
      })
      try {
        await ctx.sessionController.prompt({
          requestId: randomUUID(),
          sessionId: targetSessionId,
          mode: 'queue',
          content: [{ type: 'text', text: buildResumePrompt(bound) }],
        }, new AbortController().signal)
      } catch (error) {
        throw new CheckpointError('RESUME_PROMPT_FAILED', `已找到恢复对话，但无法投递起始指令：${safeMessage(error)}。检查点已重新标记为 paused，可再次恢复。`)
      }
      return {
        ok: true,
        taskId: claimed.taskId,
        sessionId: targetSessionId,
        destination,
        revision: bound.revision,
        convertedUncertain: claimed.converted ?? 0,
        frozen: bound.runtime.frozen,
        summary: service.uiSummary(bound),
      }
    } catch (error) {
      await service.markResumeFailed(claimed.taskId, error)
      return errorPayload(error)
    } finally {
      if (reservedTarget) service.releaseTarget(claimed.taskId, reservedTarget)
      await service.releaseResume(claimed.taskId)
    }
  }

  async function continueActiveIfUnblocked(state) {
    if (state.status !== 'active' || state.runtime.frozen) return { queued: false }
    if (state.runtime.hostRuntimeId !== hostRuntimeId) return { queued: false }
    try {
      await ctx.sessionController.prompt({
        requestId: randomUUID(),
        sessionId: state.runtime.activeSessionId,
        mode: 'queue',
        content: [{ type: 'text', text: buildContinuePrompt(state) }],
      }, new AbortController().signal)
      return { queued: true }
    } catch (error) {
      console.warn('[long-task-checkpoint] could not queue continuation after confirmation', error)
      return { queued: false, warning: `已解除阻塞，但无法自动继续：${safeMessage(error)}` }
    }
  }

  async function handleUi(request, invocation) {
    try {
      const session = sessionInfo(invocation)
      const op = request?.op
      if (op === 'status') {
        const overview = await service.overview()
        return responseForUi({
          ok: true,
          summary: overview.summary,
          tasks: overview.tasks,
          errors: overview.errors,
          frozen: overview.summary?.frozen ?? false,
        })
      }
      if (op === 'start') {
        const input = request.input ?? {}
        const state = await service.newTask(input, session)
        return responseForUi({
          ok: true, taskId: state.taskId, revision: state.revision,
          summary: service.uiSummary(state), frozen: state.runtime.frozen,
        })
      }
      if (op === 'pause') {
        const state = await service.pause(request.taskId)
        return responseForUi({ ok: true, taskId: state.taskId, revision: state.revision, summary: service.uiSummary(state) })
      }
      if (op === 'save') {
        const state = await service.saveNow(request.taskId)
        return responseForUi({
          ok: true, savedAt: state.updatedAt, taskId: state.taskId, revision: state.revision,
          summary: service.uiSummary(state), frozen: state.runtime.frozen,
        })
      }
      if (op === 'conversations') {
        return responseForUi(await conversationChoices(request, session))
      }
      if (op === 'resume') {
        if (typeof request.taskId !== 'string' || !request.taskId) {
          throw new CheckpointError('INVALID_INPUT', '请先从列表里明确选择一个未完成任务，再恢复。')
        }
        return responseForUi(await resumeTask(request.taskId, {
          destination: request.destination ?? 'original',
          targetSessionId: request.targetSessionId,
          currentSessionId: session.sessionId,
          currentCwd: session.cwd,
          currentAgentPreset: session.agentPreset,
        }))
      }
      if (op === 'allow-repeat') {
        if (typeof request.effectId !== 'string' || !request.effectId) {
          throw new CheckpointError('INVALID_INPUT', '缺少要批准例外的副作用 id。')
        }
        const state = await service.approveRepeat(request.taskId, request.effectId)
        const continuation = await continueActiveIfUnblocked(state)
        return responseForUi({
          ok: true, taskId: state.taskId, revision: state.revision,
          summary: service.uiSummary(state), frozen: state.runtime.frozen, continuation,
        })
      }
      if (op === 'confirm') {
        const state = await service.confirm(request.taskId, request.effectId, request.decision)
        const continuation = await continueActiveIfUnblocked(state)
        return responseForUi({
          ok: true, taskId: state.taskId, revision: state.revision,
          summary: service.uiSummary(state), frozen: state.runtime.frozen, continuation,
        })
      }
      if (op === 'help') return responseForUi({ ok: true, help: true })
      throw new CheckpointError('INVALID_INPUT', `未知的检查点操作：${String(op)}`)
    } catch (error) {
      return responseForUi(errorPayload(error))
    }
  }

  async function handleHumanCommand(raw, invocation) {
    try {
      const parts = raw.trim().split(/\s+/).filter(Boolean)
      const sub = (parts[0] ?? 'status').toLowerCase()
      if (sub === 'help') {
        return {
          kind: 'success',
          text: [
            '长任务断点保存命令：',
            '/checkpoint status — 查看最新检查点',
            '/checkpoint list — 列出未完成任务（含 id 与最小下一步）',
            '/checkpoint save [taskId] — 立即保存一次检查点',
            '/checkpoint pause [taskId] — 暂停当前任务',
            '/checkpoint resume [taskId] — 从最新检查点新建最小上下文会话并继续',
            '/checkpoint confirm <effectId> done|not_done|retry — 由用户确认待确认的副作用',
            '/checkpoint allow-repeat <effectId> — 用户明确批准对已完成的同一动作再做一次（一次性）',
            '侧栏的「长任务断点保存」提供一键开始/暂停/继续与确认按钮。',
          ].join('\n'),
        }
      }
      if (sub === 'status') {
        const latest = await service.getLatest()
        if (!latest) return { kind: 'success', text: '还没有检查点。用侧栏开始，或让 Agent 调用 checkpoint_start。' }
        return { kind: 'success', text: renderCheckpointMarkdown(latest) }
      }
      if (sub === 'list') {
        const overview = await service.overview()
        if (overview.tasks.length === 0) return { kind: 'success', text: '没有未完成的检查点任务。' }
        return {
          kind: 'success',
          text: overview.tasks.map(task => `${task.taskId} · ${task.goal.statement}\n  最小下一步：${task.nextStep.action}\n  ${task.checkpointPath}`).join('\n\n'),
        }
      }
      if (sub === 'save') {
        const state = await service.saveNow(parts[1])
        return { kind: 'success', text: `已立即保存任务 ${state.taskId}（修订 ${state.revision}）。` }
      }
      if (sub === 'pause') {
        const state = await service.pause(parts[1])
        return { kind: 'success', text: `任务 ${state.taskId} 已暂停（修订 ${state.revision}）。可以稍后点侧栏“继续上次任务”或输入 /checkpoint resume。` }
      }
      if (sub === 'resume') {
        const payload = await resumeTask(parts[1])
        if (!payload.ok) return { kind: 'error', text: `${payload.error.code}: ${payload.error.message}` }
        return {
          kind: 'success',
          text: `已从检查点 ${payload.taskId} 恢复，并在新会话中排队最小下一步（会话 ${payload.sessionId}，修订 ${payload.revision}，${payload.frozen ? '安全闸门仍冻结，等待用户确认' : '安全闸门未冻结'}）。`,
        }
      }
      if (sub === 'confirm') {
        const effectId = parts[1]
        const decision = parts[2]
        if (!effectId || !decision) return { kind: 'error', text: '用法：/checkpoint confirm <effectId> done|not_done|retry' }
        const state = await service.confirm(undefined, effectId, decision)
        const continuation = await continueActiveIfUnblocked(state)
        const tail = state.runtime.frozen
          ? `仍有 ${pendingEffects(state).length} 项待确认，安全闸门保持冻结。`
          : continuation.queued
            ? '安全闸门已解除；已向 active 会话排队最小下一步。'
            : continuation.warning ?? (state.status === 'paused' ? '安全闸门已解除；任务处于 paused，可点“继续上次任务”。' : '安全闸门已解除。')
        return { kind: 'success', text: `已确认 ${effectId} → ${decision}。${tail}` }
      }
      if (sub === 'allow-repeat') {
        const effectId = parts[1]
        if (!effectId) return { kind: 'error', text: '用法：/checkpoint allow-repeat <effectId> [taskId]' }
        const state = await service.approveRepeat(parts[2], effectId)
        const continuation = await continueActiveIfUnblocked(state)
        const tail = continuation.queued
          ? '已登记一次例外并通知 active 会话继续；只有完全相同的参数可以用一次，失败仍须确认。'
          : continuation.warning ?? (state.status === 'paused' ? '已登记一次例外；任务处于 paused，可恢复后继续。' : '已登记一次例外。')
        return { kind: 'success', text: `用户已批准 ${effectId} 再做一次。${tail}` }
      }
      return { kind: 'error', text: `未知的 /checkpoint 子命令：${sub}。输入 /checkpoint help 查看用法。` }
    } catch (error) {
      return { kind: 'error', text: safeMessage(error) }
    }
  }

  ctx.commands.register({
    definitionId: '@local/long-task-checkpoint/checkpoint',
    name: 'checkpoint',
    description: '保存、查看或恢复长任务检查点（不保存完整对话）',
    input: { hint: '[status|list|save|pause|resume|confirm <id> <done|not_done|retry>|allow-repeat <id>]', attachments: false },
    async handler(invocation) {
      const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput : ''
      let request
      try {
        request = parseJsonInput(raw)
      } catch (error) {
        return { kind: 'error', text: safeMessage(error) }
      }
      if (request !== null) return await handleUi(request, invocation)
      return await handleHumanCommand(raw, invocation)
    },
  })

  // Exposed only to the host composition (and not to the model) for tests and
  // diagnostics that need to inspect the same directory without scraping the UI.
  ctx.provide?.('longTaskCheckpoint', service)
}

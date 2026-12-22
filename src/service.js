import { randomBytes } from 'node:crypto'
import path from 'node:path'
import {
  CheckpointError,
  applyUpdate,
  approveRepeat,
  confirmEffect,
  declareEffect,
  describeEffect,
  findCredential,
  effectDigest,
  normalizeStart,
  nowIso,
  outcomeSummary,
  pendingEffects,
  prepareForResume,
  summaryForUi,
  validateState,
} from './model.js'
import { CheckpointStore } from './store.js'

export class CheckpointService {
  constructor({ root, runtimeId, everyTurns = 2, readOnlyTools = [], logger = console }) {
    this.store = new CheckpointStore(root)
    this.runtimeId = runtimeId
    this.everyTurns = Number.isSafeInteger(everyTurns) && everyTurns >= 1 && everyTurns <= 20 ? everyTurns : 2
    this.extraReadOnly = new Set(readOnlyTools)
    this.logger = logger
    this.bySession = new Map()
    this.turns = new Map()
    this.resuming = new Set()
    this.targetClaims = new Map()
    this.ready = this.#rehydrate()
  }

  async #rehydrate() {
    const states = await this.store.readAllForIndex()
    states.sort((left, right) => left.updatedAt.localeCompare(right.updatedAt))
    for (const state of states) {
      for (const sessionId of state.runtime.sessionIds) this.bySession.set(sessionId, state.taskId)
    }
  }

  #remember(state) {
    for (const sessionId of state.runtime.sessionIds) this.bySession.set(sessionId, state.taskId)
  }

  async newTask(input, session) {
    await this.ready
    const existingId = this.bySession.get(session.sessionId)
    if (existingId) {
      const existing = await this.store.read(existingId)
      if (existing.status !== 'complete') {
        const hint = existing.status === 'paused'
          ? `请先点“继续上次任务”恢复它，或回到原任务完成它。`
          : `当前会话已有未完成任务；继续原任务，不要新开一个检查点来绕过原任务的安全保护。`
        throw new CheckpointError('TASK_IN_PROGRESS', hint)
      }
    }
    const taskId = `t-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
    const state = normalizeStart(input, {
      taskId,
      sessionId: session.sessionId,
      cwd: session.cwd,
      agentPreset: session.agentPreset,
      hostRuntimeId: this.runtimeId,
      platform: session.platform,
    })
    const saved = await this.store.create(state)
    this.#remember(saved)
    this.turns.delete(taskId)
    return saved
  }

  async getLatest() {
    await this.ready
    return await this.store.latest()
  }

  async read(taskId) {
    await this.ready
    return await this.store.read(taskId)
  }

  async resolveTaskId(input = {}, sessionId) {
    await this.ready
    if (typeof input.taskId === 'string' && input.taskId) return input.taskId
    if (typeof sessionId === 'string') {
      const found = this.bySession.get(sessionId)
      if (found) return found
    }
    const latest = await this.store.latest()
    if (!latest) throw new CheckpointError('NOT_FOUND', '还没有检查点；请先创建任务检查点。')
    return latest.taskId
  }

  async updateTask(sessionId, input) {
    await this.ready
    if (typeof sessionId !== 'string' || !sessionId) throw new CheckpointError('INVALID_INPUT', '缺少当前会话')
    const taskId = input.taskId ?? this.bySession.get(sessionId)
    if (!taskId) throw new CheckpointError('NOT_FOUND', '当前会话没有绑定任务检查点；请先用 checkpoint_start 开始。')
    const patch = { ...input }
    delete patch.taskId
    const result = await this.store.update(taskId, state => {
      if (!state.runtime.sessionIds.includes(sessionId)) {
        throw new CheckpointError('FORBIDDEN', '当前会话不属于该检查点，不能修改它。')
      }
      if (state.status !== 'active') {
        throw new CheckpointError('INVALID_STATE', '只有 active 的检查点可以更新；paused 请用 /checkpoint resume，complete 不可再改。')
      }
      if (state.runtime.activeSessionId !== sessionId) {
        throw new CheckpointError('SUPERSEDED_SESSION', '此会话已被新的恢复会话取代；不要在这里继续任务。')
      }
      if (patch.status === 'active') delete patch.status
      const next = applyUpdate(state, patch)
      return { state: next, value: next }
    })
    this.turns.delete(taskId)
    return result.state
  }

  async pause(taskId) {
    await this.ready
    let id = taskId
    if (!id) {
      const latest = await this.store.latest()
      if (!latest) throw new CheckpointError('NOT_FOUND', '还没有可暂停的检查点。')
      id = latest.taskId
    }
    const result = await this.store.update(id, state => {
      if (state.status === 'complete') throw new CheckpointError('INVALID_STATE', '任务已完成，不能暂停。')
      if (state.status === 'paused') return { changed: false, value: state }
      const next = structuredClone(state)
      next.status = 'paused'
      next.runtime.pausedReason = 'user-paused'
      next.updatedAt = nowIso()
      validateState(next, next.taskId)
      return { state: next, value: next }
    })
    this.turns.delete(id)
    return result.state
  }

  async confirm(taskId, effectId, decision) {
    await this.ready
    if (typeof taskId !== 'string' || !taskId) {
      const latest = await this.store.latest()
      if (!latest) throw new CheckpointError('NOT_FOUND', '还没有检查点。')
      taskId = latest.taskId
    }
    const result = await this.store.update(taskId, state => {
      const next = confirmEffect(state, effectId, decision)
      return { state: next, value: next }
    })
    return result.state
  }

  async summary() {
    const latest = await this.getLatest()
    return latest ? summaryForUi(latest) : null
  }

  async overview() {
    await this.ready
    const ids = await this.store.listIds()
    const states = []
    const errors = []
    for (const taskId of ids) {
      try {
        states.push(await this.store.read(taskId))
      } catch (error) {
        errors.push({
          taskId,
          code: error instanceof CheckpointError ? error.code : 'CORRUPT',
          message: safeMessage(error),
        })
      }
    }
    // The directory with the newest write is authoritative. If that exact
    // checkpoint is unreadable, surface the error and leave summary empty
    // instead of silently showing an older task as the current one.
    let latest = null
    if (ids.length > 0) {
      try {
        latest = await this.store.latest()
      } catch (error) {
        const code = error instanceof CheckpointError ? error.code : 'CORRUPT'
        if (!errors.some(item => item.code === code)) {
          errors.push({ taskId: 'latest', code, message: safeMessage(error) })
        }
      }
    }
    return {
      summary: latest ? this.uiSummary(latest) : null,
      tasks: states
        .filter(state => state.status !== 'complete')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .map(state => this.uiSummary(state)),
      errors,
    }
  }

  async saveNow(taskId) {
    await this.ready
    let id = taskId
    if (!id) {
      const latest = await this.store.latest()
      if (!latest) throw new CheckpointError('NOT_FOUND', '还没有检查点。')
      id = latest.taskId
    }
    const result = await this.store.update(id, state => {
      if (state.status === 'complete') throw new CheckpointError('INVALID_STATE', '任务已完成，检查点已保存。')
      const next = structuredClone(state)
      next.updatedAt = nowIso()
      validateState(next, next.taskId)
      this.turns.delete(id)
      return { state: next, value: next }
    })
    return result.state
  }

  async approveRepeat(taskId, effectId) {
    await this.ready
    if (typeof effectId !== 'string' || !effectId) throw new CheckpointError('INVALID_INPUT', '缺少要批准的副作用 id。')
    let id = taskId
    if (!id) {
      const latest = await this.store.latest()
      if (!latest) throw new CheckpointError('NOT_FOUND', '还没有检查点。')
      id = latest.taskId
    }
    const result = await this.store.update(id, state => {
      const next = approveRepeat(state, effectId)
      return { state: next, value: next }
    })
    return result.state
  }

  resumeBlockReason(state) {
    if (state.status === 'complete') return 'complete'
    if (state.status !== 'active') return null
    if (state.runtime.hostRuntimeId === this.runtimeId) return 'active-here'
    const match = /^p(\d+)-/.exec(state.runtime.hostRuntimeId)
    if (!match) return 'owner-unknown'
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid <= 0) return 'owner-unknown'
    if (pid === process.pid) {
      // Another runtime in this same process may still have in-flight work
      // (for example during a plugin reload). Without an operating-system
      // advisory lock we cannot prove it stopped, so stay conservative.
      return 'owner-alive'
    }
    try {
      process.kill(pid, 0)
      return 'owner-alive'
    } catch (error) {
      return error?.code === 'ESRCH' ? null : 'owner-unknown'
    }
  }

  canResume(state) {
    return state.status !== 'complete' && this.resumeBlockReason(state) === null
  }

  uiSummary(state) {
    const taskDir = path.join(this.store.root, state.taskId)
    return {
      ...summaryForUi(state),
      cwd: state.environment?.cwd ?? '',
      activeSessionId: state.runtime.activeSessionId,
      canResume: this.canResume(state),
      resumeBlockedReason: this.resumeBlockReason(state),
      canPause: state.status === 'active',
      statusReason: state.runtime.pausedReason ?? null,
      lastResumeError: state.runtime.lastResumeError ?? null,
      checkpointPath: path.join(taskDir, 'checkpoint.json'),
      markdownPath: path.join(taskDir, 'checkpoint.md'),
      completedEffects: state.sideEffects
        .filter(effect => effect.status === 'done')
        .map(effect => ({
          id: effect.id,
          stepId: effect.stepId ?? null,
          toolName: effect.toolName,
          description: effect.description,
          attempts: effect.attempts,
          resultSummary: effect.resultSummary,
          updatedAt: effect.updatedAt,
          repeatApproval: effect.repeatApproval ?? null,
        })),
    }
  }

  async inspect(input = {}, sessionId) {
    await this.ready
    const taskId = input.taskId ?? (sessionId ? this.bySession.get(sessionId) : undefined) ?? (await this.store.latest())?.taskId
    if (!taskId) throw new CheckpointError('NOT_FOUND', '还没有检查点。')
    const state = await this.store.read(taskId)
    return {
      state,
      summary: summaryForUi(state),
      pending: pendingEffects(state),
    }
  }

  #readOnlyNames = new Set([
    'read', 'read_image', 'modlens_read_image', 'acp_read_original_image',
    'glob', 'grep', 'search', 'web_search', 'free_search_test', 'platform_search',
    'video_search', 'weather', 'advanced_search', 'multi_search', 'research',
    'cache_search', 'domain_search', 'web_fetch', 'search_context',
    'cordis_inspect', 'skill', 'list_agents', 'list_subagent_models',
    'get_goal', 'job_list', 'job_output', 'load_workspace_dependencies',
    'acp_status', 'acp_cache', 'decompress', 'todo_write', 'ask_user_question',
  ])

  #checkpointTools = new Set([
    'checkpoint_start', 'checkpoint_update', 'checkpoint_declare', 'checkpoint_status',
  ])

  isReadOnlyTool(name) {
    return this.#readOnlyNames.has(name) || this.extraReadOnly.has(name) || this.#checkpointTools.has(name)
  }

  /**
   * Register the exact call the assistant is about to make. This is only an
   * intent record; beforeTool still performs duplicate/uncertain/frozen checks.
   */
  async declare(sessionId, input = {}) {
    await this.ready
    if (typeof sessionId !== 'string' || !sessionId) throw new CheckpointError('INVALID_INPUT', '缺少当前会话')
    const taskId = this.bySession.get(sessionId)
    if (!taskId) throw new CheckpointError('NOT_FOUND', '当前会话没有绑定任务检查点；无法登记副作用。')
    const result = await this.store.update(taskId, state => {
      if (!state.runtime.sessionIds.includes(sessionId)) {
        throw new CheckpointError('FORBIDDEN', '当前会话不属于该检查点，不能登记副作用。')
      }
      if (state.status !== 'active') {
        throw new CheckpointError('INVALID_STATE', '只有进行中的检查点可以登记下一步副作用；请先恢复任务。')
      }
      if (state.runtime.hostRuntimeId !== this.runtimeId) {
        throw new CheckpointError('STALE_RUNTIME', '这个检查点来自已结束的 DSH 进程。请先恢复任务，再登记副作用。')
      }
      if (state.runtime.activeSessionId !== sessionId) {
        throw new CheckpointError('SUPERSEDED_SESSION', '此会话已被新的恢复会话取代；请在新会话继续，不要在这里登记。')
      }
      const out = declareEffect(state, {
        toolName: input.toolName,
        args: input.arguments,
        stepId: input.stepId,
      }, nowIso())
      if (!out.changed) return { changed: false, value: { state, effect: out.effect } }
      this.turns.delete(taskId)
      return { state: out.state, value: { state: out.state, effect: out.effect } }
    })
    return result.value
  }

  #findEffect(state, digest) {
    return state.sideEffects.find(effect => effect.argsDigest === digest)
  }

  /**
   * Called before tool dispatch. Saves an in-flight record BEFORE next() runs.
   * Returns { allow: true } or { allow: false, reason }.
   */
  async beforeTool(exec) {
    await this.ready
    const sessionId = exec?.agent?.session?.id
    if (typeof sessionId !== 'string') return { allow: true }
    const taskId = this.bySession.get(sessionId)
    if (!taskId) return { allow: true }
    const digest = effectDigest(exec.name, exec.arguments)
    try {
      const result = await this.store.update(taskId, state => {
        if (!state.runtime.sessionIds.includes(sessionId)) return { changed: false, value: { allow: true } }
        if (state.status !== 'active') {
          return { changed: false, value: { allow: false, reason: `任务检查点状态为 ${state.status}；不要继续产生副作用，请恢复或等待用户确认后再继续。` } }
        }
        if (state.runtime.hostRuntimeId !== this.runtimeId) {
          return { changed: false, value: { allow: false, reason: '这个检查点来自已结束的 DSH 进程。请通过侧栏“继续上次任务”或 /checkpoint resume 恢复后再继续，以免重复副作用。' } }
        }
        if (state.runtime.activeSessionId !== sessionId) {
          return { changed: false, value: { allow: false, reason: '此会话已被新的恢复会话取代；请在新会话继续，不要在这里重复执行。' } }
        }
        if (state.runtime.frozen) {
          return { changed: false, value: { allow: false, reason: '安全闸门已冻结：存在待确认副作用。请先用 /checkpoint status 查看，并让用户通过侧栏或 /checkpoint confirm <id> done|not_done|retry 确认。' } }
        }
        // PTC transports are model-facing program entries named `run_code` or
        // `<provider>_run_code` (e.g. `cua_run_code`). The model cannot call
        // checkpoint_declare before this outer call exists, so record the whole
        // program automatically. Nested tool bindings still pass through this
        // same guard and need their own declaration.
        const isProgramEntry = (exec.name === 'run_code' || exec.name.endsWith('_run_code')) && !exec.parent
        let workingState = state
        let existing = this.#findEffect(workingState, digest)
        const autoRegistered = !existing && isProgramEntry
        if (autoRegistered) {
          const declared = declareEffect(workingState, {
            toolName: exec.name,
            args: exec.arguments,
          }, nowIso())
          workingState = declared.state
          existing = declared.effect
        }
        if (existing) {
          if (existing.status === 'done') {
            return { changed: false, value: { allow: false, reason: `相同调用已有明确成功结果（${existing.id}）；不得自动重复执行。如确需再做一次，必须由用户通过侧栏“允许再做一次”或 /checkpoint allow-repeat ${existing.id} 明确批准这一次例外，再重新调用。` } }
          }
          if (existing.status === 'uncertain') {
            return { changed: false, value: { allow: false, reason: `相同调用的结果待确认（${existing.id}）；禁止盲目重试，等待用户确认。` } }
          }
          if (existing.status === 'in_flight') {
            return { changed: false, value: { allow: false, reason: `相同调用正在执行中或上次执行未结束（${existing.id}）；禁止重复派发。` } }
          }
          if (existing.status === 'declared') {
            const next = structuredClone(workingState)
            const effect = next.sideEffects.find(item => item.id === existing.id)
            effect.status = 'in_flight'
            effect.attempts += 1
            effect.callId = typeof exec.callId === 'string' ? exec.callId : null
            effect.resultSummary = autoRegistered
              ? 'PTC 程序入口已自动登记，开始执行；内部工具调用仍需分别登记'
              : '已登记，开始执行；结果待保存'
            effect.updatedAt = nowIso()
            next.updatedAt = nowIso()
            validateState(next, next.taskId)
            this.turns.delete(taskId)
            return { state: next, value: { allow: true, effectId: effect.id } }
          }
          if (existing.status === 'cancelled') {
            // Even after "not done", every new side-effecting invocation must
            // go through checkpoint_declare again. This keeps declaration an
            // unambiguous, auditable step rather than an inferred permission.
            return {
              changed: false,
              value: {
                allow: false,
                reason: `相同调用 ${existing.id} 已由用户确认上次未执行；再次执行前请先调用 checkpoint_declare 登记这一次调用。`,
              },
            }
          }
          if (existing.status === 'approved_retry') {
            const next = structuredClone(workingState)
            const effect = next.sideEffects.find(item => item.id === existing.id)
            effect.status = 'in_flight'
            effect.attempts += 1
            effect.callId = typeof exec.callId === 'string' ? exec.callId : null
            effect.resultSummary = '用户已批准重试；重试执行中，结果待确认'
            effect.confirmedBy = null
            effect.confirmedAt = null
            effect.updatedAt = nowIso()
            next.updatedAt = nowIso()
            validateState(next, next.taskId)
            this.turns.delete(taskId)
            return { state: next, value: { allow: true, effectId: effect.id } }
          }
        }
        return {
          changed: false,
          value: {
            allow: false,
            reason: `未登记副作用：${exec.name} 可能有副作用，必须先调用 checkpoint_declare，toolName 必须为 ${exec.name}，arguments 必须与本次调用完全相同。登记后才允许执行；未登记不会写入磁盘，也不会执行目标工具。`,
          },
        }
      })
      return result.value
    } catch (error) {
      this.logger?.warn?.('[long-task-checkpoint] beforeTool failed', error)
      return { allow: false, reason: `检查点写入失败，无法建立副作用保护：${safeMessage(error)}。为避免重复执行，已拒绝此次副作用调用。` }
    }
  }

  async afterTool(exec, toolResult) {
    await this.ready
    const sessionId = exec?.agent?.session?.id
    if (typeof sessionId !== 'string') return null
    const taskId = this.bySession.get(sessionId)
    if (!taskId || typeof exec.callId !== 'string') return null
    const outcome = outcomeSummary(toolResult)
    try {
      const result = await this.store.update(taskId, state => {
        if (!state.runtime.sessionIds.includes(sessionId)) return { changed: false, value: null }
        const index = state.sideEffects.findIndex(effect => effect.callId === exec.callId && effect.status === 'in_flight')
        if (index < 0) return { changed: false, value: null }
        const next = structuredClone(state)
        const effect = next.sideEffects[index]
        effect.status = outcome.status
        effect.resultSummary = outcome.summary
        effect.updatedAt = nowIso()
        if (outcome.status === 'uncertain') next.runtime.frozen = true
        next.updatedAt = nowIso()
        validateState(next, next.taskId)
        this.turns.delete(taskId)
        return { state: next, value: { effectId: effect.id, status: outcome.status } }
      })
      return result.value
    } catch (error) {
      this.logger?.warn?.('[long-task-checkpoint] afterTool failed; in-flight record will be treated as uncertain on resume', error)
      return null
    }
  }

  async onTurnEnd(sessionId, reasonKind) {
    await this.ready
    if (typeof sessionId !== 'string') return null
    const taskId = this.bySession.get(sessionId)
    if (!taskId) return null
    const kind = typeof reasonKind === 'string' ? reasonKind : 'unknown'
    const result = await this.store.update(taskId, state => {
      if (state.runtime.activeSessionId !== sessionId || state.status !== 'active') {
        return { changed: false, value: null }
      }
      if (kind === 'completed') {
        const count = (this.turns.get(taskId) ?? 0) + 1
        if (count < this.everyTurns) {
          this.turns.set(taskId, count)
          return { changed: false, value: { saved: false, count, everyTurns: this.everyTurns } }
        }
        this.turns.delete(taskId)
        return { state, value: { saved: true, count, everyTurns: this.everyTurns } }
      }
      this.turns.delete(taskId)
      const next = structuredClone(state)
      next.status = 'paused'
      next.runtime.pausedReason = `turn-${kind}`
      next.updatedAt = nowIso()
      validateState(next, next.taskId)
      return { state: next, value: { saved: true, count: 0, everyTurns: this.everyTurns } }
    })
    return result.value
  }

  /**
   * Reserve a resume. Converts interrupted in-flight effects to uncertain before
   * any new session is created. The caller must releaseResume(taskId) when done.
   */
  async claimResume(taskId) {
    await this.ready
    let id = taskId
    if (!id) {
      const latest = await this.store.latest()
      if (!latest) throw new CheckpointError('NOT_FOUND', '没有可恢复的检查点。')
      id = latest.taskId
    }
    if (this.resuming.has(id)) throw new CheckpointError('BUSY', '这个任务正在恢复中，请勿重复点击。')
    await this.store.acquireResumeLock(id, { pid: process.pid, runtimeId: this.runtimeId })
    this.resuming.add(id)
    try {
      const result = await this.store.update(id, state => {
        if (state.status === 'complete') throw new CheckpointError('INVALID_STATE', '任务已完成，无需恢复。')
        const reason = this.resumeBlockReason(state)
        if (reason === 'active-here') {
          throw new CheckpointError('ORIGINAL_ACTIVE', '原任务仍绑定在当前的 DSH 进程中。请先在原会话继续、手动暂停，或等任务中断/DSH 重启后再恢复。')
        }
        if (reason === 'owner-alive' || reason === 'owner-unknown') {
          throw new CheckpointError('BUSY', '原任务所属进程仍在运行，或无法确认它已退出；请等待原会话停止，避免两个会话同时执行。')
        }
        const prepared = prepareForResume(state)
        return { state: prepared.state, value: prepared }
      })
      return { state: result.state, ...(result.value ?? {}), taskId: id }
    } catch (error) {
      this.resuming.delete(id)
      await this.store.releaseResumeLock(id, { pid: process.pid, runtimeId: this.runtimeId }).catch(nested => {
        this.logger?.warn?.('[long-task-checkpoint] could not release resume lock after failure', nested)
      })
      throw error
    }
  }

  async releaseResume(taskId) {
    this.resuming.delete(taskId)
    try {
      await this.store.releaseResumeLock(taskId, { pid: process.pid, runtimeId: this.runtimeId })
    } catch (error) {
      this.logger?.warn?.('[long-task-checkpoint] could not release resume lock', error)
    }
  }

  async bindResumed(taskId, { sessionId, cwd, agentPreset }) {
    const result = await this.store.update(taskId, state => {
      if (state.status === 'complete') throw new CheckpointError('INVALID_STATE', '任务已完成，不能恢复。')
      const next = structuredClone(state)
      next.status = 'active'
      next.runtime.hostRuntimeId = this.runtimeId
      next.runtime.activeSessionId = sessionId
      if (!next.runtime.sessionIds.includes(sessionId)) next.runtime.sessionIds.push(sessionId)
      next.runtime.pausedReason = null
      next.runtime.lastResumeError = null
      next.runtime.lastResumeAt = nowIso()
      if (typeof cwd === 'string' && cwd) next.environment.cwd = cwd
      if (typeof agentPreset === 'string' && agentPreset) next.environment.agentPreset = agentPreset
      next.updatedAt = nowIso()
      validateState(next, next.taskId)
      return { state: next, value: next }
    })
    this.#remember(result.state)
    this.turns.delete(taskId)
    return result.state
  }

  /**
   * A conversation can drive at most one unfinished checkpoint. Returning to
   * an older conversation of the same task is safe; taking over a different
   * unfinished task's conversation without resolving that task is not.
   */
  async assertSessionAvailable(taskId, sessionId) {
    await this.ready
    if (typeof taskId !== 'string' || !taskId || typeof sessionId !== 'string' || !sessionId) {
      throw new CheckpointError('INVALID_INPUT', '缺少任务或恢复目标对话。')
    }
    for (const state of await this.store.readAllForIndex()) {
      if (state.taskId === taskId || state.status === 'complete') continue
      if (state.runtime.sessionIds.includes(sessionId)) {
        throw new CheckpointError('SESSION_IN_USE', `这个对话仍关联未完成任务 ${state.taskId}（${state.status}）。请先继续或完成原任务，或者选择“新建最小上下文对话”。`)
      }
    }
  }

  /** All conversations already owned by another unfinished checkpoint. */
  async usedSessionIds(excludingTaskId) {
    await this.ready
    const used = new Map()
    for (const state of await this.store.readAllForIndex()) {
      if (state.taskId === excludingTaskId || state.status === 'complete') continue
      for (const sessionId of state.runtime.sessionIds) used.set(sessionId, state.taskId)
    }
    return used
  }

  /** Avoid two tasks simultaneously restoring into the same conversation. */
  reserveTarget(taskId, sessionId) {
    const owner = this.targetClaims.get(sessionId)
    if (owner && owner !== taskId) {
      throw new CheckpointError('SESSION_IN_USE', '这个对话正在被另一个恢复操作使用，请稍后重试或改选其他对话。')
    }
    this.targetClaims.set(sessionId, taskId)
  }

  releaseTarget(taskId, sessionId) {
    if (this.targetClaims.get(sessionId) === taskId) this.targetClaims.delete(sessionId)
  }

  async markResumeFailed(taskId, error) {
    try {
      await this.store.update(taskId, state => {
        if (state.status === 'complete') return { changed: false, value: state }
        const next = structuredClone(state)
        next.status = 'paused'
        next.runtime.pausedReason = 'resume-failed'
        next.runtime.lastResumeError = safeMessage(error).slice(0, 300)
        next.updatedAt = nowIso()
        validateState(next, next.taskId)
        return { state: next, value: next }
      })
    } catch (nested) {
      this.logger?.warn?.('[long-task-checkpoint] could not mark resume failure', nested)
    }
  }
}

function safeMessage(error) {
  const message = error instanceof Error ? error.message : String(error)
  return findCredential(message) ? '操作失败；错误信息疑似含凭据，已隐藏' : message
}

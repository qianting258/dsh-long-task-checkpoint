window.__ModuleLoader__.load({
  id: '@local/long-task-checkpoint',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React
    const MARKER = '@@LONG_TASK_CHECKPOINT@@'

    const text = {
      title: '长任务断点保存',
      resume: '继续上次任务',
      resumeShort: '选择任务继续',
      start: '开始保存这个任务',
      startAnother: '开始保存另一个任务',
      saveNow: '立即保存',
      pause: '暂停任务',
      refresh: '刷新',
      back: '返回',
      cancel: '取消',
      goal: '目标',
      next: '最小下一步',
      progress: '进度',
      updated: '更新',
      path: '检查点文件',
      pathValue: 'JSON 与 Markdown 文件路径（只显示文字，不打开文件）',
      frozen: '安全闸门已冻结：有结果未知的操作。确认前不会执行任何有副作用的工具。',
      pending: '待确认操作',
      attempts: '已尝试',
      times: '次',
      markDone: '确认已成功',
      retry: '确认未执行，可以再试',
      notDone: '只标记未执行，暂不重试',
      awaitingDecision: '结果不明，先确认；插件不会盲目重试。',
      approvedRetry: '已批准重试，等待继续执行；尚未重试。',
      inFlight: '正在执行，请等待结果写入。',
      completed: '已完成的操作',
      allowRepeat: '允许再做一次',
      noCheckpoint: '还没有保存任务。可以先记录目标、完成标准和步骤；在第一个不可逆操作之前建立检查点。',
      noSession: '请先在左侧打开任意会话，再使用断点功能。',
      loading: '读取检查点…',
      active: '进行中',
      paused: '已暂停',
      complete: '已完成',
      stepsUnit: '步',
      startTitle: '开始保存这个任务',
      goalLabel: '目标（必填）',
      criteriaLabel: '完成标准（每行一条，必填）',
      stepsLabel: '步骤（每行一步；第一行为进行中，其余未开始）',
      nextLabel: '最小下一步（必填）',
      assumptionsLabel: '环境假设（每行一条，可留空）',
      validationGoal: '请填写任务目标。',
      validationCriteria: '至少填写一条完成标准。',
      validationSteps: '至少填写一个步骤。',
      validationNext: '请填写最小下一步。',
      resumeListTitle: '选择要继续的未完成任务',
      resumeListEmpty: '没有未完成的任务。已完成的任务不会出现在这里。',
      choose: '选择这个任务',
      resumeUnavailable: '现在不能恢复',
      resumeConfirmTitle: '确认从检查点继续',
      resumeExplain: '恢复时只把结构化检查点与最小下一步交给所选对话，不会重放任何已完成操作；结果未知的操作仍会保持“待确认”。',
      resumeDestinationTitle: '选择恢复位置',
      destinationOriginal: '任务绑定对话（推荐）',
      destinationOriginalSame: '继续当前对话（也是任务绑定对话）',
      destinationOriginalHint: '回到任务当前绑定的对话继续，保留原来的上下文。',
      destinationCurrent: '当前对话',
      destinationCurrentHint: '不切换对话，在当前这个对话里继续该任务。如果它已绑定另一个未完成任务，会被安全拒绝。',
      destinationNew: '新建最小上下文对话',
      destinationNewHint: '只带结构化检查点，不载入旧对话历史。',
      chooseConversation: '选择其他已有对话…',
      conversationPickerTitle: '选择要恢复到的已有对话',
      conversationSearch: '按标题或工作区路径搜索',
      conversationEmpty: '没有可选择的已有对话。可以新建最小上下文对话。',
      conversationNoMatch: '没有符合搜索的对话。',
      conversationLoading: '正在读取已有对话…',
      conversationLoadFailed: '无法读取已有对话',
      boundConversation: '当前绑定对话',
      boundTitleLoading: '读取绑定对话标题…',
      unknownConversation: '未命名对话',
      badgeBound: '任务绑定',
      badgeCurrent: '当前打开',
      reasonBlank: '空对话，不能作为已有对话恢复',
      reasonRunning: '正在运行，暂时不能选择',
      reasonAgent: '无法恢复这个对话的 Agent',
      reasonInUse: '已被另一个未完成任务占用',
      reasonUnavailable: '这个对话现在不能选择',
      selectedConversation: '将恢复到',
      conversationCwd: '工作区',
      conversationCwdWarning: '所选对话的工作区路径与检查点记录不同；恢复后任务环境将使用所选对话的路径。',
      conversationRequired: '请先选择一个已有对话。',
      conversationRefresh: '刷新对话列表',
      confirmResume: '确认继续任务',
      resumeNoLonger: '该任务状态已经变化，请返回列表重新选择。',
      resumeSuccess: '已从检查点恢复，并已把最小下一步交给所选对话。',
      resumeFrozen: '已恢复，但仍有待确认操作：先确认，插件不会自动重试。',
      repeatTitle: '确认允许再做一次？',
      repeatExplain: '这个动作此前已有明确成功结果。允许例外后，模型才能对同一工具、同一组参数再执行一次；只生效一次，结果仍会重新确认。只有重复做确实是你想要的时候才批准。',
      repeatConfirm: '允许这一次例外',
      repeatCancelled: '已取消，不会重复执行。',
      repeatSuccess: '已登记一次例外；只有完全相同参数的同一动作可以使用一次。',
      repeatWarning: '有结果未知的操作，安全闸门仍冻结。',
      pausedNote: '已暂停。恢复时可以选择任务绑定对话、当前对话、其他已有对话，或新建最小上下文对话。',
      savedNow: '已立即保存检查点。',
      started: '已开始保存。之后完成的不可逆动作会写入检查点。',
      pendingCleared: '确认已保存。',
      stillFrozen: '仍有待确认操作，安全闸门保持冻结。',
      gateOpened: '安全闸门已解除；已通知当前会话继续。',
      gateOpenedPaused: '安全闸门已解除；任务处于暂停，可稍后恢复。',
      noOpenCommand: '路径只作为文字显示，按钮不会打开文件、链接或启动任何程序。',
      footer: '只读写本插件数据目录里的检查点 JSON 与 Markdown；不保存完整对话、凭据，也不访问工作区外文件。',
      error: '操作失败',
      manualContinue: '本次确认已保存。若要继续任务，请回到原会话让助手接着做，或点击“继续上次任务”。',
      expand: '展开断点面板',
      collapse: '收起断点面板',
      collapsedHint: '点击展开',
    }

    function findMainSession(ctx) {
      try {
        const byId = ctx.sessions.list.getSnapshot().byId
        let session = Object.values(byId ?? {}).find(item => (item.retainedBy?.mainView ?? 0) > 0)
        const seen = new Set()
        while (session && (session.origin === 'subagent' || session.origin === 'side') && session.parentId && !seen.has(session.id)) {
          seen.add(session.id)
          session = byId[session.parentId]
        }
        return session?.id ?? null
      } catch {
        return null
      }
    }

    function decodeResult(result) {
      if (!result || result.kind === 'error') throw new Error(result?.text || 'command failed')
      const value = typeof result.text === 'string' ? result.text : ''
      const at = value.lastIndexOf(MARKER)
      if (at < 0) throw new Error(value || 'missing checkpoint response')
      const payload = JSON.parse(value.slice(at + MARKER.length).trim())
      if (!payload || payload.ok !== true) throw new Error(payload?.error?.message || text.error)
      return payload
    }

    function errorMessage(cause) {
      return cause instanceof Error ? cause.message : String(cause)
    }

    function statusLabel(value) {
      return value === 'active' ? text.active : value === 'paused' ? text.paused : value === 'complete' ? text.complete : value
    }

    function blockedLabel(reason) {
      if (reason === 'complete') return '任务已完成，无需恢复。'
      if (reason === 'active-here') return '原任务仍在当前 DSH 进程中运行。请先在原会话暂停，或等中断、DSH 重启后再恢复；不能另开一个会话同时执行。'
      if (reason === 'owner-alive') return '原任务所属进程仍在运行，不能同时在另一个会话恢复。'
      if (reason === 'owner-unknown') return '无法确认原任务所属进程是否已经退出，为安全起见暂不恢复。'
      return '现在不能恢复这个任务。'
    }

    function conversationReasonLabel(reason) {
      if (reason === 'blank') return text.reasonBlank
      if (reason === 'running') return text.reasonRunning
      if (reason === 'agent-unavailable') return text.reasonAgent
      if (reason === 'in-use') return text.reasonInUse
      return text.reasonUnavailable
    }

    function shortTime(value) {
      try {
        return new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      } catch {
        return value
      }
    }

    function errorCode(payload) {
      return payload?.error?.code
    }

    const divider = 'color-mix(in srgb, currentColor 14%, transparent)'
    const subtleBg = 'color-mix(in srgb, currentColor 7%, transparent)'
    const mono = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

    function buttonStyle(primary, disabled) {
      return {
        appearance: 'none',
        font: 'inherit',
        fontSize: 11,
        lineHeight: 1.35,
        color: 'inherit',
        background: primary ? 'color-mix(in srgb, currentColor 12%, transparent)' : 'transparent',
        border: `1px solid ${primary ? 'color-mix(in srgb, currentColor 45%, transparent)' : divider}`,
        borderRadius: 6,
        padding: '4px 8px',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        fontWeight: primary ? 600 : 400,
        maxWidth: '100%',
        overflowWrap: 'anywhere',
      }
    }

    function fieldStyle() {
      return {
        width: '100%',
        boxSizing: 'border-box',
        font: 'inherit',
        fontSize: 12,
        lineHeight: 1.45,
        color: 'inherit',
        background: 'transparent',
        border: `1px solid ${divider}`,
        borderRadius: 6,
        padding: '5px 7px',
        resize: 'vertical',
      }
    }

    const stack = { display: 'flex', flexDirection: 'column', gap: 7 }
    const wrap = { lineHeight: 1.45, overflowWrap: 'anywhere' }
    const muted = { fontSize: 10, lineHeight: 1.45, opacity: 0.65, overflowWrap: 'anywhere' }

    function EffectText({ effect }) {
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
        h('div', { style: { fontFamily: mono, fontSize: 10, opacity: 0.68 } },
          `${effect.id} · ${effect.toolName} · ${text.attempts} ${effect.attempts ?? 0} ${text.times}`),
        h('div', { style: wrap }, effect.description),
        effect.resultSummary ? h('div', { style: muted }, effect.resultSummary) : null,
      )
    }

    function Panel({ ctx }) {
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(false)
      const [loaded, setLoaded] = useState(false)
      const [summary, setSummary] = useState(null)
      const [tasks, setTasks] = useState([])
      const [scanErrors, setScanErrors] = useState([])
      const [message, setMessage] = useState('')
      const [error, setError] = useState('')
      const [view, setView] = useState('main')
      const [selected, setSelected] = useState(null)
      const [destination, setDestination] = useState('original')
      const [conversations, setConversations] = useState([])
      const [conversationLoading, setConversationLoading] = useState(false)
      const [conversationError, setConversationError] = useState('')
      const [conversationQuery, setConversationQuery] = useState('')
      const [selectedConversation, setSelectedConversation] = useState(null)
      const [repeatTarget, setRepeatTarget] = useState(null)
      const [collapsed, setCollapsed] = useState(true)
      const [showDone, setShowDone] = useState(false)
      const [goal, setGoal] = useState('')
      const [criteria, setCriteria] = useState('')
      const [steps, setSteps] = useState('')
      const [next, setNext] = useState('')
      const [assumptions, setAssumptions] = useState('')
      const sessionRef = useRef(null)
      const subscribe = useCallback(callback => ctx.sessions.list.subscribe(callback), [ctx])
      const anchorId = useSyncExternalStore(subscribe, () => findMainSession(ctx), () => null)
      sessionRef.current = anchorId

      const execute = useCallback(async (request, id = sessionRef.current) => {
        if (!id) throw new Error(text.noSession)
        const response = await ctx.remote.commands.execute(id, `/checkpoint ${JSON.stringify(request)}`, [])
        if (!response || response.ok === false) {
          throw new Error(response?.error?.message || 'command execution failed')
        }
        return decodeResult(response.value?.result ?? response.value)
      }, [ctx])

      const applyPayload = useCallback(payload => {
        if (Object.prototype.hasOwnProperty.call(payload, 'summary')) setSummary(payload.summary ?? null)
        if (Array.isArray(payload.tasks)) setTasks(payload.tasks)
        if (Array.isArray(payload.errors)) setScanErrors(payload.errors)
      }, [])

      const refresh = useCallback(async () => {
        if (!sessionRef.current) {
          setSummary(null)
          setTasks([])
          setScanErrors([])
          setLoaded(true)
          setError(text.noSession)
          return null
        }
        setLoading(true)
        setError('')
        try {
          const payload = await execute({ op: 'status' })
          applyPayload(payload)
          setLoaded(true)
          return payload
        } catch (cause) {
          setError(errorMessage(cause))
          return null
        } finally {
          setLoading(false)
        }
      }, [applyPayload, execute])

      useEffect(() => {
        if (anchorId) void refresh()
        else {
          setSummary(null)
          setTasks([])
          setScanErrors([])
          setLoaded(true)
          setError(text.noSession)
        }
      }, [anchorId, refresh])

      const persist = useCallback(async request => {
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const payload = await execute(request)
          applyPayload(payload)
          setLoaded(true)
          return payload
        } catch (cause) {
          setError(errorMessage(cause))
          return null
        } finally {
          setBusy(false)
        }
      }, [applyPayload, execute])

      const startTask = async () => {
        const goalValue = goal.trim()
        const criteriaLines = criteria.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        const stepLines = steps.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        const nextValue = next.trim()
        const assumptionLines = assumptions.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
        if (!goalValue) { setError(text.validationGoal); return }
        if (criteriaLines.length === 0) { setError(text.validationCriteria); return }
        if (stepLines.length === 0) { setError(text.validationSteps); return }
        if (!nextValue) { setError(text.validationNext); return }
        const input = {
          goal: goalValue,
          successCriteria: criteriaLines,
          steps: stepLines.map((title, index) => ({ title, status: index === 0 ? 'in_progress' : 'todo' })),
          nextStep: nextValue,
        }
        if (assumptionLines.length > 0) input.assumptions = assumptionLines
        const payload = await persist({ op: 'start', input })
        if (!payload) return
        setView('main')
        setGoal('')
        setCriteria('')
        setSteps('')
        setNext('')
        setAssumptions('')
        setMessage(text.started)
        await refresh()
      }

      const saveNow = async () => {
        if (!summary) return
        const payload = await persist({ op: 'save', taskId: summary.taskId })
        if (payload) setMessage(`${text.savedNow}（修订 ${payload.revision}，${shortTime(payload.savedAt ?? payload.summary.updatedAt)}）`)
      }

      const pauseTask = async () => {
        if (!summary) return
        const payload = await persist({ op: 'pause', taskId: summary.taskId })
        if (payload) setMessage(text.pausedNote)
        await refresh()
      }

      const confirmEffect = async (effectId, decision) => {
        if (!summary) return
        const payload = await persist({ op: 'confirm', taskId: summary.taskId, effectId, decision })
        if (!payload) return
        setMessage(payload.frozen ? text.stillFrozen : (payload.continuation?.queued ? text.gateOpened : text.gateOpenedPaused))
        await refresh()
      }

      const allowRepeat = async () => {
        if (!summary || !repeatTarget) return
        const payload = await persist({ op: 'allow-repeat', taskId: summary.taskId, effectId: repeatTarget.id })
        if (!payload) return
        setRepeatTarget(null)
        setView('main')
        setMessage(payload.frozen
          ? text.repeatWarning
          : payload.continuation?.queued
            ? '已登记一次例外，并通知当前会话继续；只有完全相同参数的同一动作可以使用一次。'
            : text.manualContinue)
        await refresh()
      }

      const loadConversations = useCallback(async task => {
        if (!task?.taskId) return []
        setConversationLoading(true)
        setConversationError('')
        try {
          const payload = await execute({ op: 'conversations', taskId: task.taskId, anchorSessionId: anchorId })
          const items = Array.isArray(payload.conversations) ? payload.conversations : []
          setConversations(items)
          return items
        } catch (cause) {
          setConversations([])
          setConversationError(errorMessage(cause))
          return []
        } finally {
          setConversationLoading(false)
        }
      }, [anchorId, execute])

      const showConversationPicker = () => {
        setConversationQuery('')
        setError('')
        setMessage('')
        setView('conversation-picker')
      }

      const showResumeConfirm = async task => {
        setSelected(task)
        setDestination(task.activeSessionId ? 'original' : 'new')
        setSelectedConversation(null)
        setConversations([])
        setConversationQuery('')
        setConversationError('')
        setError('')
        setMessage('')
        setView('resume-confirm')
        await loadConversations(task)
      }

      const showResumeList = async () => {
        setError('')
        setMessage('')
        setScanErrors([])
        setSelected(null)
        setSelectedConversation(null)
        setConversations([])
        setConversationQuery('')
        setConversationError('')
        setView('resume-list')
        await refresh()
      }

      const resumeSelected = async () => {
        if (!selected) return
        const chosen = selected.activeSessionId
          ? (['original', 'current', 'new', 'selected'].includes(destination) ? destination : 'original')
          : 'new'
        if (chosen === 'selected' && !selectedConversation) {
          setError(text.conversationRequired)
          return
        }
        const request = { op: 'resume', taskId: selected.taskId, destination: chosen }
        if (chosen === 'selected') request.targetSessionId = selectedConversation.sessionId
        const payload = await persist(request)
        if (!payload) return
        if (!payload.ok) {
          setError(payload.error?.message || text.error)
          return
        }
        setView('main')
        setSelected(null)
        setSelectedConversation(null)
        setConversations([])
        setMessage(payload.frozen ? text.resumeFrozen : text.resumeSuccess)
        if (payload.sessionId && payload.sessionId !== sessionRef.current) ctx.uiWorkspace.openSession(payload.sessionId)
        else await refresh()
      }

      const pending = summary?.sideEffects ?? []
      const doneEffects = summary?.completedEffects ?? []
      const titleStyle = { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, fontSize: 12 }
      const dotColor = summary?.frozen ? '#d97706' : summary?.status === 'complete' ? '#15803d' : summary?.status === 'paused' ? '#a1a1aa' : '#0d9488'

      function effectsBlock() {
        if (!summary) return null
        if (pending.length === 0 && doneEffects.length === 0) return null
        return h('div', { style: stack },
          pending.length > 0 ? h('div', { style: stack },
            h('div', { style: { fontSize: 11, fontWeight: 600 } }, `${text.pending} (${pending.length})`),
            pending.map(effect => h('div', {
              key: effect.id,
              style: { border: `1px solid ${divider}`, borderRadius: 6, padding: '6px', display: 'flex', flexDirection: 'column', gap: 5 },
            },
            h(EffectText, { effect }),
            effect.status === 'uncertain' ? h('div', { style: stack },
              h('div', { style: muted }, text.awaitingDecision),
              h('button', { type: 'button', disabled: busy || loading, onClick: () => void confirmEffect(effect.id, 'done'), style: buttonStyle(true, busy || loading) }, text.markDone),
              h('button', { type: 'button', disabled: busy || loading, onClick: () => void confirmEffect(effect.id, 'retry'), style: buttonStyle(false, busy || loading) }, text.retry),
              h('button', { type: 'button', disabled: busy || loading, onClick: () => void confirmEffect(effect.id, 'not_done'), style: buttonStyle(false, busy || loading) }, text.notDone),
            ) : effect.status === 'approved_retry' ? h('div', { style: muted }, text.approvedRetry)
              : effect.status === 'in_flight' ? h('div', { style: muted }, text.inFlight)
                : null,
          )),
          ) : null,
          doneEffects.length > 0 ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
            h('button', {
              type: 'button', disabled: busy,
              onClick: () => setShowDone(value => !value),
              style: { ...buttonStyle(false, busy), alignSelf: 'flex-start' },
            }, `${showDone ? '收起' : '查看'}${text.completed} (${doneEffects.length})`),
            showDone ? doneEffects.map(effect => h('div', {
              key: effect.id,
              style: { border: `1px solid ${divider}`, borderRadius: 6, padding: '6px', display: 'flex', flexDirection: 'column', gap: 5 },
            },
            h(EffectText, { effect }),
            h('button', {
              type: 'button', disabled: busy || loading,
              onClick: () => { setRepeatTarget(effect); setView('repeat-confirm'); setError(''); setMessage('') },
              style: buttonStyle(false, busy || loading),
            }, text.allowRepeat),
            effect.repeatApproval ? h('div', { style: muted }, `此前已批准过一次例外：${shortTime(effect.repeatApproval.approvedAt)}`) : null,
            )) : null,
          ) : null,
        )
      }

      function pathBlock() {
        if (!summary?.checkpointPath) return null
        return h('div', { style: stack },
          h('div', { style: { fontSize: 11, fontWeight: 600 } }, text.path),
          h('div', { style: muted }, text.pathValue),
          h('div', { style: { fontFamily: mono, fontSize: 10, lineHeight: 1.45, overflowWrap: 'anywhere', userSelect: 'text' } }, summary.checkpointPath),
          summary.markdownPath ? h('div', { style: { fontFamily: mono, fontSize: 10, lineHeight: 1.45, overflowWrap: 'anywhere', userSelect: 'text' } }, summary.markdownPath) : null,
          h('div', { style: muted }, text.noOpenCommand),
        )
      }

      function mainCard() {
        if (!sessionRef.current) return h('div', { style: wrap }, text.noSession)
        if (!loaded && loading) return h('div', { style: muted }, text.loading)
        if (!summary) {
          return h('div', { style: stack },
            h('div', { style: wrap }, text.noCheckpoint),
            h('button', { type: 'button', disabled: busy || loading, onClick: () => { setView('form'); setError(''); setMessage('') }, style: buttonStyle(true, busy || loading) }, text.start),
            h('button', { type: 'button', disabled: busy || loading, onClick: () => void showResumeList(), style: buttonStyle(false, busy || loading) }, text.resume),
          )
        }
        const doneCount = summary.steps.filter(step => step.status === 'done').length
        return h('div', { style: stack },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10, lineHeight: 1.4, padding: '1px 6px', borderRadius: 999, border: `1px solid ${divider}`, background: subtleBg } }, statusLabel(summary.status)),
            h('span', { style: muted }, `${text.progress} ${doneCount}/${summary.steps.length} ${text.stepsUnit} · r${summary.revision} · ${shortTime(summary.updatedAt)}`),
          ),
          h('div', { style: wrap }, h('span', { style: { opacity: 0.6, marginRight: 4 } }, `${text.goal}:`), summary.goal.statement),
          summary.status !== 'complete' ? h('div', { style: wrap },
            h('span', { style: { opacity: 0.6, marginRight: 4 } }, `${text.next}:`), summary.nextStep.action,
          ) : null,
          summary.frozen ? h('div', { role: 'status', style: { padding: '5px 7px', borderRadius: 6, lineHeight: 1.45, background: 'color-mix(in srgb, #d97706 13%, transparent)', border: '1px solid color-mix(in srgb, #d97706 36%, transparent)' } }, text.frozen) : null,
          effectsBlock(),
          pathBlock(),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            summary.status === 'active' ? h('button', { type: 'button', disabled: busy || loading, onClick: () => void saveNow(), style: buttonStyle(true, busy || loading) }, text.saveNow) : null,
            h('button', { type: 'button', disabled: busy || loading, onClick: () => void showResumeList(), style: buttonStyle(false, busy || loading) }, text.resume),
            summary.status === 'active' ? h('button', { type: 'button', disabled: busy || loading, onClick: () => void pauseTask(), style: buttonStyle(false, busy || loading) }, text.pause) : null,
            summary.status === 'complete' ? h('button', { type: 'button', disabled: busy || loading, onClick: () => { setView('form'); setError(''); setMessage('') }, style: buttonStyle(false, busy || loading) }, text.startAnother) : null,
            h('button', { type: 'button', disabled: busy || loading, onClick: () => void refresh(), style: buttonStyle(false, busy || loading) }, loading ? text.loading : text.refresh),
          ),
          summary.status !== 'complete' && !summary.canResume ? h('div', { style: muted }, blockedLabel(summary.resumeBlockedReason)) : null,
        )
      }

      function resumeList() {
        return h('div', { style: stack },
          h('div', { style: { fontWeight: 600 } }, text.resumeListTitle),
          tasks.length === 0 ? h('div', { style: wrap }, text.resumeListEmpty) : tasks.map(task => {
            const doneCount = task.steps.filter(step => step.status === 'done').length
            return h('div', { key: task.taskId, style: { border: `1px solid ${divider}`, borderRadius: 6, padding: '6px', display: 'flex', flexDirection: 'column', gap: 4 } },
              h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' } },
                h('span', { style: { fontWeight: 600, fontSize: 11 } }, statusLabel(task.status)),
                h('span', { style: muted }, `${shortTime(task.updatedAt)} · ${doneCount}/${task.steps.length}`),
              ),
              h('div', { style: wrap }, task.goal.statement),
              task.status !== 'complete' ? h('div', { style: wrap }, `${text.next}：${task.nextStep.action}`) : null,
              task.frozen || task.pendingCount > 0 ? h('div', { style: muted }, `${text.pending}: ${task.pendingCount}。恢复后仍需确认。`) : null,
              !task.canResume ? h('div', { style: muted }, blockedLabel(task.resumeBlockedReason)) : null,
              h('button', { type: 'button', disabled: busy || loading || !task.canResume, onClick: () => void showResumeConfirm(task), style: buttonStyle(true, busy || loading || !task.canResume) }, task.canResume ? text.choose : text.resumeUnavailable),
            )
          }),
          h('button', { type: 'button', disabled: busy || loading, onClick: () => { setView('main'); setError('') }, style: buttonStyle(false, busy || loading) }, text.back),
        )
      }

      function conversationPicker() {
        const query = conversationQuery.trim().toLowerCase()
        const filtered = conversations.filter(item => !query
          || item.title.toLowerCase().includes(query)
          || (item.cwd || '').toLowerCase().includes(query))
        return h('div', { style: stack },
          h('div', { style: { fontWeight: 600 } }, text.conversationPickerTitle),
          selected ? h('div', { style: wrap }, `${text.goal}：${selected.goal.statement}`) : null,
          h('input', {
            type: 'search',
            value: conversationQuery,
            placeholder: text.conversationSearch,
            'aria-label': text.conversationSearch,
            onChange: event => setConversationQuery(event.target.value),
            style: fieldStyle(),
            disabled: busy,
          }),
          conversationError ? h('div', { role: 'alert', style: { color: '#dc2626', lineHeight: 1.45, overflowWrap: 'anywhere' } }, `${text.conversationLoadFailed}：${conversationError}`) : null,
          conversationLoading ? h('div', { style: muted }, text.conversationLoading) : null,
          !conversationLoading && filtered.length === 0 ? h('div', { style: wrap }, conversations.length === 0 ? text.conversationEmpty : text.conversationNoMatch) : null,
          filtered.map(item => {
            const disabled = busy || !item.available
            const badges = [item.isBound ? text.badgeBound : null, item.isCurrent ? text.badgeCurrent : null, item.updatedAt ? shortTime(item.updatedAt) : null].filter(Boolean).join(' · ')
            return h('button', {
              key: item.sessionId,
              type: 'button',
              disabled,
              'aria-disabled': disabled,
              onClick: () => {
                if (disabled) return
                setSelectedConversation(item)
                setDestination('selected')
                setError('')
                setMessage('')
                setView('resume-confirm')
              },
              style: { ...buttonStyle(false, disabled), display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left', width: '100%' },
            },
            h('span', { style: { fontWeight: 600 } }, item.title),
            badges ? h('span', { style: muted }, badges) : null,
            item.cwd ? h('span', { style: muted }, `${text.conversationCwd}：${item.cwd}`) : null,
            item.unavailableReason ? h('span', { style: muted }, conversationReasonLabel(item.unavailableReason)) : null,
            )
          }),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            h('button', { type: 'button', disabled: busy || loading, onClick: () => { setView('resume-confirm'); setError('') }, style: buttonStyle(false, busy || loading) }, text.back),
            selected ? h('button', { type: 'button', disabled: busy || loading, onClick: () => void loadConversations(selected), style: buttonStyle(false, busy || loading) }, text.conversationRefresh) : null,
          ),
        )
      }

      function resumeConfirm() {
        if (!selected) return h('div', { style: stack }, h('div', { style: wrap }, text.resumeNoLonger),
          h('button', { type: 'button', onClick: () => setView('resume-list'), style: buttonStyle(false, false) }, text.back))
        const originalId = selected.activeSessionId
        const sameConversation = Boolean(originalId) && originalId === anchorId
        const bound = conversations.find(item => item.sessionId === originalId)
        const boundTitle = bound ? bound.title : (conversationLoading ? text.boundTitleLoading : text.unknownConversation)
        const chosen = destination === 'selected' ? selectedConversation : null
        const cwdWarning = Boolean(destination === 'selected' && chosen?.cwd && selected.cwd && chosen.cwd !== selected.cwd)
        const choices = []
        if (originalId) choices.push({ value: 'original', label: sameConversation ? text.destinationOriginalSame : text.destinationOriginal, hint: text.destinationOriginalHint })
        if (!sameConversation) choices.push({ value: 'current', label: text.destinationCurrent, hint: text.destinationCurrentHint })
        choices.push({ value: 'new', label: text.destinationNew, hint: text.destinationNewHint })
        return h('div', { style: stack },
          h('div', { style: { fontWeight: 600 } }, text.resumeConfirmTitle),
          h('div', { style: wrap }, selected.goal.statement),
          h('div', { style: wrap }, `${text.next}：${selected.nextStep.action}`),
          originalId ? h('div', { style: wrap }, `${text.boundConversation}：${boundTitle}`) : null,
          destination === 'selected' && chosen ? h('div', { style: wrap }, `${text.selectedConversation}：${chosen.title}`) : null,
          selected.frozen || selected.pendingCount > 0 ? h('div', { style: { padding: '5px 7px', borderRadius: 6, lineHeight: 1.45, background: 'color-mix(in srgb, #d97706 13%, transparent)', border: '1px solid color-mix(in srgb, #d97706 36%, transparent)' } }, `仍有 ${selected.pendingCount} 项待确认；恢复后安全闸门保持冻结。`) : null,
          h('div', { style: wrap }, text.resumeExplain),
          h('div', { style: stack },
            h('div', { style: { fontWeight: 600 } }, text.resumeDestinationTitle),
            choices.map(choice => h('button', {
              key: choice.value,
              type: 'button',
              disabled: busy || loading,
              'aria-pressed': destination === choice.value,
              onClick: () => { setDestination(choice.value); setSelectedConversation(null); setError('') },
              style: { ...buttonStyle(destination === choice.value, busy || loading), display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left', width: '100%' },
            },
            h('span', { style: { fontWeight: 600 } }, `${destination === choice.value ? '● ' : '○ '}${choice.label}`),
            h('span', { style: muted }, choice.hint),
            )),
            h('button', { type: 'button', disabled: busy || loading, onClick: showConversationPicker, style: buttonStyle(destination === 'selected', busy || loading) }, text.chooseConversation),
          ),
          cwdWarning ? h('div', { style: { padding: '5px 7px', borderRadius: 6, lineHeight: 1.45, background: 'color-mix(in srgb, #d97706 13%, transparent)', border: '1px solid color-mix(in srgb, #d97706 36%, transparent)' } }, text.conversationCwdWarning) : null,
          !selected.canResume ? h('div', { style: muted }, blockedLabel(selected.resumeBlockedReason)) : null,
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            h('button', { type: 'button', disabled: busy || loading || !selected.canResume, onClick: () => void resumeSelected(), style: buttonStyle(true, busy || loading || !selected.canResume) }, text.confirmResume),
            h('button', { type: 'button', disabled: busy || loading, onClick: () => { setView('resume-list'); setError('') }, style: buttonStyle(false, busy || loading) }, text.back),
          ),
        )
      }

      function repeatConfirm() {
        return h('div', { style: stack },
          h('div', { style: { fontWeight: 600 } }, text.repeatTitle),
          repeatTarget ? h('div', { style: wrap }, repeatTarget.description) : null,
          h('div', { style: wrap }, text.repeatExplain),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            h('button', { type: 'button', disabled: busy || loading, onClick: () => void allowRepeat(), style: buttonStyle(true, busy || loading) }, text.repeatConfirm),
            h('button', { type: 'button', disabled: busy || loading, onClick: () => { setRepeatTarget(null); setView('main'); setMessage(text.repeatCancelled); setError('') }, style: buttonStyle(false, busy || loading) }, text.cancel),
          ),
        )
      }

      function startForm() {
        return h('div', { style: stack },
          h('div', { style: { fontWeight: 600 } }, text.startTitle),
          h('label', { style: stack }, h('span', { style: muted }, text.goalLabel),
            h('textarea', { rows: 2, value: goal, onChange: event => setGoal(event.target.value), style: fieldStyle(), disabled: busy })),
          h('label', { style: stack }, h('span', { style: muted }, text.criteriaLabel),
            h('textarea', { rows: 2, value: criteria, onChange: event => setCriteria(event.target.value), style: fieldStyle(), disabled: busy })),
          h('label', { style: stack }, h('span', { style: muted }, text.stepsLabel),
            h('textarea', { rows: 3, value: steps, onChange: event => setSteps(event.target.value), style: fieldStyle(), disabled: busy })),
          h('label', { style: stack }, h('span', { style: muted }, text.nextLabel),
            h('textarea', { rows: 2, value: next, onChange: event => setNext(event.target.value), style: fieldStyle(), disabled: busy })),
          h('label', { style: stack }, h('span', { style: muted }, text.assumptionsLabel),
            h('textarea', { rows: 2, value: assumptions, onChange: event => setAssumptions(event.target.value), style: fieldStyle(), disabled: busy })),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } },
            h('button', { type: 'button', disabled: busy, onClick: () => void startTask(), style: buttonStyle(true, busy) }, text.start),
            h('button', { type: 'button', disabled: busy, onClick: () => { setView('main'); setError('') }, style: buttonStyle(false, busy) }, text.cancel),
          ),
        )
      }

      const doneCount = summary ? summary.steps.filter(step => step.status === 'done').length : 0
      const summaryBit = summary ? `${statusLabel(summary.status)} · ${doneCount}/${summary.steps.length}` : ''
      const headerButton = h('button', {
        type: 'button',
        'aria-expanded': !collapsed,
        title: collapsed ? text.expand : text.collapse,
        onClick: () => setCollapsed(value => !value),
        style: { ...titleStyle, width: '100%', appearance: 'none', border: 'none', padding: 0, background: 'transparent', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' },
      },
      h('span', { 'aria-hidden': true, style: { width: 7, height: 7, borderRadius: '50%', background: dotColor, display: 'inline-block', flex: '0 0 auto' } }),
      h('span', null, text.title),
      summaryBit ? h('span', { style: { ...muted, marginLeft: 'auto', whiteSpace: 'nowrap' } }, summaryBit) : null,
      h('span', { 'aria-hidden': true, style: { opacity: 0.7, fontSize: 11 } }, collapsed ? '▸' : '▾'),
      )
      const body = h('div', {
        id: 'long-task-checkpoint-body',
        style: { marginTop: 7, maxHeight: '52vh', overflowY: 'auto', overscrollBehavior: 'contain', paddingRight: 2, display: 'flex', flexDirection: 'column', gap: 7 },
      },
      error ? h('div', { role: 'alert', style: { color: '#dc2626', lineHeight: 1.45, overflowWrap: 'anywhere', marginBottom: 6 } }, `${text.error}：${error}`) : null,
      message ? h('div', { role: 'status', style: { opacity: 0.85, lineHeight: 1.45, overflowWrap: 'anywhere', marginBottom: 6 } }, message) : null,
      scanErrors.map(item => h('div', { key: item.taskId, role: 'alert', style: { ...muted, color: '#dc2626', marginBottom: 6 } }, `无法读取检查点 ${item.taskId}：${item.message}`)),
      view === 'form' ? startForm() : view === 'resume-list' ? resumeList() : view === 'resume-confirm' ? resumeConfirm() : view === 'conversation-picker' ? conversationPicker() : view === 'repeat-confirm' ? repeatConfirm() : mainCard(),
      h('div', { style: { ...muted, opacity: 0.52, marginTop: 7 } }, text.footer),
      )
      return h('div', {
        style: { width: '100%', boxSizing: 'border-box', borderTop: `1px solid ${divider}`, padding: '8px 8px 6px', fontSize: 12, color: 'inherit' },
      }, headerButton, collapsed ? null : body)
    }

    return {
      inject: ['slots', 'sessions', 'remote', 'remote.commands', 'uiWorkspace'],
      apply(ctx) {
        const ConnectedPanel = () => h(Panel, { ctx })
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'long-task-checkpoint',
          order: 5,
          label: '长任务断点保存',
        }, ConnectedPanel))
      },
    }
  },
})

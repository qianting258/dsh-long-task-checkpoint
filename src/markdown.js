import { statusCounts } from './model.js'

const TASK_STATUS_LABEL = {
  active: '进行中',
  paused: '已暂停',
  complete: '已完成',
}

const STEP_STATUS_LABEL = {
  done: '已完成',
  in_progress: '进行中',
  todo: '未开始',
  blocked: '受阻',
}

const EFFECT_STATUS_LABEL = {
  declared: '已登记（尚未执行）',
  in_flight: '执行中',
  done: '已完成（不得重复）',
  uncertain: '待确认（不得重试）',
  approved_retry: '用户已批准重试一次（尚未执行）',
  cancelled: '未执行/已取消',
}

function oneLine(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').trim()
}

function code(value) {
  return `\`${oneLine(value).replace(/`/g, "'")}\``
}

export function renderCheckpointMarkdown(state) {
  const counts = statusCounts(state)
  const lines = []
  lines.push(`# 长任务检查点：${oneLine(state.taskId)}`)
  lines.push('')
  lines.push(`- 状态：**${TASK_STATUS_LABEL[state.status] ?? state.status}**`)
  lines.push(`- 修订：${state.revision}`)
  lines.push(`- 最后保存：${state.updatedAt}`)
  lines.push(`- 进度：${counts.done} 已完成 / ${counts.in_progress} 进行中 / ${counts.todo} 未开始 / ${counts.blocked} 受阻`)
  lines.push(`- 安全闸门：${state.runtime.frozen ? '**已冻结（仍有待确认副作用）**' : '未冻结'}`)
  lines.push('')
  lines.push('## 目标与完成标准')
  lines.push('')
  lines.push(oneLine(state.goal.statement))
  lines.push('')
  for (const item of state.goal.successCriteria) lines.push(`- ${oneLine(item)}`)
  lines.push('')
  lines.push('## 步骤')
  lines.push('')
  for (const step of state.steps) {
    const marker = step.status === 'done' ? 'x' : ' '
    const evidence = step.evidence ? ` — 证据：${oneLine(step.evidence)}` : ''
    lines.push(`- [${marker}] ${code(step.id)} **${oneLine(step.title)}**（${STEP_STATUS_LABEL[step.status] ?? step.status}）${evidence}`)
  }
  lines.push('')
  lines.push('## 已执行的副作用及其结果')
  lines.push('')
  if (state.sideEffects.length === 0) {
    lines.push('（尚未记录副作用）')
  } else {
    for (const effect of state.sideEffects) {
      lines.push(`- ${code(effect.id)} **${EFFECT_STATUS_LABEL[effect.status] ?? effect.status}** — ${oneLine(effect.description)}`)
      lines.push(`  - 尝试次数：${effect.attempts}；结果：${oneLine(effect.resultSummary) || '（暂无）'}`)
      lines.push(`  - 参数指纹：${code(effect.argsDigest.slice(0, 16))}…${effect.stepId ? `；关联步骤：${code(effect.stepId)}` : ''}`)
      if (effect.confirmedBy) lines.push(`  - 用户确认：${effect.confirmedBy}，${effect.confirmedAt ?? ''}`)
      if (effect.repeatApproval) {
        lines.push(`  - 一次性重复批准：${effect.repeatApproval.approvedBy}，${effect.repeatApproval.approvedAt ?? ''}；批准前已尝试 ${effect.repeatApproval.previousAttempts} 次；当时结果：${oneLine(effect.repeatApproval.previousResultSummary)}`)
      }
    }
  }
  lines.push('')
  lines.push('## 关键决策与已排除的路径')
  lines.push('')
  if (state.decisions.length === 0) {
    lines.push('（暂无记录）')
  } else {
    for (const item of state.decisions) {
      lines.push(`- ${code(item.id)} **${oneLine(item.decision)}** — 原因：${oneLine(item.rationale)}`)
      if (item.rejected.length > 0) lines.push(`  - 已排除：${item.rejected.map(oneLine).join('；')}`)
    }
  }
  lines.push('')
  lines.push('## 已知未知项')
  lines.push('')
  if (state.unknowns.length === 0) {
    lines.push('（暂无记录）')
  } else {
    for (const item of state.unknowns) {
      lines.push(`- ${item.resolved ? '[x]' : '[ ]'} ${code(item.id)} ${oneLine(item.text)}${item.resolved ? '（已解决）' : ''}`)
    }
  }
  lines.push('')
  lines.push('## 最小下一步')
  lines.push('')
  if (state.status === 'complete') {
    lines.push('无（任务已完成，不要继续执行）。')
  } else {
    lines.push(oneLine(state.nextStep.action))
    if (state.nextStep.stepId) lines.push('')
    if (state.nextStep.stepId) lines.push(`- 对应步骤：${code(state.nextStep.stepId)}`)
    if (state.nextStep.why) lines.push(`- 原因：${oneLine(state.nextStep.why)}`)
  }
  lines.push('')
  lines.push('## 环境假设')
  lines.push('')
  lines.push(`- 工作目录：${state.environment.cwd ? code(state.environment.cwd) : '（未记录）'}`)
  lines.push(`- Agent preset：${state.environment.agentPreset ? code(state.environment.agentPreset) : '（默认）'}`)
  lines.push(`- 平台：${code(state.environment.platform ?? '未记录')}`)
  for (const item of state.assumptions) {
    lines.push(`- ${code(item.id)} ${oneLine(item.text)}（${item.status}）`)
  }
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('本文件由检查点 JSON 生成。恢复时以 JSON 为准；不要将旧对话、凭据或原始工具输出写入检查点。')
  lines.push('')
  return lines.join('\n')
}

export function buildResumePrompt(state) {
  const lines = []
  lines.push(`你正在恢复长任务 ${state.taskId}。下面是最新的结构化检查点（修订 ${state.revision}），它是当前任务状态的权威来源；即使正在原对话中继续，也以这份检查点和用户当前指令为准，不要把旧会话里已取消或过时的计划当成当前指令。`)
  lines.push('请直接从“最小下一步”继续，不要重做已完成步骤。')
  lines.push('')
  lines.push('恢复规则（必须全部遵守）：')
  lines.push('1. 先核对检查点；已完成且标为“已完成（不得重复）”的副作用绝不能再次执行。只有用户通过侧栏明确批准“允许再做一次”的 pending 项可重试一次。')
  lines.push('2. 标为“待确认”的副作用绝不能猜测或重试；先向用户说明其 id、描述和结果未知，等待用户通过侧栏或 /checkpoint confirm <id> done|not_done|retry 确认。')
  lines.push('3. 若安全闸门为冻结，不要调用任何可能产生副作用的工具；只做只读检查或向用户询问。')
  lines.push('4. 任何可能有副作用的工具，在调用前必须先调用 checkpoint_declare，toolName 和 arguments 必须与实际调用完全相同；未登记会被拒绝。登记成功后不得再次调用同一动作。PTC 模式下，程序内的副作用工具绑定仍须先用 tools.checkpoint_declare 登记；外层 run_code / cua_run_code 等程序入口由插件自动登记。')
  lines.push('5. 只做“最小下一步”；完成后用 checkpoint_update 更新步骤、证据和新的最小下一步。')
  lines.push('6. 不读取工作区外文件或任何凭据，不操作 GUI、不截屏、不执行 open 命令。')
  lines.push('')
  lines.push('===== 检查点开始 =====')
  lines.push(renderCheckpointMarkdown(state).trim())
  lines.push('===== 检查点结束 =====')
  lines.push('')
  return lines.join('\n')
}

export function buildContinuePrompt(state) {
  const lines = []
  lines.push(`用户已经确认检查点 ${state.taskId}（修订 ${state.revision}）中的待确认项，安全闸门已解除。`)
  lines.push(`继续时只执行最小下一步：${oneLine(state.nextStep.action)}`)
  lines.push('不要重复任何已完成的副作用，也不要重做已完成步骤。任何可能有副作用的工具仍须先 checkpoint_declare 再调用；PTC 程序内的绑定用 tools.checkpoint_declare 登记。执行后及时更新检查点。')
  lines.push('')
  return lines.join('\n')
}

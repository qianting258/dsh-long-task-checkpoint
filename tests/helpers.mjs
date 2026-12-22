import { promises as fs } from 'node:fs'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export async function makeTemp(prefix) {
  return await fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

export function startInput(overrides = {}) {
  return {
    goal: '交付一个可恢复的长任务',
    successCriteria: ['检查点包含所需字段', '恢复后不重复已完成副作用'],
    steps: [
      { title: '准备工作目录', status: 'done', evidence: '目录已确认' },
      { title: '发送通知', status: 'in_progress' },
      { title: '生成报告', status: 'todo' },
    ],
    nextStep: { stepId: 's2', action: '发送一次通知并核对回执', why: '这是下一个有副作用的步骤' },
    decisions: [{ decision: '不导入旧对话', rationale: '降低上下文并避免重复执行', rejected: ['复制全部旧历史'] }],
    unknowns: ['通知服务是否可达'],
    assumptions: ['工作目录保持不变'],
    ...overrides,
  }
}

export function session(id = 's1', extra = {}) {
  return {
    sessionId: id,
    cwd: '/tmp/checkpoint-test-workspace',
    agentPreset: 'standard',
    platform: 'darwin',
    ...extra,
  }
}

export function execFor(name, args, sessionId = 's1', callId = 'call-1') {
  return {
    name,
    arguments: args,
    callId,
    agent: { session: { id: sessionId, header: { cwd: '/tmp/checkpoint-test-workspace', agentPreset: 'standard' } } },
  }
}

export function okResult(value = { ok: true }) {
  return { isError: false, value }
}

export function errorResult(code = 'E_TEST') {
  return { isError: true, error: { code } }
}

export function silentLogger() {
  return { warn() {}, info() {}, error() {} }
}

let cachedDeadPid

/** Get a real PID that has exited, so tests model a process crash without signals to ourselves. */
export function deadPid() {
  if (cachedDeadPid) return cachedDeadPid
  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
  if (child.status !== 0) throw new Error(`could not obtain a test pid: ${child.stderr || child.error?.message || 'unknown error'}`)
  const pid = Number(child.stdout)
  try {
    process.kill(pid, 0)
    throw new Error(`test child pid ${pid} is still alive`)
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error
  }
  cachedDeadPid = pid
  return pid
}

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { CheckpointError, validateState } from './model.js'
import { renderCheckpointMarkdown } from './markdown.js'

const TASK_ID_PATTERN = /^t-[a-z0-9]+-[a-f0-9]{8}$/
const TASK_FILES = new Set(['checkpoint.json', 'checkpoint.md', 'previous.json', 'previous.md', 'resume.lock'])
const MAX_JSON_BYTES = 2 * 1024 * 1024
const MAX_MARKDOWN_BYTES = 4 * 1024 * 1024
const NOFOLLOW = typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0

function unsafe(message) {
  throw new CheckpointError('UNSAFE_PATH', message)
}

function corrupt(message) {
  throw new CheckpointError('CORRUPT', message)
}

function pidDefinitelyDead(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error?.code === 'ESRCH'
  }
}

export class CheckpointStore {
  constructor(root) {
    if (typeof root !== 'string' || !path.isAbsolute(root)) {
      throw new CheckpointError('INVALID_ROOT', 'checkpoint 根目录必须是绝对路径')
    }
    this.root = path.resolve(root)
    this.rootReal = null
    this.queues = new Map()
  }

  async #ensureRoot() {
    if (this.rootReal) return this.rootReal
    try {
      await fs.lstat(this.root)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    }
    const stat = await fs.lstat(this.root)
    if (stat.isSymbolicLink() || !stat.isDirectory()) unsafe('checkpoint 根目录必须是普通目录，不能是符号链接')
    this.rootReal = await fs.realpath(this.root)
    return this.rootReal
  }

  #assertName(name) {
    if (!TASK_FILES.has(name)) unsafe(`不允许读写的文件名：${String(name)}`)
  }

  async #taskDir(taskId, { create = false } = {}) {
    if (typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
      throw new CheckpointError('INVALID_TASK_ID', 'taskId 格式无效')
    }
    const root = await this.#ensureRoot()
    const dir = path.join(root, taskId)
    let stat
    try {
      stat = await fs.lstat(dir)
    } catch (error) {
      if (error?.code !== 'ENOENT' || !create) {
        if (error?.code === 'ENOENT') throw new CheckpointError('NOT_FOUND', `检查点不存在：${taskId}`)
        throw error
      }
      await fs.mkdir(dir, { mode: 0o700 })
      stat = await fs.lstat(dir)
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) unsafe('检查点目录必须是普通目录，不能是符号链接')
    const real = await fs.realpath(dir)
    if (path.dirname(real) !== root || path.basename(real) !== taskId) {
      unsafe('检查点目录解析到了工作目录之外')
    }
    return real
  }

  async #assertFile(dir, name) {
    this.#assertName(name)
    const file = path.join(dir, name)
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink() || !stat.isFile()) unsafe(`拒绝访问非普通文件：${name}`)
    if (stat.size > (name.endsWith('.json') ? MAX_JSON_BYTES : MAX_MARKDOWN_BYTES)) {
      throw new CheckpointError('TOO_LARGE', `${name} 超过允许大小`)
    }
    return file
  }

  async #readRaw(dir, name, { optional = false } = {}) {
    let file
    try {
      file = await this.#assertFile(dir, name)
    } catch (error) {
      if (optional && error?.code === 'ENOENT') return null
      throw error
    }
    const handle = await fs.open(file, fs.constants.O_RDONLY | NOFOLLOW)
    try {
      const stat = await handle.stat()
      if (!stat.isFile()) unsafe(`拒绝访问非普通文件：${name}`)
      const limit = name.endsWith('.json') ? MAX_JSON_BYTES : MAX_MARKDOWN_BYTES
      if (stat.size > limit) throw new CheckpointError('TOO_LARGE', `${name} 超过允许大小`)
      return await handle.readFile('utf8')
    } finally {
      await handle.close()
    }
  }

  async #atomicWrite(dir, name, content) {
    this.#assertName(name)
    const target = path.join(dir, name)
    try {
      const stat = await fs.lstat(target)
      if (stat.isSymbolicLink() || !stat.isFile()) unsafe(`拒绝覆盖非普通文件：${name}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    const temp = path.join(dir, `.tmp-${name}-${process.pid}-${randomBytes(6).toString('hex')}`)
    let handle
    try {
      handle = await fs.open(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600)
      await handle.writeFile(content, 'utf8')
      await handle.sync()
      await handle.close()
      handle = undefined
      await fs.rename(temp, target)
      try {
        const directory = await fs.open(dir, fs.constants.O_RDONLY)
        try { await directory.sync() } finally { await directory.close() }
      } catch {
        // Directory fsync is not available on every supported platform.
      }
    } catch (error) {
      if (handle) await handle.close().catch(() => {})
      await fs.rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }

  async #write(state) {
    const dir = await this.#taskDir(state.taskId, { create: true })
    const previousJson = await this.#readRaw(dir, 'checkpoint.json', { optional: true })
    if (previousJson !== null) {
      let previousState
      try {
        previousState = JSON.parse(previousJson)
      } catch {
        throw new CheckpointError('CORRUPT', '当前检查点 JSON 已损坏，拒绝覆盖；请先人工检查 previous.json')
      }
      validateState(previousState, state.taskId)
      const previousMarkdown = await this.#readRaw(dir, 'checkpoint.md', { optional: true })
      await this.#atomicWrite(dir, 'previous.json', previousJson)
      if (previousMarkdown !== null) await this.#atomicWrite(dir, 'previous.md', previousMarkdown)
    }
    const candidate = structuredClone(state)
    candidate.revision = (Number.isSafeInteger(candidate.revision) ? candidate.revision : 0) + 1
    candidate.updatedAt = new Date().toISOString()
    validateState(candidate, state.taskId)
    const json = `${JSON.stringify(candidate, null, 2)}\n`
    const markdown = renderCheckpointMarkdown(candidate)
    await this.#atomicWrite(dir, 'checkpoint.json', json)
    await this.#atomicWrite(dir, 'checkpoint.md', markdown)
    return candidate
  }

  async create(state) {
    validateState(state, state.taskId)
    const dir = await this.#taskDir(state.taskId, { create: true })
    try {
      await fs.lstat(path.join(dir, 'checkpoint.json'))
      throw new CheckpointError('ALREADY_EXISTS', `检查点已存在：${state.taskId}`)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    return await this.#write(state)
  }

  async read(taskId) {
    const dir = await this.#taskDir(taskId)
    const raw = await this.#readRaw(dir, 'checkpoint.json')
    let state
    try {
      state = JSON.parse(raw)
    } catch {
      corrupt(`检查点 JSON 无法解析：${taskId}`)
    }
    return validateState(state, taskId)
  }

  /**
   * Serialized read-modify-write. The mutator receives the latest state and returns
   * { state?, changed?, value? }. A new revision is written only when changed !== false.
   */
  async update(taskId, mutator) {
    const previous = this.queues.get(taskId) ?? Promise.resolve()
    const run = previous.catch(() => {}).then(async () => {
      const current = await this.read(taskId)
      const outcome = await mutator(current)
      if (outcome && outcome.changed === false) {
        return { state: current, changed: false, value: outcome.value }
      }
      const target = outcome?.state ?? current
      const written = await this.#write(target)
      return { state: written, changed: true, value: outcome?.value }
    })
    this.queues.set(taskId, run)
    const cleanup = () => {
      if (this.queues.get(taskId) === run) this.queues.delete(taskId)
    }
    run.then(cleanup, cleanup)
    return await run
  }

  async listIds() {
    const root = await this.#ensureRoot()
    const entries = await fs.readdir(root, { withFileTypes: true })
    return entries
      .filter(entry => entry.isDirectory() && TASK_ID_PATTERN.test(entry.name))
      .map(entry => entry.name)
  }

  /**
   * Cross-process resume claim. The lock lives inside the task directory and is
   * created with O_EXCL. A lock belonging to a definitely dead pid is stale and
   * may be reclaimed; any live/unknown/malformed owner is treated as busy.
   */
  async acquireResumeLock(taskId, { pid, runtimeId }) {
    if (!Number.isSafeInteger(pid) || pid <= 0 || typeof runtimeId !== 'string' || !runtimeId) {
      throw new CheckpointError('INVALID_INPUT', '恢复锁缺少有效的进程标识')
    }
    const dir = await this.#taskDir(taskId)
    const file = path.join(dir, 'resume.lock')
    const body = `${JSON.stringify({ pid, runtimeId, acquiredAt: new Date().toISOString() })}\n`
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let handle
      try {
        handle = await fs.open(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | NOFOLLOW, 0o600)
        await handle.writeFile(body, 'utf8')
        await handle.sync()
        await handle.close()
        handle = undefined
        return true
      } catch (error) {
        if (handle) await handle.close().catch(() => {})
        if (error?.code !== 'EEXIST') throw error
        let existing
        try {
          const raw = await this.#readRaw(dir, 'resume.lock')
          if (raw.length > 16384) corrupt('恢复锁文件过大')
          existing = JSON.parse(raw)
        } catch {
          throw new CheckpointError('RESUME_LOCKED', '恢复锁内容无法识别，无法确认旧进程是否仍在运行；保守拒绝恢复。')
        }
        if (!existing || !Number.isSafeInteger(existing.pid) || existing.pid <= 0 || typeof existing.runtimeId !== 'string') {
          throw new CheckpointError('RESUME_LOCKED', '恢复锁内容无法识别，无法确认旧进程是否仍在运行；保守拒绝恢复。')
        }
        if (existing.pid === pid) {
          // A previous runtime in this same process may still be finishing its
          // claim (for example during a plugin reload). Never steal a lock
          // held by a live pid; only a truthful process exit makes it stale.
          throw new CheckpointError('BUSY', '该任务正在由当前进程中的恢复流程处理，请勿重复点击。')
        }
        if (!pidDefinitelyDead(existing.pid)) {
          throw new CheckpointError('BUSY', `另一个 DSH 进程（pid ${existing.pid}）可能仍在恢复该任务；无法确认其已退出，拒绝重复恢复。`)
        }
        await fs.unlink(file).catch(error => {
          if (error?.code !== 'ENOENT') throw error
        })
      }
    }
    throw new CheckpointError('BUSY', '无法取得恢复锁，请稍后重试。')
  }

  async releaseResumeLock(taskId, { pid, runtimeId }) {
    let dir
    try {
      dir = await this.#taskDir(taskId)
    } catch (error) {
      if (error?.code === 'NOT_FOUND') return false
      throw error
    }
    let existing
    try {
      existing = JSON.parse(await this.#readRaw(dir, 'resume.lock'))
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      return false
    }
    if (!existing || existing.pid !== pid || existing.runtimeId !== runtimeId) return false
    try {
      await fs.unlink(path.join(dir, 'resume.lock'))
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
    }
    return true
  }

  async #mtime(taskId) {
    const dir = await this.#taskDir(taskId)
    return (await fs.lstat(dir)).mtimeMs
  }

  /** Return the newest task directory. A corrupt newest checkpoint throws instead of falling back. */
  async latest() {
    const ids = await this.listIds()
    if (ids.length === 0) return null
    const stamped = []
    for (const id of ids) stamped.push({ id, mtimeMs: await this.#mtime(id) })
    stamped.sort((left, right) => right.mtimeMs - left.mtimeMs || right.id.localeCompare(left.id))
    return await this.read(stamped[0].id)
  }

  async readAllForIndex() {
    const ids = await this.listIds()
    const states = []
    for (const id of ids) {
      try {
        states.push(await this.read(id))
      } catch {
        // Indexing is best-effort; latest() remains the authoritative UI read and
        // deliberately surfaces corruption rather than hiding it.
      }
    }
    return states
  }
}

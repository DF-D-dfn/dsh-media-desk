// 持久化：$DSH_HOME/media-desk/state.db（SQLite）。
// 状态文档整体存在 meta 表里（撤销要做三方合并，需要整份前后快照，按行拆表反而丢掉通用性）；
// 撤销历史存在 undo 表里，重启后仍然可撤。老版 state.json 首次运行时自动搬进库，原文件改名保留。
// 桌面端和 Web 端读同一份数据：每次操作前比对版本号，发现新版本就重新加载；
// 写入放在事务里，配合 WAL，两个进程同时写也不会互相覆盖。
// 连接按操作即开即用：SQLite 开连接是微秒级开销，换来的是不长期占着文件句柄（Windows 上删目录不会被卡住）。
import { mkdirSync, readFileSync, renameSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { buildSeed, migrateState } from './seed.js'

const MAX_UNDO = 30
// 静默写入（成稿过程里的图片状态翻转）攒一攒再落盘：进度照常可见，磁盘少写几十次
const FLUSH_DELAY_MS = 400

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const keyed = (list) => list.every((row) => isObject(row) && typeof row.id === 'string')

function revertList(before, after, current) {
  const was = new Map(before.map((row) => [row.id, row]))
  const now = new Map(after.map((row) => [row.id, row]))
  // 这一步新增的行撤掉，两边都有的行逐字段撤回，其余（之后才加的）原样保留
  const result = current
    .filter((row) => !(now.has(row.id) && !was.has(row.id)))
    .map((row) =>
      was.has(row.id) && now.has(row.id) ? revertChange(was.get(row.id), now.get(row.id), row) : row
    )
  // 这一步删掉的行放回原来的位置
  const present = new Set(result.map((row) => row.id))
  before.forEach((row, index) => {
    if (now.has(row.id) || present.has(row.id)) return
    result.splice(Math.min(index, result.length), 0, structuredClone(row))
    present.add(row.id)
  })
  return result
}

/**
 * 三方合并式撤销：只撤回这一步改过、之后又没被别的操作改动的部分。
 * 撤销「切换风格」不会抹掉之后生成的成稿；撤销「对话改标题」不会把之后画好的图退回去。
 * @param {*} before - 这一步之前的值。
 * @param {*} after - 这一步之后的值。
 * @param {*} current - 现在的值。
 * @returns {*} 撤销后的值。
 */
export function revertChange(before, after, current) {
  if (same(before, after)) return current
  if (same(current, after)) return before === undefined ? undefined : structuredClone(before)
  if (isObject(before) && isObject(after) && isObject(current)) {
    const result = { ...current }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const value = revertChange(before[key], after[key], current[key])
      if (value === undefined) delete result[key]
      else result[key] = value
    }
    return result
  }
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)) {
    if (keyed(before) && keyed(after) && keyed(current) && (before.length || after.length))
      return revertList(before, after, current)
    if (before.length === after.length && after.length === current.length)
      return current.map((row, index) => revertChange(before[index], after[index], row))
  }
  // 之后又被改过且无法逐项合并时，保留现在的值
  return current
}

export function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh')
}

export class Store {
  constructor(root = join(dshHome(), 'media-desk')) {
    this.root = root
    this.dbFile = join(root, 'state.db')
    this.filesDir = join(root, 'files')
    this.state = null
    this.version = 0 // 0 表示还没从库里加载过
    this.undo = []
    this.dirty = false // 有静默写入还没落盘
    this.flushTimer = null
    this.queue = Promise.resolve()
    this.db = null
  }

  openDb() {
    if (this.db) return this.db
    mkdirSync(this.root, { recursive: true })
    const db = new DatabaseSync(this.dbFile)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
    db.exec(
      'CREATE TABLE IF NOT EXISTS undo (seq INTEGER PRIMARY KEY, label TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL)'
    )
    this.db = db
    this.importLegacy()
    return db
  }

  close() {
    if (!this.db) return
    try {
      this.db.close()
    } catch {}
    this.db = null
  }

  /** 老版本的 state.json 自动搬进库；原文件改名保留，不删用户数据。 */
  importLegacy() {
    const db = this.db
    if (db.prepare("SELECT value FROM meta WHERE key = 'state'").get()) return
    const legacy = join(this.root, 'state.json')
    let raw = null
    try {
      raw = readFileSync(legacy, 'utf8')
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    const state = raw === null ? buildSeed(new Date()) : migrateState(JSON.parse(raw))
    const put = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    db.exec('BEGIN IMMEDIATE')
    try {
      put.run('state', JSON.stringify(state))
      put.run('version', '1')
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
    if (raw !== null) {
      try {
        renameSync(legacy, `${legacy}.migrated`)
      } catch {}
    }
  }

  async refresh() {
    await mkdir(this.filesDir, { recursive: true })
    const db = this.openDb()
    const row = db.prepare("SELECT value FROM meta WHERE key = 'version'").get()
    const version = row ? Number(row.value) : 0
    if (this.state !== null && version === this.version) return
    const doc = db.prepare("SELECT value FROM meta WHERE key = 'state'").get()
    this.state = migrateState(JSON.parse(doc.value))
    this.version = version
    // 撤销历史跟着库走：另一个进程的写入也会把它的撤销记录带过来
    this.undo = db
      .prepare('SELECT label, before, after FROM undo ORDER BY seq')
      .all()
      .map((entry) => ({ label: entry.label, before: entry.before, after: entry.after }))
  }

  persist() {
    this.dirty = false // 任何一次落盘都顺带把静默写入一并写到库里
    const db = this.db
    const next = this.version + 1
    const put = db.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    )
    const addUndo = db.prepare('INSERT INTO undo (seq, label, before, after) VALUES (?, ?, ?, ?)')
    db.exec('BEGIN IMMEDIATE')
    try {
      put.run('state', JSON.stringify(this.state))
      put.run('version', String(next))
      db.prepare('DELETE FROM undo').run()
      this.undo.forEach((entry, index) =>
        addUndo.run(index + 1, entry.label, entry.before, entry.after)
      )
      db.exec('COMMIT')
      this.version = next
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {}
      throw err
    }
  }

  /** 串行执行，避免同一进程内的并发写互相覆盖；每个操作结束后释放数据库连接。 */
  run(task) {
    const step = async () => {
      try {
        return await task()
      } finally {
        this.close()
      }
    }
    const next = this.queue.then(step, step)
    this.queue = next.catch(() => {})
    return next
  }

  /**
   * 静默写入：只改内存里的状态并标记待落盘，由延迟刷盘合并写入。
   * 给成稿过程的高频状态翻转用（每张图 running/done 各一次）；
   * 读接口立刻能看到新状态，落盘最多延迟 FLUSH_DELAY_MS，中断由 settleAll 兜底。
   * @param {string} label - 说明（仅供日志理解，不进撤销栈）。
   * @param {(state: object) => any} mutate - 就地修改状态。
   * @returns {Promise<any>} mutate 的返回值。
   */
  mutateQuiet(label, mutate) {
    return this.run(async () => {
      await this.refresh()
      const result = await mutate(this.state)
      this.dirty = true
      this.scheduleFlush()
      return result
    })
  }

  scheduleFlush() {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      this.flush()
    }, FLUSH_DELAY_MS)
    this.flushTimer.unref?.()
  }

  flush() {
    return this.run(async () => {
      if (!this.dirty) return
      await this.refresh()
      this.persist()
    })
  }

  read() {
    return this.run(async () => {
      await this.refresh()
      return this.state
    })
  }

  /**
   * @param {string} label - 显示在撤销入口上的说明。
   * @param {(state: object) => any} mutate - 就地修改状态。
   * @param {{undoable?: boolean}} [options]
   * @returns {Promise<any>} mutate 的返回值。
   */
  mutate(label, mutate, { undoable = true } = {}) {
    return this.run(async () => {
      await this.refresh()
      const before = undoable ? JSON.stringify(this.state) : null
      const result = await mutate(this.state)
      if (undoable) {
        const after = JSON.stringify(this.state)
        // 什么都没改的操作不占撤销位，免得用户点撤销却没反应
        if (after !== before) {
          this.undo.push({ label, before, after })
          if (this.undo.length > MAX_UNDO) this.undo.shift()
        }
      }
      this.persist()
      return result
    })
  }

  undoLast() {
    return this.run(async () => {
      await this.refresh()
      const entry = this.undo.pop()
      if (!entry) return null
      this.state = revertChange(JSON.parse(entry.before), JSON.parse(entry.after), this.state)
      this.persist()
      return entry.label
    })
  }
}

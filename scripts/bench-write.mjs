// 写盘基准：模拟一次完整成稿（4 配图 + 8 分镜 + 封面），统计落盘次数和写入字节。
// 用法：node scripts/bench-write.mjs
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Producer } from '../src/produce.js'
import { Settings } from '../src/settings.js'
import { Store } from '../src/store.js'

const PLAN = JSON.stringify({
  title: '基准测试标题',
  coverText: '封面',
  cover: 'a cover prompt',
  characters: 'a man',
  images: Array.from({ length: 4 }, (_, i) => ({ anchor: `图${i}`, caption: '图注', prompt: `p${i}` })),
  shots: Array.from({ length: 8 }, (_, i) => ({
    no: i + 1,
    shot: '中景',
    visual: '画面',
    voice: '台词',
    seconds: 5,
    prompt: `s${i}`,
  })),
})

const dir = await mkdtemp(join(tmpdir(), 'media-desk-bench-'))
try {
  const store = new Store(dir)
  await store.read()
  const settings = new Settings(dir)
  await settings.update({
    imageCount: 4,
    shotCount: 8,
    image: { baseUrl: 'https://i.example/v1', model: 'm', apiKey: 'k' },
  })
  const id = (await store.read()).items[0].id

  let persists = 0
  let bytes = 0
  const original = Store.prototype.persist
  Store.prototype.persist = function () {
    persists += 1
    bytes += JSON.stringify(this.state).length
    return original.call(this)
  }

  const producer = new Producer({
    store,
    settings,
    ready: () => true,
    callText: async ({ system, onText }) => {
      if (system.includes('策划案')) return { text: PLAN, model: 'bench' }
      onText('# 基准测试标题\n\n正文')
      return { text: '# 基准测试标题\n\n正文', model: 'bench' }
    },
    generate: async () => ({ buffer: Buffer.alloc(50_000), ext: '.png' }),
  })

  const started = performance.now()
  await producer.start(id, { withImages: true })
  for (let i = 0; i < 2000 && producer.isRunning(id); i += 1)
    await new Promise((r) => setTimeout(r, 10))
  Store.prototype.persist = original
  const elapsed = Math.round(performance.now() - started)

  const state = await store.read()
  const item = state.items.find((row) => row.id === id)
  console.log(`成稿状态: ${item.production.status}, 图片数: ${(item.production.images ?? []).length} + ${(item.production.shots ?? []).length} 分镜 + 封面`)
  console.log(`全量落盘次数: ${persists}`)
  console.log(`写入字节总量: ${(bytes / 1024).toFixed(0)} KB（每次都写整份状态文档）`)
  console.log(`耗时: ${elapsed}ms`)
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}

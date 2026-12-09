// 发布接口：把成稿改写成两个平台的发布文案（小红书图文 / 抖音视频）。
// 生成失败时降级到本地兜底，发布包永远拿得到东西。
import { tr } from '../i18n.js'
import { callModel, extractJson, fallbackPublish, modelStatus, publishPrompts } from '../ai.js'
import { json } from '../web-utils.js'

const PLATFORMS = ['xiaohongshu', 'douyin']

/** 模型输出不可信：只认这几个字段，超长截断，越界的丢掉。 */
function normalizePublish(raw) {
  const platform = (row) => ({
    title: String(row?.title ?? '').trim().slice(0, 60),
    body: String(row?.body ?? '').trim().slice(0, 2000),
    tags: (Array.isArray(row?.tags) ? row.tags : [])
      .map((tag) => String(tag).replace(/^#/, '').trim().slice(0, 24))
      .filter(Boolean)
      .slice(0, 10),
  })
  const result = {}
  for (const name of PLATFORMS) result[name] = platform(raw?.[name])
  return result
}

export async function publishCopyRoute(ctx, store, res, body) {
  const state = await store.read()
  const item = state.items.find((row) => row.id === body.id)
  if (!item?.production?.article)
    return json(res, 400, { error: tr('还没有可以发布的成稿') })
  const production = item.production
  let copy
  let engine = 'local'
  try {
    const { system, user } = publishPrompts(production)
    const { text, model } = await callModel(ctx, {
      system,
      user,
      maxTokens: 1500,
      light: true,
      signal: AbortSignal.timeout(120_000),
    })
    copy = normalizePublish(extractJson(text))
    engine = model
  } catch (err) {
    if (!modelStatus.ok) {
      // 没连模型是常态而非故障：静默降级，不往界面上泼错误
      copy = normalizePublish(fallbackPublish(production))
    } else {
      return json(res, 502, { error: tr('生成发布文案失败：{error}', { error: err.message }) })
    }
  }
  const next = await store.mutate(
    tr('生成发布文案'),
    (draft) => {
      const target = draft.items.find((row) => row.id === body.id)
      if (target?.production)
        target.production.publish = {
          ...(target.production.publish ?? {}),
          copy,
          engine,
          at: new Date().toISOString(),
        }
      return draft
    },
    { undoable: false }
  )
  return json(res, 200, { publish: copy, engine, state: next })
}

// GET 查询接口：只读，不修改业务状态（state 里的示例数据本地化是一次性迁移，不进撤销栈）。
import { tr, currentLang } from '../i18n.js'
import { assistantModelOverride, defaultSelection, modelInfo, modelStatus } from '../ai.js'
import { computeInsights } from '../learn.js'
import { monidStatus } from '../monid.js'
import { defaultExportDir } from '../export.js'
import { imageTool } from '../image-tool.js'
import { publicSettings } from '../settings.js'
import { localizeSamples, samplesNeedLocale } from '../seed.js'
import { json } from '../web-utils.js'

function engineLabel(ctx) {
  const info = modelInfo(ctx)
  return info ? info.label : null
}

function notModified(req, res, etag) {
  // 内容没变就不重复发整份数据：浏览器带着上次的 ETag 来问，变了才回 200
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { etag })
    res.end()
    return true
  }
  return false
}

export async function stateRoute(ctx, store, desk, req, res) {
  if (!desk.settled) {
    desk.settled = true
    await desk.producer.settleAll().catch(() => {})
  }
  let state = await store.read()
  // 示例数据跟着界面语言走；用户自己的内容不动
  if (samplesNeedLocale(state, currentLang()))
    state = await store.mutate('', (draft) => (localizeSamples(draft, currentLang()), draft), {
      undoable: false,
    })
  const etag = `"s${store.version}.${store.undo.length}.${modelStatus.ok ?? '-'}.${engineLabel(ctx) ?? ''}"`
  if (notModified(req, res, etag)) return
  res.setHeader('etag', etag)
  return json(res, 200, {
    state,
    model: engineLabel(ctx),
    modelOk: modelStatus.ok,
    modelError: modelStatus.error,
    canUndo: store.undo.length > 0,
    etag,
  })
}

export async function productionRoute(store, desk, req, res, url) {
  const id = url.searchParams.get('id') ?? ''
  await desk.producer.settle(id)
  const state = await store.read()
  const item = state.items.find((row) => row.id === id)
  const live = desk.producer.status(id)
  // 静默写入还没落盘时，内存里的状态已经变了，etag 也要跟着变，不能回 304
  const etag = `"p${store.version}.${store.dirty ? 1 : 0}.${live.stage ?? '-'}.${live.text?.length ?? 0}.${live.planText?.length ?? 0}"`
  if (notModified(req, res, etag)) return
  res.setHeader('etag', etag)
  return json(res, 200, {
    production: item?.production ?? null,
    status: item?.status,
    live,
    etag,
  })
}

export async function settingsGetRoute(ctx, desk, res) {
  return json(res, 200, {
    ...publicSettings(await desk.settings.read(), Boolean(imageTool(ctx))),
    defaultExportDir: defaultExportDir(),
  })
}

export async function modelsRoute(ctx, res) {
  // 列出 Harness 里已接的提供方和它们公布的模型，给工作台的助手模型选择器用
  const llm = ctx.get('llm')
  const providers = llm ? await llm.listProviders() : []
  const settled = await Promise.allSettled(
    providers.map(async (p) => ({
      provider: p.id,
      name: p.name,
      models: (await llm.listModels(p.id)).map((m) => ({ id: m.id, name: m.name || m.id })),
    }))
  )
  return json(res, 200, {
    providers: settled
      .filter((r) => r.status === 'fulfilled')
      .map((r) => r.value)
      .filter((p) => p.models.length),
    default: defaultSelection(ctx),
    current: assistantModelOverride(),
  })
}

export async function insightsRoute(store, res) {
  return json(res, 200, computeInsights(await store.read()))
}

export async function monidStatusRoute(desk, res) {
  return json(res, 200, await monidStatus(desk.monid))
}

export async function versionRoute(desk, res) {
  return json(res, 200, await desk.versionCheck.read())
}

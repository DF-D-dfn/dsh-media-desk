// 路由分发：/media-desk/* 的唯一分发表。三层结构：
// ① 静态文件（assets/files）→ ② GET 查询表 → ③ POST 写操作表（先拒绝跨站）。
// 每个路由函数尽量薄：复杂逻辑在对应资源文件里（chat/style/accounts/produce/settings/skills）。
import { join } from 'node:path'
import { tr } from '../i18n.js'
import { applyOps } from '../ops.js'
import {
  ASSETS_DIR,
  handleUpload,
  json,
  readJson,
  sendFile,
} from '../web-utils.js'
import { chatTurn } from './chat.js'
import { extractStyle } from './style.js'
import { addFromUrl, importAccountRoute, refreshAccount } from './accounts.js'
import { revealProductionRoute, saveProductionRoute } from './produce.js'
import { publishCopyRoute } from './publish.js'
import {
  insightsRoute,
  modelsRoute,
  monidStatusRoute,
  productionRoute,
  settingsGetRoute,
  stateRoute,
  versionRoute,
} from './queries.js'
import { settingsTestRoute, settingsUpdateRoute } from './settings.js'
import { skillsExportRoute, skillsLearnRoute } from './skills.js'

const GET_ROUTES = {
  state: (ctx, store, desk, req, res, url) => stateRoute(ctx, store, desk, req, res, url),
  production: (ctx, store, desk, req, res, url) => productionRoute(store, desk, req, res, url),
  settings: (ctx, store, desk, req, res) => settingsGetRoute(ctx, desk, res),
  models: (ctx, store, desk, req, res) => modelsRoute(ctx, res),
  insights: (ctx, store, desk, req, res) => insightsRoute(store, res),
  'monid/status': (ctx, store, desk, req, res) => monidStatusRoute(desk, res),
  version: (ctx, store, desk, req, res) => versionRoute(desk, res),
}

const POST_ROUTES = {
  ops: (ctx, store, desk, res, body) => opsRoute(store, res, body),
  undo: (ctx, store, desk, res) => undoRoute(store, res),
  chat: (ctx, store, desk, res, body) => chatTurn(ctx, store, desk, body).then((r) => json(res, 200, r)),
  'chat/clear': (ctx, store, desk, res) => chatClearRoute(store, res),
  produce: (ctx, store, desk, res, body) => produceStartRoute(desk, store, res, body),
  'produce/cancel': (ctx, store, desk, res, body) => produceCancelRoute(desk, res, body),
  'produce/regen': (ctx, store, desk, res, body) => produceRegenRoute(desk, store, res, body),
  'produce/save': (ctx, store, desk, res, body) => saveProductionRoute(store, desk, res, body),
  'produce/publish': (ctx, store, desk, res, body) => publishCopyRoute(ctx, store, res, body),
  'produce/reveal': (ctx, store, desk, res, body) => revealProductionRoute(store, res, body),
  'style/extract': (ctx, store, desk, res, body) => extractStyle(ctx, store, body).then((r) => json(res, 200, r)),
  'monid/import': (ctx, store, desk, res, body) =>
    importAccountRoute(ctx, store, desk, body).then((r) => json(res, 200, r)),
  settings: (ctx, store, desk, res, body) => settingsUpdateRoute(ctx, desk, res, body),
  'settings/test': (ctx, store, desk, res) => settingsTestRoute(ctx, desk, store, res),
  'capture-url': (ctx, store, desk, res, body) => addFromUrl(ctx, store, body).then((r) => json(res, 200, r)),
  'account/refresh': (ctx, store, desk, res, body) => refreshAccount(store, body).then((r) => json(res, 200, r)),
  'skills/learn': (ctx, store, desk, res) => skillsLearnRoute(store, res),
  'skills/export': (ctx, store, desk, res) => skillsExportRoute(store, res),
}

async function opsRoute(store, res, body) {
  const label = typeof body.label === 'string' ? body.label : tr('操作')
  const result = await store.mutate(
    label,
    (draft) => {
      const applied = applyOps(draft, body.ops)
      return { ...applied, state: draft }
    },
    { undoable: body.undoable !== false }
  )
  return json(res, 200, result)
}

async function undoRoute(store, res) {
  const label = await store.undoLast()
  return json(res, 200, { label, state: await store.read(), canUndo: store.undo.length > 0 })
}

async function chatClearRoute(store, res) {
  const state = await store.mutate(
    '清空对话',
    (draft) => {
      draft.chat = []
      return draft
    },
    { undoable: false }
  )
  return json(res, 200, { state })
}

async function produceStartRoute(desk, store, res, body) {
  const started = await desk.producer.start(String(body.id), { withImages: body.withImages })
  return json(res, 200, { started, state: await store.read() })
}

async function produceCancelRoute(desk, res, body) {
  await desk.producer.cancel(String(body.id))
  return json(res, 200, { ok: true })
}

async function produceRegenRoute(desk, store, res, body) {
  await desk.producer.regenerate(String(body.id), body.target)
  return json(res, 200, { state: await store.read() })
}

export async function route(ctx, store, desk, req, res) {
  const url = new URL(req.url || '/', 'http://local')
  const path = url.pathname.replace(/^\/media-desk\/?/, '')
  const method = req.method || 'GET'

  if ((method === 'GET' || method === 'HEAD') && path.startsWith('assets/')) {
    const name = path.slice('assets/'.length)
    if (!/^[\w.-]+$/.test(name)) return json(res, 400, { error: tr('路径无效') })
    return sendFile(req, res, join(ASSETS_DIR, name))
  }
  if ((method === 'GET' || method === 'HEAD') && path.startsWith('files/')) {
    const name = path.slice('files/'.length)
    if (!/^[\w.-]+$/.test(name)) return json(res, 400, { error: tr('路径无效') })
    await store.read()
    return sendFile(req, res, join(store.filesDir, name))
  }
  if (method === 'GET') {
    const handler = GET_ROUTES[path]
    if (!handler) return json(res, 404, { error: tr('接口不存在') })
    return handler(ctx, store, desk, req, res, url)
  }
  if (method !== 'POST') return json(res, 405, { error: tr('不支持的方法') })

  // 所有写操作都拒绝跨站请求
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none')
    return json(res, 403, { error: tr('拒绝跨站请求') })

  if (path === 'upload') return handleUpload(req, store, res)
  const body = await readJson(req)
  const handler = POST_ROUTES[path]
  if (!handler) return json(res, 404, { error: tr('接口不存在') })
  return handler(ctx, store, desk, res, body)
}

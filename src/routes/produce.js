// 成稿落盘接口：保存到本地文件夹、在资源管理器里打开。
// start/cancel/regen 是对 Producer 的单行转发，直接放在 dispatch.js 的路由表里。
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tr } from '../i18n.js'
import { resolveExportDir, saveProduction } from '../export.js'
import { newId } from '../ops.js'
import { json } from '../web-utils.js'

export async function saveProductionRoute(store, desk, res, body) {
  const settings = await desk.settings.read()
  const state = await store.read()
  const item = state.items.find((row) => row.id === body.id)
  if (!item?.production?.article) return json(res, 400, { error: tr('还没有可以保存的成稿') })
  await store.read()
  // 视频封面由浏览器合成（画面叠大字），这里只接受 JPEG
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(body.videoCover ?? '')
  const videoCover = match ? Buffer.from(match[1], 'base64') : null
  if (videoCover && !(videoCover[0] === 0xff && videoCover[1] === 0xd8))
    return json(res, 400, { error: tr('封面不是有效的图片') })
  const saved = await saveProduction(item.production, {
    filesDir: store.filesDir,
    exportDir: resolveExportDir(settings.exportDir),
    videoCover,
  })
  const next = await store.mutate(
    '保存成稿',
    (draft) => {
      const target = draft.items.find((row) => row.id === body.id)
      if (target?.production) {
        target.production.savedPath = saved.path
        target.production.savedHashes = saved.hashes
        target.production.savedAt = new Date().toISOString()
      }
      return draft
    },
    { undoable: false }
  )
  return json(res, 200, { ...saved, state: next })
}

export async function revealProductionRoute(store, res, body) {
  // 路径只取自保存记录，不接受请求里传来的路径
  const state = await store.read()
  const path = state.items.find((row) => row.id === body.id)?.production?.savedPath
  if (!path) return json(res, 400, { error: tr('还没有保存过') })
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'explorer'
        : 'xdg-open'
  execFile(command, [path], () => {})
  return json(res, 200, { path })
}

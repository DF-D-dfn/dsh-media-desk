// 设置接口：读写在 settings.json，换模型要同步 ai.js 并清除旧失败状态。
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tr } from '../i18n.js'
import { modelInfo, modelStatus, setAssistantModel } from '../ai.js'
import { defaultExportDir } from '../export.js'
import { imageTool } from '../image-tool.js'
import { publicSettings } from '../settings.js'
import { newId } from '../ops.js'
import { json } from '../web-utils.js'

export async function settingsUpdateRoute(ctx, desk, res, body) {
  const before = modelInfo(ctx)
  const updated = await desk.settings.update(body)
  setAssistantModel(updated.assistant)
  const after = modelInfo(ctx)
  // 换了模型，上一个模型的失败状态不再算数
  if (before?.provider !== after?.provider || before?.model !== after?.model)
    Object.assign(modelStatus, { ok: null, error: null })
  return json(res, 200, {
    ...publicSettings(updated, Boolean(imageTool(ctx))),
    defaultExportDir: defaultExportDir(),
    assistantEffective: modelInfo(ctx)?.label ?? null,
  })
}

export async function settingsTestRoute(ctx, desk, store, res) {
  const settings = await desk.settings.read()
  if (!desk.producer.ready(settings))
    return json(res, 400, {
      error: tr(
        settings.image.source === 'tool'
          ? '未找到订阅生图工具，或默认执行器不支持直接调用；请检查插件和执行器后刷新工作台'
          : '先填好接口地址、模型和密钥'
      ),
    })
  await store.read()
  const { buffer, ext } = await desk.producer.generate(
    settings.image,
    'A single paper boat on calm water, black and white pencil line art sketch, plain white paper background, no text.'
  )
  const name = `${newId('t')}${ext}`
  await writeFile(join(store.filesDir, name), buffer)
  return json(res, 200, { src: `media-desk/files/${name}` })
}

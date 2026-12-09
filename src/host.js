// 插件入口：只做依赖装配和路由挂载。
// 具体接口实现见 routes/ 目录，工具函数见 web-utils.js。
import { callModel, modelInfo, setAssistantModel } from './ai.js'
import { generateImage } from './images.js'
import { generateToolImage, imageTool } from './image-tool.js'
import { tr, withLang } from './i18n.js'
import { createMonidRunner } from './monid.js'
import { Producer } from './produce.js'
import { Settings, imageReady } from './settings.js'
import { Store } from './store.js'
import { createVersionCheck } from './version.js'
import { route } from './routes/dispatch.js'
import { json } from './web-utils.js'

const DEBUG = process.env.DSH_MEDIA_DESK_DEBUG === '1'

/**
 * Web 服务不会替插件路由鉴权，所以每个请求都要自己走一遍 Host/Origin 和登录凭证检查。
 * 拿不到鉴权服务时一律拒绝。
 * @param {object} ctx - Cordis 上下文。
 * @param {{headers: object}} req - HTTP 请求。
 * @returns {number|undefined} 拒绝时的状态码；可以继续时为 undefined。
 */
export function requestRejection(ctx, req) {
  // 修复版本不兼容的问题
  const connection = ctx.get('connection')

  if (DEBUG) console.log('requestRejection connection:', connection)
  if (typeof connection?.admit === 'function') {
    if (DEBUG) console.log('rquestRejection admit found')
    const admission = connection.admit({ headers: req.headers })
    return 'rejection' in admission ? admission.rejection : undefined
  }

  if (typeof connection?.requestRejection === 'function') {
    if (DEBUG) console.log('requestRejection requestRejection found')
    return connection.requestRejection({ headers: req.headers })
  }

  if (DEBUG) console.log('requestRejection no valid rejection function found')
  return 403
}

export const name = 'media-desk-lab'

export default {
  inject: ['webServer', 'connection', 'connection.authentication'],
  apply(ctx) {
    const store = new Store()
    const settings = new Settings(store.root)
    const producer = new Producer({
      store,
      settings,
      callText: (options) => callModel(ctx, options),
      ready: (saved) => imageReady(saved, Boolean(imageTool(ctx))),
      generate: (image, prompt, options) =>
        image.source === 'tool'
          ? generateToolImage(ctx, image, prompt, options)
          : generateImage(image, prompt, options),
    })
    const monid = createMonidRunner()
    const desk = { settings, producer, monid, versionCheck: createVersionCheck() }
    // 启动时恢复用户在工作台里选过的助手模型
    settings
      .read()
      .then((saved) => setAssistantModel(saved.assistant))
      .catch(() => {})
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: 'prefix',
          path: '/media-desk',
          handler: async (req, res) => {
            try {
              const rejection = requestRejection(ctx, req)
              if (rejection) {
                json(res, rejection, { error: tr('未授权') })
                return
              }
              await withLang(req.headers['x-media-desk-lang'], () =>
                route(ctx, store, desk, req, res)
              )
            } catch (err) {
              if (res.headersSent) {
                res.end()
                return
              }
              json(res, err.status || 500, { error: err.message })
            }
          },
        }),
      'dsh-media-desk: /media-desk routes'
    )
  },
}

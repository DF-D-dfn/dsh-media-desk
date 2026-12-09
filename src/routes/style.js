// 风格接口：从网页或粘贴的文字里提炼风格卡。导入账号时也走这里的 styleFromMaterial。
import { tr } from '../i18n.js'
import { callModel, extractJson } from '../ai.js'
import { harvestText } from '../harvest.js'
import { newId } from '../ops.js'
import { normalizeStyle, referenceExcerpt, stylePrompts } from '../style.js'

export async function extractStyle(ctx, store, body) {
  const urls = (Array.isArray(body.urls) ? body.urls : [])
    .map((row) => String(row).trim())
    .filter(Boolean)
    .slice(0, 5)
  const parts = [String(body.text ?? '').trim()].filter(Boolean)
  const failures = []
  for (const url of urls) {
    try {
      const page = await harvestText(url)
      if (page.text.length >= 80) parts.push(`${page.title ?? ''}\n${page.text}`)
      else failures.push(tr('{url}：页面上几乎没有文字，可能需要登录', { url }))
    } catch (err) {
      failures.push(tr('{url}：{error}', { url, error: err.message }))
    }
  }
  const material = parts.join('\n\n---\n\n')
  if (material.length < 80) {
    throw Object.assign(
      new Error(
        failures.length
          ? tr('抓不到内容。{reason}。可以把内容直接贴进来。', { reason: failures[0] })
          : tr('内容太少了，至少贴一段完整的文字')
      ),
      { status: 400 }
    )
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 20) : ''
  const source =
    urls.length && parts.length === urls.length
      ? tr('链接')
      : urls.length
        ? tr('内容和链接')
        : tr('内容')
  return styleFromMaterial(ctx, store, { material, name, source, sourceUrls: urls, failures })
}

/** 提炼一张风格卡并设为当前风格。同一个账号再抓一次时更新原来那张。 */
export async function styleFromMaterial(
  ctx,
  store,
  { material, name, source, sourceUrls = [], failures = [], accountKey = null }
) {
  let style
  try {
    const { system, user } = stylePrompts(material, name)
    const { text } = await callModel(ctx, {
      system,
      user,
      maxTokens: 1500,
      light: true,
      signal: AbortSignal.timeout(120_000),
    })
    style = normalizeStyle(extractJson(text), name)
  } catch (err) {
    throw Object.assign(new Error(tr('提炼风格需要文字模型：{error}', { error: err.message })), {
      status: 502,
    })
  }
  return store.mutate(tr('提炼风格「{name}」', { name: style.name }), (draft) => {
    const existing = accountKey
      ? (draft.styles ?? []).find((row) => row.accountKey === accountKey)
      : null
    const id = existing?.id ?? newId('st')
    const row = {
      id,
      ...style,
      reference: referenceExcerpt(material),
      source,
      sourceUrls,
      ...(accountKey ? { accountKey } : {}),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
    }
    draft.styles = existing
      ? draft.styles.map((entry) => (entry.id === id ? row : entry))
      : [row, ...(draft.styles ?? [])]
    draft.activeStyleId = id
    return { id, failures, state: draft }
  })
}

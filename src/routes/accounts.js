// 账号接口：monid 导入账号、收藏网页链接、刷新账号档案。
import { tr, platformName } from '../i18n.js'
import { harvest } from '../harvest.js'
import {
  fetchAccount,
  importPosts,
  postsToMaterial,
  resolveAccount,
  saveCovers,
} from '../monid.js'
import { applyOps } from '../ops.js'
import { styleFromMaterial } from './style.js'

/** 导入用户自己的账号。钱花在 Monid 上，所以先把内容存好，提炼失败也不会白花。 */
export async function importAccountRoute(ctx, store, desk, body) {
  if (desk.importing)
    throw Object.assign(new Error(tr('上一个账号还在导入，等它结束再试')), { status: 409 })
  desk.importing = true
  try {
    const account = await resolveAccount(body.text)
    const { posts, profile, cost } = await fetchAccount(account, desk.monid)
    const covers = await saveCovers(posts, account.platform, await store.read(), store.filesDir)
    const added = await store.mutate(
      tr('导入{platform}账号', { platform: platformName(account.platform) }),
      (draft) => importPosts(draft, { account, profile, posts, covers }).added
    )
    const nickname = profile.nickname || platformName(account.platform)
    let styleError = null
    const material = postsToMaterial(posts)
    if (material.length >= 80) {
      try {
        await styleFromMaterial(ctx, store, {
          material,
          name: nickname,
          source: tr('{platform}账号', { platform: platformName(account.platform) }),
          sourceUrls: [account.url],
          accountKey: `${account.platform}:${account.id}`,
        })
      } catch (err) {
        styleError = err.message
      }
    } else {
      styleError = tr('这个账号的文字太少，提炼不出风格')
    }
    return {
      platform: account.platform,
      nickname,
      count: posts.length,
      added,
      cost,
      styleName: styleError ? null : nickname,
      styleError,
      state: await store.read(),
    }
  } finally {
    desk.importing = false
  }
}

export async function addFromUrl(ctx, store, body) {
  const url = String(body.url || '').trim()
  const info = await harvest(url)
  const op = {
    op: 'add_item',
    kind: 'web',
    title: body.title || info.title || url,
    body: body.note || info.description || '',
    url: info.url,
    source: info.siteName,
    tags: Array.isArray(body.tags) ? body.tags : [],
    media: info.image ? { src: info.image } : null,
  }
  return store.mutate(tr('收藏《{title}》', { title: op.title.slice(0, 12) }), (draft) => {
    const { receipts, errors } = applyOps(draft, [op])
    return { receipts, errors, id: receipts[0]?.target, state: draft }
  })
}

export async function refreshAccount(store, body) {
  const url = String(body.url || '').trim()
  const now = new Date().toISOString()
  let patch
  try {
    const info = await harvest(url)
    patch = {
      url: info.url,
      title: info.title ?? undefined,
      description: info.description ?? undefined,
      avatar: info.image ?? undefined,
      fetchedAt: now,
      fetchError: '',
      ...(info.followers ? { followers: info.followers } : {}),
    }
  } catch (err) {
    patch = { url, fetchedAt: now, fetchError: err.message }
  }
  return store.mutate(tr('更新账号档案'), (draft) => {
    const op = body.id
      ? { op: 'update_account', id: body.id, ...patch }
      : { op: 'add_account', platform: body.platform ?? '', handle: body.handle ?? '', ...patch }
    const { errors } = applyOps(draft, [op])
    return { state: draft, errors, fetchError: patch.fetchError || null }
  })
}

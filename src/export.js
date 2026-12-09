// 一键保存：把成稿写成一个普通文件夹，脚本、封面、配图和分镜都在里面。
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { extname, join } from 'node:path'
import { currentLang, tr } from './i18n.js'

export function defaultExportDir() {
  // 已经有中文文件夹的老用户切到英文后继续用原来的文件夹
  const zh = join(homedir(), 'Documents', '自媒体工作台')
  if (currentLang() !== 'en' || existsSync(zh)) return zh
  return join(homedir(), 'Documents', 'Media Desk')
}

export function resolveExportDir(value) {
  const dir = String(value ?? '').trim()
  if (!dir) return defaultExportDir()
  return dir.startsWith('~/') ? join(homedir(), dir.slice(2)) : dir
}

function folderName(title) {
  const clean = String(title ?? '')
    .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 60)
  return clean || tr('未命名')
}

/** 第一次保存时找一个还没人用的文件夹，标题相同的两篇不会写到一起。 */
function freeFolder(exportDir, title) {
  const base = folderName(title)
  for (let n = 1; ; n++) {
    const dir = join(exportDir, n === 1 ? base : `${base} ${n}`)
    if (!existsSync(dir)) return dir
  }
}

function digest(text) {
  return createHash('sha256').update(text).digest('hex')
}

function stamp(date) {
  const two = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
}

function cell(text) {
  return String(text ?? '')
    .replace(/\|/g, '｜')
    .replace(/\n/g, ' ')
}

/** 发布指南：说明每个文件干什么用，再给出两个平台的手把手指引。跟着做就能发出去。 */
function guideText(production, names) {
  const en = currentLang() === 'en'
  const script = en ? 'Copy the body of `script.md` into the note editor' : '把「脚本.md」的正文粘贴进笔记编辑器'
  if (en) {
    return `# How to publish "${production.title}"\n\n## What's in this folder\n\n- \`script.md\` — the finished script/article. For text platforms it IS the note body.\n- \`storyboard.md\` — shot table (number / framing / seconds / visual / voice-over). Follow it to assemble the video.\n- \`cover-original\` — the cover image.\n- \`video-cover.jpg\` — cover with the big title text, made for video platforms.\n- \`figure-1…N\` — inline figures, already placed in the right sections of \`script.md\`.\n- \`shot-01…NN\` — one frame per shot, in order.\n\n## Path A: Xiaohongshu (image-text note)\n\n1. ${script}\n2. Upload \`figure-1\` … \`figure-N\` as the note images, in order.\n3. Use \`cover-original\` as the first image (the note cover).\n4. Write a short intro and add topic tags, then publish.\n\n## Path B: Douyin / Bilibili (video)\n\n1. Open CapCut (剪映) and create a new project.\n2. Drag \`shot-01\` … \`shot-NN\` onto the timeline in order; set each clip's duration from the \`storyboard.md\` table (the "seconds" column).\n3. Use the "text to speech" feature with the voice-over column, or record it yourself reading \`script.md\`.\n4. Use auto-captions, add background music at low volume.\n5. Use \`video-cover.jpg\` as the video cover, export the mp4.\n6. Upload to the platform, paste the title and description, add topic tags, publish.\n\n> Tip: text platforms are copy-paste ready; video takes one extra assembly pass in CapCut. Both start from the files above — nothing else is needed.\n`
  }
  return `# 「${production.title}」发布指南\n\n## 这个文件夹里有什么\n\n- 「脚本.md」——写好的成稿。发图文平台时，它就是笔记/文章正文。\n- 「分镜脚本.md」——分镜表（镜号/景别/时长/画面/口播）。剪视频照着它做。\n- 「封面原图」——封面画面。\n- 「视频封面.jpg」——带标题大字的视频封面。\n- 「配图1~N」——文章配图，已经插回「脚本.md」对应的小标题末尾。\n- 「分镜01~NN」——每个分镜一帧画面，按镜号排好。\n\n## 路线一：发小红书（图文笔记）\n\n1. 打开小红书创作中心，新建图文笔记，把「脚本.md」的正文粘进去。\n2. 按顺序上传「配图1」到「配图N」。\n3. 首图（笔记封面）用「封面原图」。\n4. 写一句简短的开头语，加上话题标签，点发布。\n\n## 路线二：发抖音 / B站（视频）\n\n1. 打开剪映，新建项目。\n2. 把「分镜01」到「分镜NN」按镜号顺序拖进时间轴；每一镜的停留时长照「分镜脚本.md」表格里的「时长」列设置。\n3. 用剪映的「文本朗读」功能，把表格里的口播文案逐镜转成配音（或者自己照「脚本.md」念一遍录制）。\n4. 点「识别字幕」自动生成字幕，配一首低音量的背景音乐。\n5. 封面用「视频封面.jpg」，导出 mp4。\n6. 打开抖音创作者中心上传视频，填标题和简介，加话题标签，发布。\n\n> 提示：图文平台复制粘贴就能发；视频多一步「在剪映里组装」。所有需要的材料都在这个文件夹里，不用再找别的。\n`
}

/**
 * @param {object} production - 成稿。
 * @param {{filesDir: string, exportDir: string, videoCover?: Buffer}} options - 素材目录、保存位置和合成好的视频封面。
 * @returns {Promise<{path: string, files: string[], hashes: Record<string, string>, backups: string[]}>} 文件夹路径、写入的文件名、稿子的指纹，以及这次留下的备份。
 */
export async function saveProduction(production, { filesDir, exportDir, videoCover }) {
  // 英文界面用纯 ASCII 文件名，方便在别的系统和工具里打开
  const en = currentLang() === 'en'
  const names = en
    ? {
        cover: 'cover-original',
        videoCover: 'video-cover.jpg',
        figure: (i) => `figure-${i}`,
        shot: (n) => `shot-${n}`,
        script: 'script.md',
        board: 'storyboard.md',
        guide: 'publish-guide.md',
      }
    : {
        cover: '封面原图',
        videoCover: '视频封面.jpg',
        figure: (i) => `配图${i}`,
        shot: (n) => `分镜${n}`,
        script: '脚本.md',
        board: '分镜脚本.md',
        guide: '发布指南.md',
      }
  const target = production.savedPath || freeFolder(exportDir, production.title)
  await mkdir(target, { recursive: true })
  const files = []
  const hashes = {}
  const backups = []

  // 文件夹里的稿子和上次保存的不一样，说明在外面改过：先另存一份，再写新的
  const writeText = async (file, text) => {
    const path = join(target, file)
    const old = await readFile(path, 'utf8').catch(() => null)
    if (old !== null && old !== text && digest(old) !== production.savedHashes?.[file]) {
      const backup = `${file.slice(0, -extname(file).length)}.${en ? 'edited' : '手改备份'}-${stamp(new Date())}${extname(file)}`
      await rename(path, join(target, backup))
      backups.push(backup)
    }
    await writeFile(path, text)
    hashes[file] = digest(text)
    files.push(file)
  }

  const copy = async (asset, name) => {
    const match = /^media-desk\/files\/([\w.-]+)$/.exec(asset?.src ?? '')
    if (!match) return null
    const file = `${name}${extname(match[1])}`
    await copyFile(join(filesDir, match[1]), join(target, file))
    files.push(file)
    return file
  }

  const cover = await copy(production.cover, names.cover)
  if (videoCover) {
    await writeFile(join(target, names.videoCover), videoCover)
    files.push(names.videoCover)
  }
  const figures = []
  for (const [i, image] of (production.images ?? []).entries()) {
    figures.push({ image, file: await copy(image, names.figure(i + 1)) })
  }
  const shots = []
  for (const [i, shot] of (production.shots ?? []).entries()) {
    shots.push({ shot, file: await copy(shot, names.shot(String(i + 1).padStart(2, '0'))) })
  }

  // 配图放回对应小标题那一节的末尾
  const sections = String(production.article ?? '').split(/\n(?=##\s)/)
  const unplaced = []
  for (const { image, file } of figures) {
    if (!file) continue
    const line = `\n\n![${image.caption ?? ''}](${file})`
    const at = sections.findIndex((part) => image.anchor && part.startsWith(`## ${image.anchor}`))
    if (at >= 0) sections[at] = `${sections[at].trimEnd()}${line}\n`
    else unplaced.push(line)
  }
  const article = `# ${production.title}\n\n${sections.join('\n')}${unplaced.join('')}\n`
  await writeText(names.script, article)

  if (shots.length) {
    const seconds = (value) =>
      value === undefined || value === null ? '' : en ? `${value}s` : `${value} 秒`
    const rows = shots.map(
      ({ shot, file }, i) =>
        `| ${i + 1} | ${cell(shot.shot)} | ${seconds(shot.seconds)} | ${cell(shot.visual)} | ${cell(shot.voice)} | ${file ? `![](${file})` : ''} |`
    )
    const heading = en
      ? `# ${production.title}: storyboard\n\n| Shot | Size | Length | Visual | Voice-over | Frame |`
      : `# ${production.title}：分镜头脚本\n\n| 镜号 | 景别 | 时长 | 画面 | 口播 | 分镜图 |`
    await writeText(
      names.board,
      `${heading}\n| --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`
    )
  }
  await writeText(names.guide, guideText(production, names))
  return { path: target, files, hashes, backups }
}

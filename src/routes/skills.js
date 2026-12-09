// Skill 接口：从真实数据提炼写作规则、导出成 DeepSeek Harness Skill。
import { tr } from '../i18n.js'
import { exportSkill, proposeRules } from '../learn.js'
import { applyOps } from '../ops.js'
import { dshHome } from '../store.js'
import { json } from '../web-utils.js'

export async function skillsLearnRoute(store, res) {
  const proposals = proposeRules(await store.read())
  if (!proposals.length) return json(res, 200, { added: 0, state: await store.read() })
  const state = await store.mutate(tr('从数据中学习'), (draft) => {
    // 只用示例数据算出来的建议也算示例，清空示例时一起清掉，也不会被导出
    const fromSamples = !draft.metrics.some((metric) => !metric.sample)
    const { receipts } = applyOps(
      draft,
      proposals.map((row) => ({ op: 'add_skill', ...row, status: 'proposed' }))
    )
    if (fromSamples)
      for (const receipt of receipts) {
        const skill = draft.skills.find((row) => row.id === receipt?.target)
        if (skill) skill.sample = true
      }
    return draft
  })
  return json(res, 200, { added: proposals.length, state })
}

export async function skillsExportRoute(store, res) {
  const state = await store.read()
  const result = await exportSkill(state, dshHome())
  const next = await store.mutate(
    '导出 Skill',
    (draft) => {
      applyOps(
        draft,
        draft.skills
          .filter((s) => !s.sample && s.status === 'active')
          .map((s) => ({ op: 'update_skill', id: s.id, status: 'exported' }))
      )
      return draft
    },
    { undoable: false }
  )
  return json(res, 200, { ...result, state: next })
}

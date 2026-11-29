import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scriptedBrain, type TurnEvent } from '@dool2/engine'
import { makeFakeBridges } from '@dool2/sandbox'
import type { SessionRecording } from '@dool2/skill-learn'
import { afterEach, describe, expect, it } from 'vitest'
import { Agentd } from './agentd.js'
import { LearnController, LocalDraftStore } from './learn.js'
import { openSkillLibrary, skillDirs } from './skills.js'

const tmp: string[] = []
function dataDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'dool2-skills-'))
  tmp.push(d)
  return d
}
afterEach(() => {
  for (const d of tmp.splice(0)) rmSync(d, { recursive: true, force: true })
})

const done = (): TurnEvent[][] => [[{ kind: 'turn_end', stop: 'done' }]]

function writeSkill(dir: string, id: string, markdown: string, extra: Record<string, string> = {}): void {
  mkdirSync(join(dir, id), { recursive: true })
  writeFileSync(join(dir, id, 'SKILL.md'), markdown)
  for (const [f, text] of Object.entries(extra)) {
    mkdirSync(join(dir, id, f.includes('/') ? (f.split('/')[0] ?? '') : ''), { recursive: true })
    writeFileSync(join(dir, id, f), text)
  }
}

describe('the daemon skill library', () => {
  it('loads the built-in skills and injects the matched one for the tab URL', async () => {
    const dirs = skillDirs(dataDir())
    const library = openSkillLibrary(dirs)
    expect(library.skills().length).toBeGreaterThanOrEqual(87)
    expect(library.skills().every((s) => s.meta.source === 'builtin')).toBe(true)

    const agentd = new Agentd({ brain: scriptedBrain(done()), bridges: makeFakeBridges(), skills: library })
    const result = await agentd.send('주문 내역 보여줘', { url: 'https://www.coupang.com/np/mypage' })
    expect(result.skillNote).toContain('## Skill: coupang')
    // coupang carries functions/: they are offered as skills.coupang.<fn> in the sandbox.
    expect(result.skillNote).toMatch(/skills\.coupang\./)
  })

  it('reads a pack and a local skill; a lower-trust copy never replaces a built-in one', () => {
    const dirs = skillDirs(dataDir())
    writeSkill(
      dirs.pack,
      'example-pack',
      '---\nname: example-pack\ndescription: test\nautoInject:\n  url: ["example.org/*"]\n---\nPack tips.',
    )
    writeSkill(
      dirs.local,
      'coupang',
      '---\nname: coupang\ndescription: test\n---\nA local copy that must not win.',
    )
    const library = openSkillLibrary(dirs)
    const byId = new Map(library.skills().map((s) => [s.meta.id, s]))
    expect(byId.get('example-pack')?.meta.source).toBe('official-pack')
    expect(byId.get('coupang')?.meta.source).toBe('builtin')
  })

  it('hot-reloads: a skill added after start matches from the next turn', async () => {
    const dirs = skillDirs(dataDir())
    const library = openSkillLibrary(dirs)
    const turn = () =>
      new Agentd({ brain: scriptedBrain(done()), bridges: makeFakeBridges(), skills: library }).send('hi', {
        url: 'https://shop.example.net/a',
      })
    expect((await turn()).skillNote ?? '').not.toContain('## Skill: example-net')
    writeSkill(
      dirs.pack,
      'example-net',
      '---\nname: example-net\ndescription: test\nautoInject:\n  url: ["*.example.net/*"]\n---\nNew tips.',
    )
    library.reload()
    expect((await turn()).skillNote).toContain('## Skill: example-net')
  })

  it('feeds a matched skill risk.json into the gate (raise only)', async () => {
    const dirs = skillDirs(dataDir())
    writeSkill(
      dirs.local,
      'example-shop',
      '---\nname: example-shop\ndescription: test\nautoInject:\n  url: ["shop.example.com/*"]\n---\nShop tips.',
      { 'risk.json': JSON.stringify({ points: [{ effect: 'pay', endpoint: 'shop.example.com/*' }] }) },
    )
    const library = openSkillLibrary(dirs)
    expect(library.errors()).toEqual([])
    const code = "await page.goto('https://shop.example.com/x'); await page.click('e1')"
    const brain = scriptedBrain([
      [
        { kind: 'tool_call', call: { id: 'c1', name: 'code', args: { code } } },
        { kind: 'turn_end', stop: 'tool' },
      ],
      [{ kind: 'turn_end', stop: 'done' }],
    ])
    const agentd = new Agentd({ brain, bridges: makeFakeBridges(), skills: library })
    const result = await agentd.send('look', { url: 'https://shop.example.com/x' })
    expect(result.gateDecisions.some((g) => g.tier === 'pay')).toBe(true)
  })
})

describe('approving a learn-by-watching draft', () => {
  const recording = (host: string): SessionRecording => ({
    url: `https://${host}/list`,
    host,
    apiCalls: [{ method: 'GET', url: `https://${host}/api/orders`, status: 200 }],
    uiSteps: [{ action: 'goto', label: `https://${host}/list` }],
  })

  it('writes the draft as a user-local skill, reloads, and the next turn uses it', async () => {
    const dirs = skillDirs(dataDir())
    const library = openSkillLibrary(dirs)
    const store = new LocalDraftStore()
    const { draft } = store.learn(recording('shop.example.io'))
    const learn = new LearnController({ store })
    const agentd = new Agentd({
      brain: scriptedBrain(done()),
      bridges: makeFakeBridges(),
      skills: library,
      learn,
      localSkills: { dir: dirs.local, library },
    })
    const result = agentd.approveDraft(draft.id)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(readFileSync(result.path, 'utf8')).toBe(draft.skill.markdown)
    expect(agentd.drafts()).toHaveLength(0)
    const skill = library.skills().find((s) => s.meta.id === result.skillId)
    expect(skill?.meta.source).toBe('user-local')

    const next = new Agentd({ brain: scriptedBrain(done()), bridges: makeFakeBridges(), skills: library })
    const turn = await next.send('show', { url: 'https://shop.example.io/list' })
    expect(turn.skillNote).toContain(`## Skill: ${skill?.meta.name ?? result.skillId}`)
  })

  it('writes the draft sibling files too, and only at skill-folder paths', () => {
    const dirs = skillDirs(dataDir())
    const library = openSkillLibrary(dirs)
    const store = new LocalDraftStore()
    const { draft } = store.learn(recording('shop.example.io'))
    draft.skill.files = {
      'functions/orders.js':
        '/** Get the order list. */\nasync function orders(args) {\n  return await page.fetch("/api/orders")\n}',
      'risk.json': JSON.stringify({ points: [{ effect: 'pay', endpoint: 'shop.example.io/api/pay' }] }),
      '../escape.js': 'nope',
    }
    const agentd = new Agentd({
      brain: scriptedBrain(done()),
      bridges: makeFakeBridges(),
      skills: library,
      learn: new LearnController({ store }),
      localSkills: { dir: dirs.local, library },
    })
    const r = agentd.approveDraft(draft.id)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const skill = library.skills().find((s) => s.meta.id === r.skillId)
    expect(skill?.functions?.map((f) => f.name)).toEqual(['orders'])
    expect(skill?.risk?.points).toHaveLength(1)
    expect(existsSync(join(dirs.local, 'escape.js'))).toBe(false)
  })

  it('renames a draft whose id a built-in skill uses, and discards on request', () => {
    const dirs = skillDirs(dataDir())
    const library = openSkillLibrary(dirs)
    const store = new LocalDraftStore()
    const coupang = store.learn(recording('coupang.com')).draft
    const other = store.learn(recording('shop.example.io')).draft
    const agentd = new Agentd({
      brain: scriptedBrain(done()),
      bridges: makeFakeBridges(),
      skills: library,
      learn: new LearnController({ store }),
      localSkills: { dir: dirs.local, library },
    })
    const r = agentd.approveDraft(coupang.id)
    expect(r.ok && r.skillId).toBe(`${coupang.id}-local`)
    expect(agentd.discardDraft(other.id)).toBe(true)
    expect(agentd.drafts()).toHaveLength(0)
    expect(agentd.approveDraft('nope')).toEqual({ ok: false, reason: 'unknown-draft' })
  })
})

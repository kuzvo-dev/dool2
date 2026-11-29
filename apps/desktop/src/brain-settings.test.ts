import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrainChoice, BrainOption } from '@dool2/agentd'
import { scriptedBrain } from '@dool2/engine'
import { afterEach, describe, expect, it } from 'vitest'
import { BrainSettings, type KeySealer } from './brain-settings.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

// A stand-in keychain: reversible, and visibly not the plain key.
const sealer: KeySealer = {
  available: () => true,
  seal: (p) => Buffer.from(`sealed:${p}`).toString('base64'),
  open: (s) =>
    Buffer.from(s, 'base64')
      .toString()
      .replace(/^sealed:/, ''),
}

function settings(installed: BrainChoice[]) {
  const dataDir = mkdtempSync(join(tmpdir(), 'dool2-brain-'))
  dirs.push(dataDir)
  const built: { choice: BrainChoice; key?: string }[] = []
  const make = () =>
    new BrainSettings({
      dataDir,
      sealer,
      detect: async (hasKey): Promise<BrainOption[]> => [
        { id: 'claude', state: installed.includes('claude') ? 'ready' : 'missing' },
        { id: 'codex', state: installed.includes('codex') ? 'ready' : 'missing', experimental: true },
        { id: 'pi', state: hasKey ? 'ready' : 'needs-key' },
        { id: 'demo', state: 'ready' },
      ],
      build: (choice, key) => {
        built.push({ choice, ...(key ? { key } : {}) })
        return { ...scriptedBrain([]), label: choice }
      },
    })
  return { dataDir, built, make }
}

describe('BrainSettings', () => {
  it('starts on Claude Code when it is installed and signed in, else on the demo', async () => {
    expect((await settings(['claude']).make().start()).choice).toBe('claude')
    expect((await settings([]).make().start()).choice).toBe('demo')
  })

  it('switches from the screen, saves the choice, and keeps it after a restart', async () => {
    const h = settings(['claude', 'codex'])
    const s = h.make()
    const brain = await s.start()
    expect(await s.choose('codex')).toEqual({ ok: true })
    expect(brain.choice).toBe('codex')
    expect(brain.real).toBe(true)
    expect((await h.make().start()).choice).toBe('codex')
  })

  it('refuses a program that is not ready, and the API path without a key', async () => {
    const s = settings(['claude']).make()
    await s.start()
    expect(await s.choose('codex')).toEqual({ ok: false, error: 'not-ready' })
    expect(await s.choose('pi')).toEqual({ ok: false, error: 'needs-key' })
    expect((await s.screen()).current).toBe('claude')
  })

  it('seals the API key, never shows it on the screen, and hands it only to the brain', async () => {
    const h = settings([])
    const s = h.make()
    await s.start()
    expect(await s.choose('pi', '  sk-test-123  ')).toEqual({ ok: true })
    const file = readFileSync(join(h.dataDir, 'desktop', 'brain.json'), 'utf8')
    expect(file).not.toContain('sk-test-123')
    expect(JSON.stringify(await s.screen())).not.toContain('sk-test')
    expect(h.built.at(-1)).toEqual({ choice: 'pi', key: 'sk-test-123' })
  })

  it('does not save a key without a keychain', async () => {
    const h = settings([])
    const s = new BrainSettings({
      dataDir: h.dataDir,
      sealer: { ...sealer, available: () => false },
      detect: async () => [{ id: 'demo', state: 'ready' }],
      build: () => scriptedBrain([]),
    })
    await s.start()
    expect(await s.choose('pi', 'sk-x')).toEqual({ ok: false, error: 'no-keychain' })
  })
})

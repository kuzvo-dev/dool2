import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { builtinSkillsDir } from '@dool2/skills'
import { describe, expect, it } from 'vitest'
import { connectionsProvider } from './connections.js'
import { InMemoryVault } from './vault.js'

describe('the phone connections list (ADR 0014)', () => {
  const dirs = { builtin: builtinSkillsDir(), pack: join(mkdtempSync(join(tmpdir(), 'pack-')), 'none') }

  it('lists the shipped service cards, local first-class for Korea', () => {
    const list = connectionsProvider({ dirs, region: 'KR' })()
    expect(list.length).toBeGreaterThan(50)
    const coupang = list.find((c) => c.card.id === 'coupang')
    expect(coupang?.local).toBe(true)
    expect(coupang?.connectedAt).toBeUndefined()
  })

  it('a stored login for the site counts as connected, with a masked account only', () => {
    const vault = new InMemoryVault([])
    vault.upsertLogin({ site: 'www.coupang.com', username: 'minji@example.com', password: 'pw-not-shown' })
    const list = connectionsProvider({ dirs, vault, region: 'KR' })()
    const coupang = list.find((c) => c.card.id === 'coupang')
    expect(coupang?.connectedAt).toBeTruthy()
    expect(coupang?.signedInAs).toBe('m***@example.com')
    expect(JSON.stringify(list)).not.toContain('pw-not-shown')
    expect(list.find((c) => c.card.id === 'gmarket')?.connectedAt).toBeUndefined()
  })
})

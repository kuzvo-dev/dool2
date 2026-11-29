// A login the person enters on the phone follows the vault's normal default (`while-unlocked`), so it does not fill
// while the vault is locked; only an explicit choice sent with it (e.g. `always`) changes that.

import type { PageBridge, PageSnapshot } from '@dool2/sandbox'
import { describe, expect, it } from 'vitest'
import { InMemoryVault, makeVaultBridge } from './vault.js'

function loginPage(filled: string[]): PageBridge {
  return {
    async snapshot(): Promise<PageSnapshot> {
      return {
        url: 'https://nid.naver.com/login',
        title: 'Sign in',
        nodes: [
          { ref: 'u1', role: 'textbox', name: 'Email' },
          { ref: 'p1', role: 'textbox', name: 'Password' },
        ],
      }
    },
    async fetch() {
      return { status: 200, headers: {}, body: '' }
    },
    async goto() {},
    async click() {},
    async type() {},
    async press() {},
    async fill(ref: string) {
      filled.push(ref)
    },
  }
}

describe('phone-entered login access policy', () => {
  it('defaults to the account default: no per-item override, and no fill while the vault is locked', async () => {
    const vault = new InMemoryVault([])
    const id = vault.upsertLogin({ site: 'nid.naver.com', username: 'me', password: 'pw' })
    expect(vault.find(id)?.accessPolicy).toBeUndefined()
    const filled: string[] = []
    const bridge = makeVaultBridge(vault, { page: loginPage(filled), level: () => 'ask' })
    await expect(bridge.fillLogin(id)).rejects.toThrow(/may not be filled/)
    expect(filled).toHaveLength(0)
    vault.unlock()
    await bridge.fillLogin(id)
    expect(filled.length).toBeGreaterThan(0)
  })

  it('an explicit choice from the phone is kept, also when it updates an existing login', () => {
    const vault = new InMemoryVault([])
    const id = vault.upsertLogin({
      site: 'nid.naver.com',
      username: 'me',
      password: 'pw',
      accessPolicy: 'always',
    })
    expect(vault.find(id)?.accessPolicy).toBe('always')
    vault.upsertLogin({ site: 'nid.naver.com', username: 'me', password: 'pw2', accessPolicy: 'never' })
    expect(vault.find(id)?.accessPolicy).toBe('never')
    // an update without a choice leaves the earlier choice alone
    vault.upsertLogin({ site: 'nid.naver.com', username: 'me', password: 'pw3' })
    expect(vault.find(id)?.accessPolicy).toBe('never')
  })
})

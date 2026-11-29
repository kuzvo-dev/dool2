// The vault, saved. A PersistentVault is the same InMemoryVault the bridges and the phone link use, loaded from the
// daemon store at start and written back (secrets sealed, see store.ts) after every change, so a login the person
// saved is still there after a restart. It subclasses rather than edits the vault so the in-memory behavior, gates and
// masking stay exactly as tested; it only adds the write-through.

import type { AgentAccessPolicy } from '@dool2/vault'
import type { DaemonStore } from './store.js'
import { InMemoryVault, type InMemoryVaultOptions } from './vault.js'

export class PersistentVault extends InMemoryVault {
  readonly #store: DaemonStore

  /** Load the vault from `store` (empty on first run, never the demo seed) and keep it written through. */
  constructor(store: DaemonStore, opts: Omit<InMemoryVaultOptions, 'itemTimes'> = {}) {
    const rows = store.vaultItems()
    const times = new Map(rows.map((r) => [r.item.id, r.times]))
    super(
      rows.map((r) => r.item),
      { ...opts, itemTimes: (id) => times.get(id) },
    )
    this.#store = store
  }

  #save(): void {
    this.#store.saveVault(this.all(), (id) => this.itemTimes(id))
  }

  override upsertLogin(input: Parameters<InMemoryVault['upsertLogin']>[0]): string {
    const id = super.upsertLogin(input)
    this.#save()
    return id
  }

  override setLogin(id: string, patch: { username?: string; password?: string }): boolean {
    const ok = super.setLogin(id, patch)
    if (ok) this.#save()
    return ok
  }

  override delete(id: string): boolean {
    const ok = super.delete(id)
    if (ok) this.#save()
    return ok
  }

  override setItemPolicy(id: string, policy: AgentAccessPolicy | undefined): void {
    super.setItemPolicy(id, policy)
    this.#save()
  }

  override reveal(id: string): { username: string; password: string } | undefined {
    const secret = super.reveal(id)
    if (secret) this.#save() // last-used time
    return secret
  }

  override recordFill(id: string, kind: 'login' | 'totp' | 'payment-pin'): void {
    super.recordFill(id, kind)
    this.#save()
  }
}

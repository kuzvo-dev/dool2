// The connections list the phone shows (ADR 0014, 0041): one item per service card that ships with a skill
// (`<skill>/connect.json`, built-in or from the official pack), marked connected when the vault holds a login for its
// site. The phone link adds the person's own marks on top (the `connected` table). Nothing secret is in an item: the
// account is the masked username the vault list already shows.
import { type Region, servesRegion } from '@dool2/i18n'
import type { ConnectionItem } from '@dool2/protocol/connect'
import { loadConnectCards } from '@dool2/skills'
import type { SkillDirs } from './skills.js'
import type { InMemoryVault } from './vault.js'

export interface ConnectionsOptions {
  /** Where the cards come from: the built-in skills, then the official pack (later replaces earlier). */
  dirs: Pick<SkillDirs, 'builtin' | 'pack'>
  /** The vault: a stored login for a card's site counts as connected. */
  vault?: Pick<InMemoryVault, 'phoneEntries'>
  /** The person's region; services for other regions go under "Other regions" on the phone. */
  region?: Region
}

/** Build the provider the phone link reads at call time (so a newly installed pack is seen). */
export function connectionsProvider(opts: ConnectionsOptions): () => ConnectionItem[] {
  return () => {
    const logins = opts.vault?.phoneEntries() ?? []
    return loadConnectCards([opts.dirs.builtin, opts.dirs.pack]).map((card): ConnectionItem => {
      const login = card.site ? logins.find((l) => sameSite(l.origin, card.site as string)) : undefined
      return {
        card,
        local: servesRegion(card.regions, opts.region),
        ...(login ? { connectedAt: login.createdAt, via: 'vault' } : {}),
        ...(login?.username ? { signedInAs: mask(login.username) } : {}),
      }
    })
  }
}

/** Whether a stored login's origin is the card's site or one of its subdomains. */
function sameSite(origin: string, site: string): boolean {
  let host = ''
  try {
    host = new URL(origin).host.toLowerCase()
  } catch {
    return false
  }
  return host === site || host.endsWith(`.${site}`)
}

/** "f***@mail.com" / "a***z": enough to tell accounts apart, never the whole id. */
function mask(v: string): string {
  const at = v.indexOf('@')
  if (at > 0) return `${v.slice(0, 1)}***${v.slice(at)}`
  return v.length <= 2 ? '**' : `${v.slice(0, 1)}***${v.slice(-1)}`
}

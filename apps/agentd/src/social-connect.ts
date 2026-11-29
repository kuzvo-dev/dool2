// One-tap sign-in from the phone's connect card (ADR 0084): the provider's own sign-in screen is handed to the person.
// Dool2 opens the service's sign-in page in a tab of its own, presses the provider's button when the card lists that
// provider, and hands the tab over at once (ADR 0056). The person signs in on the remote screen; Dool2 never sees or
// types the provider password. When they say they are done, Dool2 reads the page once for signs of being signed in
// (the card's own words, else common "log out" words) and only then counts the service as connected.
import { type ConnectCard, connectUrl, type SocialProvider, socialLabel } from '@dool2/protocol/connect'
import type { HandoffController, HandoffEnd } from './handoff.js'

export type SocialStart =
  | { ok: true; tabId: number; done: Promise<HandoffEnd> }
  | { ok: false; reason: 'not-offered' | 'no-site' | 'no-browser' | 'failed' }

/** Open the sign-in page, press the provider button and hand the tab to the person. */
export async function startSocialSignIn(
  handoff: Pick<HandoffController, 'handNew'>,
  card: ConnectCard,
  provider: SocialProvider,
  reason: string,
): Promise<SocialStart> {
  if (!card.social?.includes(provider)) return { ok: false, reason: 'not-offered' }
  const url = card.loginUrl ?? connectUrl(card)
  if (!url) return { ok: false, reason: 'no-site' }
  return handoff.handNew({
    url,
    reason,
    why: 'identity',
    press: [socialLabel(provider, 'ko'), socialLabel(provider, 'en')],
  })
}

/** Whether the page text shows a signed-in person: the card's own words when it has them, else the common ones. */
export function looksSignedIn(
  text: string,
  card: Pick<ConnectCard, 'signedIn'>,
  common: readonly string[],
): boolean {
  const words = card.signedIn?.length ? card.signedIn : common
  const t = text.toLowerCase()
  return words.some((w) => t.includes(w.toLowerCase()))
}

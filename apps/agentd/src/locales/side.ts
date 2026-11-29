// User-facing copy for side chats on the store app (side-threads.ts, ADR 0082). Korean is the reference copy.
import type { Lang } from '@dool2/i18n'

export interface SideCopy {
  /** The title of a side chat until its first message names it. */
  newChat: string
}

const ko: SideCopy = { newChat: '새 대화' }
const en: SideCopy = { newChat: 'New chat' }

export function sideCopy(lang: Lang = 'ko'): SideCopy {
  return lang === 'en' ? en : ko
}

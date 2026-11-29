// Locale copy the API-key brain shows when the provider refuses a turn for a reason the user can act on (ADR 0029).
// Korean is the reference copy; English is complete. User-facing copy lives here, never inline in logic.

export type PiErrorLang = 'ko' | 'en'

export const piErrorText: Record<
  PiErrorLang,
  {
    rateLimit: (retryAfterSec: number | undefined) => string
    quota: string
    auth: string
  }
> = {
  ko: {
    rateLimit: (s) =>
      s
        ? `AI 사용 한도에 잠깐 걸렸어요. ${s}초쯤 뒤에 다시 말해 주세요.`
        : 'AI 사용 한도에 잠깐 걸렸어요. 조금 뒤에 다시 말해 주세요.',
    quota: 'API 키의 사용량이 다 떨어졌어요. 키를 만든 곳에서 결제나 한도를 확인한 뒤 다시 말해 주세요.',
    auth: 'API 키가 맞지 않거나 쓸 수 없는 상태예요. 설정에서 키를 확인해 주세요.',
  },
  en: {
    rateLimit: (s) =>
      s
        ? `I hit the AI usage limit for a moment. Please ask again in about ${s} seconds.`
        : 'I hit the AI usage limit for a moment. Please ask again in a little while.',
    quota:
      'The API key has run out of credit. Check billing or limits where you made the key, then ask again.',
    auth: 'The API key is wrong or cannot be used right now. Please check it in Settings.',
  },
}

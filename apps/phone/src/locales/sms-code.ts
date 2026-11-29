import { messages } from '@dool2/i18n'

/** "Use the code from my texts" under a code field (ADR 0084). */
export const smsCodeText = messages({
  ko: {
    fromTexts: '문자로 받은 번호 넣기',
    waiting: '문자를 기다리는 중… (누르면 그만)',
    none: '번호를 못 찾았어요 · 다시 누르기',
  },
  en: {
    fromTexts: 'Use the code from my texts',
    waiting: 'Waiting for the text… (tap to stop)',
    none: "Couldn't find a code · tap to try again",
  },
})

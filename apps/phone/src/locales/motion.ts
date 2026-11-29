import { messages } from '@dool2/i18n'

export const motionText = messages({
  ko: {
    holdAria: (label: string) => `${label} (꾹 누르기)`,
    holdHint: '꾹 누르고 있어 주세요',
    otpAria: (n: number) => `인증번호 ${n}자리`,
    otpDone: '넣었어요',
    otpGo: '넣기',
    take: '맡기기',
    later: '다음에',
  },
  en: {
    holdAria: (label: string) => `${label} (press and hold)`,
    holdHint: 'Press and hold',
    otpAria: (n: number) => `${n}-digit code`,
    otpDone: 'Entered',
    otpGo: 'Enter',
    take: 'Hand it over',
    later: 'Not now',
  },
})

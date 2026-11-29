// User-facing copy for the Electron main process (window title, tray-less app name). Korean is the reference copy
// (ADR 0029); English is complete. Code and comments stay English — only the copy values are Korean.

import type { Lang } from '@dool2/i18n'

export interface MainText {
  appName: string
  /** The tray menu (ADR 0064): the big stop, and opening the window. */
  trayStop: string
  trayOpen: string
  /** The OS user check prompt before forgetting the phone (ADR 0065). */
  forgetReason: string
}

const TEXT: Record<Lang, MainText> = {
  ko: {
    appName: '두리',
    trayStop: '두리 모두 멈추기',
    trayOpen: '두리 열기',
    forgetReason: '연결된 폰을 잊으려면 확인해 주세요',
  },
  en: {
    appName: 'Dool2',
    trayStop: 'Stop everything Dool2 is doing',
    trayOpen: 'Open Dool2',
    forgetReason: 'confirm forgetting the connected phone',
  },
}

export function mainText(lang: Lang): MainText {
  return TEXT[lang]
}

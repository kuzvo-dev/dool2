import { messages } from '@dool2/i18n'

export const mainCore = messages({
  ko: {
    paired: '연결됐어요. 이제 폰으로 부탁해 보세요',
    loginNeeded: '로그인이 필요해요',
    serviceConnected: (name: string) => `${name} 연결됐어요`,
    tapToOpen: (message: string) => `${message} 눌러서 열기`,
    doing: (title: string) => `${title} 중`,
  },
  en: {
    paired: 'Connected. You can now ask Dool2 from your phone',
    loginNeeded: 'Login needed',
    serviceConnected: (name: string) => `${name} is connected`,
    tapToOpen: (message: string) => `${message} Tap to open`,
    doing: (title: string) => `${title}…`,
  },
})

import { messages } from '@dool2/i18n'

/** Chip-signed changes from the phone: vault edits, the spending cap, a new phone taking over (ADR 0043, 0077) */
export const chipText = messages({
  ko: {
    needsApp: '스토어에서 받은 두리 앱에서만 할 수 있어요',
    needsKeys: '이 폰에 아직 승인 키가 없어요. 폰에 화면 잠금을 설정하고 앱을 다시 열어 주세요',
    cancelled: '본인 확인을 취소했어요',
    signFailed: '폰 서명을 만들지 못했어요. 다시 해 주세요',
    vaultTitle: '금고 확인',
    vaultReveal: (name: string) => `${name} 비밀번호 보기`,
    vaultChange: (name: string) => `${name} 로그인 바꾸기`,
    vaultDelete: (name: string) => `${name} 로그인 지우기`,
    capRow: '결제 한도 (완전 자동)',
    capNone: '아직 없어요 · 정해 두면 그 안에서만 두리가 알아서 결제해요',
    capNow: (amount: string, period: 'day' | 'month', spent: string) =>
      `${period === 'day' ? '하루' : '한 달'} ${amount}원 · 이번에 ${spent}원 썼어요`,
    capChange: '바꾸기',
    capPrompt: (period: 'day' | 'month') =>
      `${period === 'day' ? '하루' : '한 달'} 결제 한도를 얼마로 할까요? (원, 숫자만)`,
    capInvalid: '금액을 숫자로 넣어 주세요',
    capConfirm: (amount: string, period: 'day' | 'month') =>
      `${period === 'day' ? '하루' : '한 달'} 결제 한도를 ${amount}원으로 할까요? 이 폰으로 확인해요.`,
    capTitle: '결제 한도 바꾸기',
    deviceTitle: '새 폰을 연결할까요?',
    deviceBody: (name: string) =>
      `${name}에서 두리와 연결하려고 해요. 허락하면 결제·보내기 승인은 그 폰에서 하고, 이 폰의 연결은 풀려요.`,
    deviceKey: (hash: string) => `새 폰 키 ${hash}`,
    deviceHold: '꾹 눌러 새 폰으로 옮기기',
    deviceMoved: '새 폰으로 옮겼어요',
    deviceReject: '거절',
    deviceSignTitle: '새 폰 연결 허락',
  },
  en: {
    needsApp: 'Only in the Dool2 app from the store',
    needsKeys: 'This phone has no approval key yet. Set a screen lock on the phone and open the app again',
    cancelled: 'Check cancelled',
    signFailed: "Couldn't sign on the phone. Try again",
    vaultTitle: 'Vault check',
    vaultReveal: (name: string) => `See the ${name} password`,
    vaultChange: (name: string) => `Change the ${name} login`,
    vaultDelete: (name: string) => `Delete the ${name} login`,
    capRow: 'Spending limit (full auto)',
    capNone: 'Not set · with a limit, Dool2 pays on its own only within it',
    capNow: (amount: string, period: 'day' | 'month', spent: string) =>
      `${amount} won a ${period === 'day' ? 'day' : 'month'} · ${spent} won spent so far`,
    capChange: 'Change',
    capPrompt: (period: 'day' | 'month') =>
      `New ${period === 'day' ? 'daily' : 'monthly'} spending limit? (won, digits only)`,
    capInvalid: 'Please enter the amount in digits',
    capConfirm: (amount: string, period: 'day' | 'month') =>
      `Set the ${period === 'day' ? 'daily' : 'monthly'} spending limit to ${amount} won? You confirm on this phone.`,
    capTitle: 'Change the spending limit',
    deviceTitle: 'Connect a new phone?',
    deviceBody: (name: string) =>
      `${name} wants to connect to Dool2. If you allow it, payment and sending approvals move to that phone and this one is disconnected.`,
    deviceKey: (hash: string) => `New phone key ${hash}`,
    deviceHold: 'Hold to move to the new phone',
    deviceMoved: 'Moved to the new phone',
    deviceReject: 'Decline',
    deviceSignTitle: 'Allow the new phone',
  },
})

// User-facing copy the v1-compat phone link (legacy-phone.ts) sends the shipped app in the `message` fields of its
// connect-result / login-done / vault replies (ADR 0029: user-facing copy lives in a locale file, not inline in
// code). Korean is the reference copy and English is complete. Default Korean, matching the Korean-first phone app
// and the Dool2 persona. This mirrors apps/daemon's locales/link.ts for the v2 daemon.

import type { Lang } from '@dool2/i18n'
import type { StopSummary } from '../agentd.js'
import type { PushKind } from '../app-push.js'

export interface PhoneCopy {
  /** One-tap sign-in could not start (no browser on this PC, or the page did not open). */
  socialNotReady: string
  /** The card does not offer that provider. */
  socialNotOffered: string
  /** The hand-off line for a one-tap sign-in (shown on the remote screen and the chat card). */
  socialReason: (provider: string, service: string) => string
  /** After Done, the page did not look signed in. */
  socialNotSignedIn: string
  /** Words a signed-in page usually shows, when the card names none (ADR 0014 `signedIn`). */
  signedInWords: string[]
  /** A connect `start` on a card that has no site to bind a login to. */
  connectCantStart: string
  /** A connect-login with no vault or an unknown service. */
  connectUnavailable: string
  /** A service was connected. */
  connected: string
  /** The login sheet's request has expired (no pending request matched). */
  loginExpired: string
  /** A login was stored in the vault. */
  loginSaved: string
  /** The vault is not available in this session (no real vault wired). */
  vaultUnavailable: string
  /** A vault item was deleted. */
  vaultDeleted: string
  /** No vault item matched the id. */
  vaultNoItem: string
  /** A vault item was saved. */
  vaultSaved: string
  /** A reveal was asked while the vault is locked. */
  vaultLocked: string
  /** A vault change or reveal came from a phone with no secure-chip key registered (an older app). */
  vaultNeedsChipKey: string
  /** A vault change or reveal whose phone signature did not check out (stale, reused or wrong). */
  vaultBadSignature: string
  /** The remote screen asked for a tab that is not handed to the person (Done was pressed, or the task stopped). */
  screenNotHanded: string
  /** The handed-over tab's picture could not be taken right now. */
  screenUnavailable: string
  /** What the big stop stopped, as one line in the chat; empty when there was nothing to stop. */
  stopped: (s: StopSummary) => string
  /** On an approval card: only the page named this recipient, not the person, contacts or the vault (ADR 0060). */
  pageOnlyRecipient: (recipient: string) => string
  severalRecipients: (recipients: string) => string
  /** A signed spending-cap change was applied (the amount is already formatted). */
  capSet: (amount: string, period: 'day' | 'month') => string
  /** A spending-cap change that is not a valid amount and period. */
  capInvalid: string
  /** A signed change (cap, device) from a phone with no secure-chip key registered. */
  needsChipKey: string
  /** A signed change whose signature did not check out (stale, reused or wrong). */
  badSignature: string
  /** The new phone now holds the payment key; this one is unpaired. */
  deviceMoved: (name: string) => string
  /** The person said no to the new phone. */
  deviceKept: string
  /** The device-change request is gone (expired or already answered). */
  deviceExpired: string
  /** The language of this copy (payment-method checks answer in it). */
  lang: Lang
  /** The level the PC now runs at (ADR 0047, 0083). */
  levelSet: (level: 'ask' | 'auto' | 'full') => string
  /** Full-auto asked for, but no spending cap is set yet. */
  levelNeedsCap: string
  /** The level change was refused by the PC's rules (the org, no paired phone). */
  levelRefused: string
  paySaved: string
  payTooMany: (max: number) => string
  /** Start over finished. */
  resetDone: (services: boolean) => string
  /** A problem report was kept in this file on the PC. */
  reportKept: (file: string) => string
  reportUnavailable: string
  /** A Feed / Goals / Library change the PC could not make (the reason is a short machine word). */
  lifeRefused: (reason: string) => string
  /** An approval card's amount as the phone shows it ("29,900원"). */
  amount: (krw: number) => string
  /** The generic wake-up line per notification kind (ADR 0080): never a label, amount, site or answer. */
  push: Record<PushKind, { title: string; body: string }>
}

const ko: PhoneCopy = {
  socialNotReady: '지금은 간편 로그인 화면을 열 수 없어요. 아이디·비밀번호로 연결해 주세요.',
  socialNotOffered: '이 서비스는 그 간편 로그인을 쓰지 않아요.',
  socialReason: (provider, service) =>
    `${provider}(으)로 ${service}에 로그인해 주세요. 다 되면 [로그인했어요]를 눌러 주세요.`,
  socialNotSignedIn: '아직 로그인되지 않은 것 같아요. 화면을 다시 열어 로그인해 주세요.',
  signedInWords: ['로그아웃', 'logout', 'log out', 'sign out'],
  connectCantStart: '이 서비스는 아직 연결을 시작할 수 없어요.',
  connectUnavailable: '지금은 이 서비스를 연결할 수 없어요.',
  connected: '연결했어요.',
  loginExpired: '로그인 요청이 만료됐어요.',
  loginSaved: '저장했어요.',
  vaultUnavailable: '금고를 쓸 수 없어요.',
  vaultDeleted: '지웠어요.',
  vaultNoItem: '해당 항목이 없어요.',
  vaultSaved: '저장했어요.',
  vaultLocked: '금고를 먼저 잠금 해제해 주세요.',
  vaultNeedsChipKey: '이 폰에서는 금고를 바꾸거나 비밀번호를 볼 수 없어요. 앱을 업데이트해 주세요.',
  vaultBadSignature: '폰 확인이 맞지 않아서 하지 않았어요. 다시 해 주세요.',
  screenNotHanded: '이 화면은 이제 두리가 쓰고 있어요.',
  screenUnavailable: '지금은 화면을 가져올 수 없어요. 잠시 뒤에 다시 열어 주세요.',
  stopped: (s) =>
    stoppedLine('멈췄어요: ', ', ', [
      [s.turn ? 1 : 0, () => '하던 일'],
      [s.tasks, (n) => `맡긴 일 ${n}개`],
      [s.approvals, (n) => `승인 요청 ${n}개`],
      [s.handoffs, (n) => `직접 해 달라던 화면 ${n}개`],
      [s.requests, (n) => `입력 요청 ${n}개`],
    ]),
  pageOnlyRecipient: (recipient: string) =>
    `받는 곳 ${recipient}은(는) 화면에만 적혀 있었어요. 말씀하신 적 없는 곳이니 꼭 확인해 주세요.`,
  severalRecipients: (recipients: string) =>
    `화면에 받는 곳이 여러 개(${recipients}) 적혀 있었어요. 말씀하신 적 없는 곳들이니 어디로 가는지 꼭 확인해 주세요.`,
  capSet: (amount, period) => `결제 한도를 ${period === 'day' ? '하루' : '한 달'} ${amount}원으로 정했어요.`,
  capInvalid: '한도 금액이 올바르지 않아요.',
  needsChipKey:
    '이 폰에는 아직 승인 키가 없어서 할 수 없어요. 폰에 화면 잠금을 설정하고 앱을 다시 열어 주세요.',
  badSignature: '폰 확인이 맞지 않아서 하지 않았어요. 다시 해 주세요.',
  deviceMoved: (name) => `이제 ${name}에서 승인해요. 이 폰의 연결은 풀렸어요.`,
  deviceKept: '새 폰 연결을 거절했어요. 이 폰에서 계속 승인해요.',
  deviceExpired: '새 폰 연결 요청이 지났어요. 새 폰에서 QR을 다시 찍어 주세요.',
  lang: 'ko',
  levelSet: (level) =>
    level === 'full'
      ? '이제 완전 자동이에요. 결제도 한도 안에서 두리가 해요.'
      : level === 'auto'
        ? '이제 알아서 해요. 결제·보내기는 계속 승인을 받아요.'
        : '이제 하나하나 물어봐요.',
  levelNeedsCap: '완전 자동은 결제 한도를 먼저 정해야 켤 수 있어요.',
  levelRefused: '이 PC에서는 그 단계로 바꿀 수 없어요.',
  paySaved: '결제 수단을 저장했어요.',
  payTooMany: (max) => `결제 수단은 ${max}개까지 저장할 수 있어요.`,
  resetDone: (services) =>
    services
      ? '처음부터 다시 시작해요. 대화, 기억, 연결 표시를 지웠어요. 금고와 폰 연결은 그대로예요.'
      : '처음부터 다시 시작해요. 대화와 기억을 지웠어요. 금고와 폰 연결은 그대로예요.',
  reportKept: (file) => `문제 기록을 PC에 남겼어요: ${file}`,
  reportUnavailable: '이 PC에서는 문제 기록을 남길 수 없어요.',
  lifeRefused: (reason) =>
    reason === 'schedule'
      ? '이 시간 설정은 아직 만들 수 없어요. 매일·매주·매달 몇 시, 또는 몇 시간마다로 정해 주세요.'
      : reason === 'no-plan'
        ? '이 일에는 단계가 없어요.'
        : reason === 'no-routines' || reason === 'not-here'
          ? '지금은 PC에서 이 일을 할 수 없어요.'
          : reason === 'not-found' || reason === 'no-routine'
            ? '이미 없어진 항목이에요.'
            : '하지 못했어요. 잠시 뒤에 다시 해 주세요.',
  amount: (krw) => `${krw.toLocaleString('ko-KR')}원`,
  push: {
    approval: { title: '승인이 필요해요', body: '두리가 기다리고 있어요. 열어서 확인해 주세요.' },
    ask: { title: '두리가 여쭤봐요', body: '열어서 답해 주세요.' },
    login: { title: '로그인이 필요해요', body: '열어서 로그인해 주세요.' },
    info: { title: '입력이 필요해요', body: '열어서 알려 주세요.' },
    handoff: { title: '직접 해 주세요', body: '두리가 할 수 없는 단계예요. 열어서 해 주세요.' },
    device: { title: '새 폰을 연결할까요?', body: '열어서 확인해 주세요.' },
    note: { title: '두리가 알려 드려요', body: '열어서 확인해 주세요.' },
    done: { title: '두리가 일을 마쳤어요', body: '열어서 결과를 확인해 주세요.' },
  },
}

const en: PhoneCopy = {
  socialNotReady:
    "The one-tap sign-in screen can't be opened right now. Please connect with an ID and password.",
  socialNotOffered: "This service doesn't use that one-tap sign-in.",
  socialReason: (provider, service) =>
    `Please sign in to ${service} with ${provider}. Press [I'm logged in] when you're done.`,
  socialNotSignedIn: "It doesn't look signed in yet. Please open the screen again and sign in.",
  signedInWords: ['logout', 'log out', 'sign out'],
  connectCantStart: "This service can't be connected yet.",
  connectUnavailable: "This service can't be connected right now.",
  connected: 'Connected.',
  loginExpired: 'That sign-in request expired.',
  loginSaved: 'Saved.',
  vaultUnavailable: 'The vault is not available.',
  vaultDeleted: 'Deleted.',
  vaultNoItem: 'No such item.',
  vaultSaved: 'Saved.',
  vaultLocked: 'Please unlock the vault first.',
  vaultNeedsChipKey: "Vault changes and passwords aren't available from this phone. Please update the app.",
  vaultBadSignature: "The phone check didn't match, so nothing was done. Please try again.",
  screenNotHanded: 'Dool2 is using this screen again.',
  screenUnavailable: "The screen can't be shown right now. Please open it again in a moment.",
  stopped: (s) =>
    stoppedLine('Stopped: ', ', ', [
      [s.turn ? 1 : 0, () => 'the current work'],
      [s.tasks, (n) => `${n} background task${n === 1 ? '' : 's'}`],
      [s.approvals, (n) => `${n} approval request${n === 1 ? '' : 's'}`],
      [s.handoffs, (n) => `${n} screen${n === 1 ? '' : 's'} handed to you`],
      [s.requests, (n) => `${n} sign-in or info request${n === 1 ? '' : 's'}`],
    ]),
  pageOnlyRecipient: (recipient: string) =>
    `Only the page named the recipient ${recipient}. You never mentioned it, so please check it's right.`,
  severalRecipients: (recipients: string) =>
    `The page named more than one recipient (${recipients}), none of them from you. Please check where this really goes.`,
  capSet: (amount, period) =>
    `The spending limit is now ${amount} won a ${period === 'day' ? 'day' : 'month'}.`,
  capInvalid: "That limit isn't a valid amount.",
  needsChipKey:
    "This phone has no approval key yet, so this can't be done. Set a screen lock on the phone and open the app again.",
  badSignature: "The phone check didn't match, so nothing was done. Please try again.",
  deviceMoved: (name) => `Approvals now go to ${name}. This phone is no longer connected.`,
  deviceKept: 'You turned down the new phone. Approvals stay on this phone.',
  deviceExpired: 'That new-phone request has expired. Scan the QR again on the new phone.',
  lang: 'en',
  levelSet: (level) =>
    level === 'full'
      ? 'Full-auto is on. Dool2 pays too, within the limit.'
      : level === 'auto'
        ? 'Dool2 now goes ahead on its own. Payments and sending still need your approval.'
        : 'Dool2 now asks you before each step.',
  levelNeedsCap: 'Set a spending limit first to turn on full-auto.',
  levelRefused: "This PC can't switch to that level.",
  paySaved: 'Payment methods saved.',
  payTooMany: (max) => `You can keep up to ${max} payment methods.`,
  resetDone: (services) =>
    services
      ? 'Starting over: the chat, memory and connection marks are gone. The vault and this phone stay connected.'
      : 'Starting over: the chat and memory are gone. The vault and this phone stay connected.',
  reportKept: (file) => `The problem report is kept on the PC: ${file}`,
  reportUnavailable: "This PC can't keep a problem report.",
  lifeRefused: (reason) =>
    reason === 'schedule'
      ? "That timing can't be set up yet. Pick a time every day, week or month, or every few hours."
      : reason === 'no-plan'
        ? 'This job has no steps.'
        : reason === 'no-routines' || reason === 'not-here'
          ? "The PC can't do this right now."
          : reason === 'not-found' || reason === 'no-routine'
            ? "That item isn't there any more."
            : "That didn't work. Please try again in a moment.",
  amount: (krw) => `₩${krw.toLocaleString('en-US')}`,
  push: {
    approval: { title: 'Approval needed', body: 'Dool2 is waiting. Open to check.' },
    ask: { title: 'Dool2 has a question', body: 'Open to answer.' },
    login: { title: 'Sign-in needed', body: 'Open to sign in.' },
    info: { title: 'Dool2 needs something', body: 'Open to fill it in.' },
    handoff: { title: 'Please do this step', body: "Dool2 can't do this part. Open to do it." },
    device: { title: 'Connect a new phone?', body: 'Open to check.' },
    note: { title: 'News from Dool2', body: 'Open to see it.' },
    done: { title: 'Dool2 finished', body: 'Open to see the result.' },
  },
}

/** "Stopped: a, b, c" from the parts that were not zero; empty when nothing was running. */
function stoppedLine(head: string, sep: string, parts: [number, (n: number) => string][]): string {
  const said = parts.filter(([n]) => n > 0).map(([n, word]) => word(n))
  return said.length ? head + said.join(sep) : ''
}

/** The phone-link copy for a language (default Korean, the reference copy). */
export function phoneCopy(lang: Lang = 'ko'): PhoneCopy {
  return lang === 'en' ? en : ko
}

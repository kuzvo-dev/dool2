// The seeded demo card (offline mode), so the phone app renders a full approval screen with no live daemon — which is
// also what the smoke screenshot captures. It is a REAL, signable ApprovalNeeded (a valid envelope + its hash), so the
// device key signs it for real in the demo; there is just no daemon to post the signature to.
//
// The data is GENERIC on purpose (repo rule: no other companies' product names in app screens). It reads as a train
// booking without naming a rail operator or a card brand, and every would-be secret is masked ("····4821").
// This is a `locales/` file, so the Korean display copy lives here.

import type { AskCard } from '@dool2/core'
import type { Lang } from '@dool2/i18n'
import type { PendingCard } from '../../lib/card.js'
import { hashEnvelopeHex } from '../../lib/webcrypto.js'

const COPY: Record<Lang, { service: string; label: string; rows: { key: string; value: string }[] }> = {
  ko: {
    service: '기차 예매',
    label: '기차표 결제',
    rows: [
      { key: '열차', value: '특급 101 · 11/16(월) 09:00' },
      { key: '구간', value: '서울 → 부산 · 2시간 38분' },
      { key: '좌석', value: '7호차 12A · 창가' },
      { key: '결제', value: '저장된 카드 ····4821' },
    ],
  },
  en: {
    service: 'Train booking',
    label: 'Train ticket',
    rows: [
      { key: 'Train', value: 'Express 101 · Mon 11/16 09:00' },
      { key: 'Route', value: 'Seoul → Busan · 2h 38m' },
      { key: 'Seat', value: 'Car 7, 12A · window' },
      { key: 'Card', value: 'Saved card ····4821' },
    ],
  },
}

/** A seeded, signable pay card for offline/demo mode. `source` is just the service; the app appends the "pays from
 *  your Mac" tail from the locale. The envelope's hash is computed the real way (WebCrypto), so signing it produces a
 *  real signature. */
export async function demoCard(lang: Lang, opts: { pageOnlyRecipient?: boolean } = {}): Promise<PendingCard> {
  const copy = COPY[lang]
  const envelope = {
    tier: 'pay' as const,
    label: copy.label,
    amountKrw: 59_800,
    // The smoke's `recipient` screen: a transfer whose account only the page named (ADR 0060). Sample number.
    ...(opts.pageOnlyRecipient ? { recipient: '123-456-789012', recipientFrom: 'page' as const } : {}),
    nonce: 'demo-0000-0000-0000',
    createdAt: 0,
  }
  return {
    hash: await hashEnvelopeHex(envelope),
    envelope,
    source: copy.service,
    rows: copy.rows,
  }
}

/** A seeded hand-off for the smoke screenshot: a generic sign-in page with a robot check, drawn as an SVG still. */
const HANDOFF_COPY: Record<Lang, { reason: string; heading: string; check: string; button: string }> = {
  ko: {
    reason: '로봇이 아닌지 확인하는 단계예요. 체크 칸을 눌러 주세요.',
    heading: '로그인',
    check: '로봇이 아닙니다',
    button: '다음',
  },
  en: {
    reason: "This step checks you're not a robot. Please tap the check box.",
    heading: 'Sign in',
    check: "I'm not a robot",
    button: 'Next',
  },
}

export function demoHandoff(lang: Lang): {
  handoff: { id: string; tabId: number; reason: string; why: 'captcha'; owner: 'handedToPerson' }
  frame: string
} {
  const c = HANDOFF_COPY[lang]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="560" viewBox="0 0 360 560">
<rect width="360" height="560" fill="#ffffff"/>
<rect x="0" y="0" width="360" height="48" fill="#f0f2f5"/>
<text x="24" y="112" font-family="sans-serif" font-size="24" font-weight="700" fill="#111214">${c.heading}</text>
<rect x="24" y="140" width="312" height="44" rx="8" fill="none" stroke="#8b9099"/>
<rect x="24" y="200" width="312" height="44" rx="8" fill="none" stroke="#8b9099"/>
<rect x="24" y="276" width="312" height="76" rx="6" fill="#f9f9f9" stroke="#d3d3d3"/>
<rect x="44" y="300" width="28" height="28" rx="3" fill="#ffffff" stroke="#8b9099" stroke-width="2"/>
<text x="88" y="320" font-family="sans-serif" font-size="16" fill="#111214">${c.check}</text>
<rect x="24" y="384" width="312" height="48" rx="10" fill="#111214"/>
<text x="180" y="414" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="700" fill="#ffffff">${c.button}</text>
</svg>`
  return {
    handoff: { id: 'h1', tabId: 1, reason: c.reason, why: 'captcha', owner: 'handedToPerson' },
    frame: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
  }
}

/** A seeded card Dool2 puts to the person (ADR 0063), one of each kind, for the ask smoke screenshot. Generic data. */
export function demoAskCard(lang: Lang): AskCard {
  const ko = lang === 'ko'
  return {
    id: 'demo-ask',
    createdAt: 0,
    items: [
      {
        id: 'q1',
        kind: 'question',
        text: ko ? '몇 시 기차로 할까요?' : 'Which train?',
        options: ko ? ['08:00', '10:30', '13:00'] : ['08:00', '10:30', '13:00'],
        allowOther: false,
      },
      {
        id: 'q2',
        kind: 'scope',
        text: ko ? '카드 사용 내역을 봐도 될까요?' : 'May Dool2 read your card statements?',
        scope: ko ? 'card.example.com · 이번 달 · 보기만' : 'card.example.com · this month · read-only',
      },
      {
        id: 'q3',
        kind: 'confirm',
        text: ko ? '민아 님께 이렇게 보낼게요.' : 'Dool2 will send this to Mina.',
        draft: {
          kind: 'message',
          to: ko ? '민아' : 'Mina',
          body: ko ? '20일 10시 30분 기차로 갈게!' : 'Taking the 10:30 train on the 20th!',
        },
      },
    ],
  }
}

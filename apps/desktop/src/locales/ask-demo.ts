// A demo card for the smoke screenshot of the ask card (ADR 0063, AGENTS.md §2): one of each kind, made-up data, no
// real names. Korean lives in this `locales/` file (ADR 0029).

import type { AskCard } from '@dool2/core'
import type { Lang } from '@dool2/i18n'

export function demoAskCard(lang: Lang): AskCard {
  const ko = lang === 'ko'
  return {
    id: 'demo-ask',
    createdAt: 0,
    items: [
      {
        id: 'q1',
        kind: 'question',
        text: ko ? '12월 20일 부산행, 몇 시 기차로 할까요?' : 'Which train to Busan on Dec 20?',
        options: ko ? ['08:00 출발', '10:30 출발', '13:00 출발'] : ['08:00', '10:30', '13:00'],
        allowOther: false,
      },
      {
        id: 'q2',
        kind: 'scope',
        text: ko ? '카드 사용 내역을 봐도 될까요?' : 'May Dool2 read your card statements?',
        scope: ko ? 'card.example.com · 이번 달 내역 · 보기만' : 'card.example.com · this month · read-only',
      },
      {
        id: 'q3',
        kind: 'confirm',
        text: ko ? '민아 님께 이렇게 보낼게요.' : 'Dool2 will send this to Mina.',
        draft: {
          kind: 'message',
          to: ko ? '민아' : 'Mina',
          body: ko
            ? '20일 아침 10시 30분 기차로 갈게! 도착하면 연락할게.'
            : 'Taking the 10:30 train on the 20th! Will text when I arrive.',
        },
      },
    ],
  }
}

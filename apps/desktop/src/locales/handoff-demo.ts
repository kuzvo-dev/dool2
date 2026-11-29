// A demo hand-off for the smoke screenshot (DOOL2_SMOKE_VIEW=handoff, ADR 0056): the card Dool2 shows when it hands a
// tab to the person for a CAPTCHA, and a still of that tab (a generic sign-in page with a robot check, drawn as an
// SVG). Made-up data, no real product or company names (repo rule). The Korean copy lives in this `locales/` file.

import type { HandoffChange } from '@dool2/agentd'
import type { Lang } from '@dool2/i18n'

const COPY: Record<Lang, { reason: string; heading: string; check: string; button: string }> = {
  ko: {
    reason: '로봇이 아닌지 확인하는 단계예요. 체크 칸을 눌러 주세요.',
    heading: '로그인',
    check: '로봇이 아닙니다',
    button: '다음',
  },
  en: {
    reason: "This step checks you're not a robot. Please tick the check box.",
    heading: 'Sign in',
    check: "I'm not a robot",
    button: 'Next',
  },
}

export function demoHandoff(lang: Lang): { change: HandoffChange; frame: string } {
  const c = COPY[lang]
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="420" viewBox="0 0 640 420">
<rect width="640" height="420" fill="#ffffff"/>
<text x="200" y="80" font-family="sans-serif" font-size="26" font-weight="700" fill="#111214">${c.heading}</text>
<rect x="200" y="104" width="240" height="40" rx="8" fill="none" stroke="#8b9099"/>
<rect x="200" y="156" width="240" height="40" rx="8" fill="none" stroke="#8b9099"/>
<rect x="200" y="216" width="240" height="70" rx="6" fill="#f9f9f9" stroke="#d3d3d3"/>
<rect x="218" y="237" width="26" height="26" rx="3" fill="#ffffff" stroke="#8b9099" stroke-width="2"/>
<text x="258" y="256" font-family="sans-serif" font-size="15" fill="#111214">${c.check}</text>
<rect x="200" y="306" width="240" height="44" rx="10" fill="#111214"/>
<text x="320" y="334" text-anchor="middle" font-family="sans-serif" font-size="15" font-weight="700" fill="#ffffff">${c.button}</text>
</svg>`
  return {
    change: {
      type: 'start',
      view: { id: 'h1', tabId: 1, reason: c.reason, why: 'captcha', owner: 'handedToPerson', startedAt: 0 },
    },
    frame: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
  }
}

/**
 * 로또 당첨 번호: 로그인 없이 된다. 로또6/45 회차의 당첨 번호 6개와 보너스 번호, 추첨일, 등수별 총 당첨금·당첨 게임 수·1게임당 당첨금을 돌려준다. 회차를 비우면 가장 최근 회차다. '지난주'는 최근 회차, 'N주 전'은 최근 회차에서 N-1을 뺀 회차로 다시 부른다. 사용자 번호와 맞춰 보는 건 결과로 직접 비교한다(6개 1등, 5개+보너스 2등, 5개 3등, 4개 4등, 3개 5등). 산 번호를 모르면 dhlottery_my_tickets.
 * @draft converted from v1 skills/dhlottery/tools.json "results" (v1 status: 검증됨(2026-11-17, 최근 회차·지난 회차 번호와 등수별 당첨금, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.round] 회차 숫자 (예: 1250). 비우면 가장 최근 회차
 * returns round: string 회차
 * returns draw_date: string 추첨일 (예: 2026.11.07 추첨)
 * returns numbers: strings 당첨 번호 6개
 * returns bonus: string 보너스 번호
 * returns prizes: list 등수별 당첨
 */
async function results(args = {}) {
  const s = kit.scope(args, {"round":""})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.dhlottery.co.kr/lt645/result{{#round}}?ltEpsd={{round}}{{/round}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list ".swiper-slide-active .result-ball"; read the screen instead
  // v1 slept 500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted ".swiper-slide-active .result-infoWrap" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["draw"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted ".tbl-tbodyWrap .tbl-tr" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["prizes"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { round: kit.value("{{draw.0.round}}", s), draw_date: kit.value("{{draw.0.draw_date}}", s), numbers: kit.value("{{draw.0.numbers}}", s), bonus: kit.value("{{draw.0.bonus}}", s), prizes: kit.value("{{prizes}}", s), next: kit.fill("회차·추첨일·번호 6개와 보너스를 한 줄로, 1등 당첨 게임 수와 1게임당 금액(억 원 단위로)을 덧붙여 알려 줘요. 원한 회차와 round가 다르면 아직 추첨 전인 회차예요. 사용자 번호가 있으면 몇 개 맞았는지 직접 맞춰 봐요.", s), screen: s.__screen }
}

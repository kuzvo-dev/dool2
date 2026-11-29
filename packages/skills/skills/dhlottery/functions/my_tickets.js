/**
 * 구매·당첨 내역: 로그인한 사용자의 로또 구매·당첨 내역을 본다. '이번 주 로또 당첨됐어?', '지난달에 산 거 보여 줘'에 쓴다. 열어 둔 구매/당첨 내역 화면에서 기간을 골라 회차·구매일·게임 수·당첨 결과(낙첨·미추첨·등수와 금액)를 표로 읽어 정리한다. 번호를 맞춰 보려면 dhlottery_results와 함께 쓴다.
 * @draft converted from v1 skills/dhlottery/tools.json "my_tickets" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.period] 볼 기간 (기본 1개월) (1주일 | 1개월 | 3개월)
 */
async function my_tickets(args = {}) {
  const s = kit.scope(args, {"period":"1개월"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.dhlottery.co.kr/mypage/mylotteryledger", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장")) return kit.stop("동행복권 로그인이 필요해요. 연결하면 구매·당첨 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("동행복권 구매/당첨 내역 화면이에요. 조회 기간을 '{{period}}'(없으면 가장 가까운 기간)로 골라 조회하고, 목록에서 줄마다 구매일·복권 이름·회차·게임 수·당첨 결과(낙첨/미추첨/등수)·당첨금을 읽어 최근 것부터 짧은 표로 정리해요. 번호 상세가 필요하면 그 줄의 상세 보기만 열어 읽어요. 당첨금 수령·삭제 같은 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

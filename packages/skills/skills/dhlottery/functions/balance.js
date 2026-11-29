/**
 * 예치금 확인: 로그인한 사용자의 예치금 잔액과 최근 충전·사용 내역을 본다. '예치금 얼마 남았어?'에 쓴다. 충전·출금은 하지 않는다.
 * @draft converted from v1 skills/dhlottery/tools.json "balance" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function balance(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.dhlottery.co.kr/mypage/mndpChrgList", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장")) return kit.stop("동행복권 로그인이 필요해요. 연결하면 예치금을 바로 확인할 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("동행복권 예치금 사용내역 화면이에요. 화면 위쪽의 예치금(사용 가능 금액) 잔액과 최근 충전·구매 사용 내역 5줄(날짜·내용·금액)을 읽어 정리해요. 충전하기·출금신청은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

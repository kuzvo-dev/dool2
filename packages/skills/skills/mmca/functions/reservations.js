/**
 * 예약 보기: 로그인한 사용자의 국립현대미술관 전시 예약 내역을 본다. '예약한 전시 언제였지?'에 쓴다. 전시·관·날짜·시간·인원·상태를 정리한다. 예약 취소는 하지 않는다(취소는 사용자 승인 뒤 브라우저 도구로).
 * @draft converted from v1 skills/mmca/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://booking.mmca.go.kr/product/performance", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "MMCA 회원가입")) return kit.stop("국립현대미술관 로그인이 필요해요. 연결하면 예약 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("국립현대미술관 예약 사이트예요(로그인됨). 위 메뉴의 마이페이지 > 예약/신청 내역 > 전시로 가서 다가오는 예약부터 전시·관·날짜·관람 시간·인원·상태를 읽어 정리해요. 예약 번호는 끝 4자리만. 예약 취소는 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

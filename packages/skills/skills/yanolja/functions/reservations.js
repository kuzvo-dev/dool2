/**
 * 예약 내역: 로그인해야 된다. NOL(야놀자)에서 예약한 국내 숙소·레저·교통 예약 내역을 열어 다가오는 예약부터 숙소·상품 이름, 이용 날짜, 객실·권종, 인원, 금액, 상태(예약확정·이용완료·취소)를 정리한다. 변경·취소는 이 화면에서 사용자가 고른 예약을 열어 규정을 보여 준 뒤 승인받아야만 한다.
 * @draft converted from v1 skills/yanolja/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://nol.yanolja.com/member/mypage", s))
  screen = undefined
  screen = await kit.waitFor(page, "국내숙소/레저/교통")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "국내숙소/레저/교통", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  if (!(await kit.clickText(page, kit.fill("국내숙소/레저/교통", s)))) return kit.stop("Could not find 국내숙소/레저/교통 on the page", s)
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "비회원 예약조회|회원으로 예약한 경우 로그인|로그인 또는 회원가입")) return kit.stop("야놀자 로그인이 필요해요. 연결하면 예약 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("NOL(야놀자) 국내숙소/레저/교통 예약 내역 화면이에요. 다가오는 예약부터 줄마다 숙소·상품 이름, 이용 날짜(체크인~체크아웃), 객실·권종, 인원, 결제 금액, 상태를 읽어 짧게 정리해요. 예약 번호는 끝 4자리만 보여 줘요. 화면이 비어 있거나 로그인·비회원 조회 화면이면 로그인이 안 된 것: connect_ask('yanolja')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요). 취소 버튼은 사용자가 그 예약을 콕 집어 부탁하고 취소 규정·환불 금액을 browser_request_approval로 승인받기 전에는 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

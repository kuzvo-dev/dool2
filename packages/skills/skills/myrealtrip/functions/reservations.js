/**
 * 예약 확인: 로그인해야 된다. 마이리얼트립 '내 예약'을 열어 다가오는 예약부터 상품(투어·티켓·숙소·항공) 이름·이용 날짜·인원·금액·상태(확정·대기·취소)를 정리한다. 취소는 사용자가 그 예약을 콕 집어 부탁하고 환불 금액을 승인받아야만 한다.
 * @draft converted from v1 skills/myrealtrip/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.myrealtrip.com/reservations/list", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  try {
    screen = await kit.waitFor(page, "진짜 나다운 여행을|예약 내역|예정된 여행|예약이 없")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "진짜 나다운 여행을|파트너 신청하기|카카오로 시작하기")) return kit.stop("마이리얼트립 로그인이 필요해요. 연결하면 예약을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("마이리얼트립 내 예약 화면이에요. 다가오는 예약부터 상품 이름·이용 날짜·인원·금액·상태를 읽어 짧게 정리해요. 예약 번호는 끝 4자리만 보여 줘요. 로그인 화면이면 connect_ask('myrealtrip')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요). 취소 버튼은 사용자가 그 예약을 콕 집어 부탁하고 환불 금액을 browser_request_approval로 승인받기 전에는 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

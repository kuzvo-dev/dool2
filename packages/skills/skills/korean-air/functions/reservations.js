/**
 * 예약 확인: 로그인해야 한다. 대한항공 나의 예약 목록을 열어 다가오는 여정(예약번호 끝 몇 자리·편명·날짜·출발/도착 시각·공항·좌석 등급·발권 상태)을 정리한다. '다음 주 비행기 몇 시였지?', 취소 전 확인에 쓴다. 취소·변경은 여기서 하지 않는다(사용자가 원하면 그 화면까지 데려가 browser_request_approval).
 * @draft converted from v1 skills/korean-air/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.keyword] 특정 여정만 볼 때 도시·날짜 (예: 제주, 12월). 없으면 전체
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.koreanair.com/reservation/list", s))
  screen = undefined
  screen = await kit.waitFor(page, "로그인하시면 예약 목록|예약 목록|예약번호|예약 내역이 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "로그인하시면 예약 목록|예약 목록|예약번호|예약 내역이 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "로그인하시면 예약 목록")) return kit.stop("대한항공 예약을 보려면 먼저 대한항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("대한항공 나의 예약 화면이에요. 다가오는 여정을 위에서부터 읽어 편명·날짜·출발/도착 시각·공항·좌석 등급·탑승객 수·발권 상태(결제 완료/미결제·결제 기한)를 짧게 정리해요. 예약번호는 끝 2자리만 보여 줘요. '{{keyword}}'가 있으면 그 여정만 골라요. 자세한 내용이 필요하면 그 예약을 눌러 읽기만 해요. 취소·변경·환불 버튼은 누르지 않아요(사용자가 원하면 환불 예상 금액 화면까지 가서 browser_request_approval).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

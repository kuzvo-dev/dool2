/**
 * 예약 내역: 로그인해야 한다. 제주항공 예약 조회 화면을 열어 다가오는 여정(편명·날짜·출발/도착 시각·공항·인원·좌석 번호·결제 상태)을 정리한다. '다음 주 오사카 좌석 몇 번이야?'에 쓴다. 취소·변경은 하지 않는다.
 * @draft converted from v1 skills/jeju-air/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.keyword] 특정 여정만 볼 때 도시·날짜 (예: 오사카). 없으면 전체
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.jejuair.net/ko/ibe/mypage/viewReservationList.do", s))
  screen = undefined
  screen = await kit.waitFor(page, "빠른 로그인|회원전용 혜택|예약|여정")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "빠른 로그인|회원전용 혜택|예약|여정", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "빠른 로그인|회원전용 혜택을 받아보세요")) return kit.stop("제주항공 예약을 보려면 먼저 제주항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("제주항공 예약 조회 화면이에요. 다가오는 여정을 위에서부터 읽어 편명·날짜·출발/도착 시각·공항·인원·좌석 번호(지정했으면)·결제 상태를 짧게 정리해요. 예약번호는 끝 2자리만 보여 줘요. '{{keyword}}'가 있으면 그 여정만 골라요. 좌석 번호가 목록에 없으면 그 예약을 눌러 읽기만 해요. 취소·변경·환불 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

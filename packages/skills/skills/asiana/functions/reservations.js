/**
 * 예약 내역: 로그인해야 한다. 아시아나항공 예약 내역 화면을 열어 다가오는 여정(편명·날짜·시각·공항·좌석·결제 상태)을 정리한다. '하노이 예약 취소하면 얼마 돌려받아?'처럼 취소 전 확인에도 쓴다. 취소는 하지 않는다.
 * @draft converted from v1 skills/asiana/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://flyasiana.com/C/KR/KO/menu/id/CM201802220000728271", s))
  screen = undefined
  screen = await kit.waitFor(page, "아이디|비밀번호|예약 내역|예약번호")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "아이디|비밀번호|예약 내역|예약번호", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|아이디 찾기")) return kit.stop("아시아나항공 예약 내역을(를) 보려면 먼저 아시아나항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("아시아나항공 예약 화면이에요. 다가오는 여정을 위에서부터 읽어 편명·날짜·출발/도착 시각·공항·인원·좌석(지정했으면)·결제 상태를 짧게 정리해요. 예약번호는 끝 2자리만 보여 줘요. 취소·변경·환불 버튼은 누르지 않아요(사용자가 원하면 환불 예상 금액 화면까지 가서 browser_request_approval).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

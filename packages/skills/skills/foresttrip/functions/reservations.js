/**
 * 예약·추첨 확인: 로그인해야 한다. 숲나들e 마이페이지에서 예약 내역(휴양림·객실·날짜·결제 상태·결제 기한)과 추첨 신청·당첨 결과를 정리한다. '휴양림 예약 결제됐어?', '추첨 결과 나왔어?'에 쓴다. 취소는 하지 않는다.
 * @draft converted from v1 skills/foresttrip/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.foresttrip.go.kr/main.do?hmpgId=FRIP", s))
  screen = undefined
  screen = await kit.waitFor(page, "날짜선택|조회하기")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "날짜선택|조회하기", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "회원가입")) return kit.stop("숲나들e 예약을 보려면 먼저 숲나들e를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("숲나들e 첫 화면이에요(로그인됨). 마이페이지의 예약 내역과 추첨 신청 내역을 열어 다가오는 예약(휴양림·객실·날짜·결제 상태·결제 기한)과 추첨 결과(당첨/낙첨/발표 전, 당첨이면 결제 기한)를 짧게 정리해요. 결제 기한이 얼마 안 남았으면 먼저 알려요. 취소·결제 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

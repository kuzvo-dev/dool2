/**
 * 예약 내역: 로그인해야 된다. 여기어때 예약 내역을 열어 다가오는 예약부터 숙소 이름·객실·체크인/체크아웃·인원·결제 금액·상태(예약 확정·이용 완료·취소)를 정리한다. 취소는 사용자가 그 예약을 콕 집어 부탁하고 취소 규정을 승인받아야만 한다.
 * @draft converted from v1 skills/yeogi/tools.json "reservations" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function reservations(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.yeogi.com/profile/settings", s))
  screen = undefined
  screen = await kit.waitFor(page, "예약 내역")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "예약 내역", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  if (!(await kit.clickText(page, kit.fill("예약 내역", s)))) return kit.stop("Could not find 예약 내역 on the page", s)
  screen = undefined
  try {
    screen = await kit.waitFor(page, "로그인|이메일로 시작|카카오|예약 내역이 없|이용 예정|예약확정|예약 확정")
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "이메일로 시작하기|카카오로 시작하기|로그인/회원가입")) return kit.stop("여기어때 로그인이 필요해요. 연결하면 예약 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("여기어때 예약 내역 화면이에요. 다가오는 예약부터 줄마다 숙소 이름·객실·체크인~체크아웃·인원·결제 금액·상태를 읽어 짧게 정리해요. 예약 번호는 끝 4자리만 보여 줘요. 로그인 화면이면 connect_ask('yeogi')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요). 예약 취소 버튼은 사용자가 그 예약을 콕 집어 부탁하고 취소 규정·환불 금액을 browser_request_approval로 승인받기 전에는 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

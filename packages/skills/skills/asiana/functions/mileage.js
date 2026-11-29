/**
 * 마일리지: 로그인해야 한다. 아시아나클럽 화면을 열어 쓸 수 있는 마일리지, 소멸 예정 마일리지(날짜), 회원 등급을 정리한다.
 * @draft converted from v1 skills/asiana/tools.json "mileage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function mileage(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://flyasiana.com/C/KR/KO/menu/id/CM202510280002526703", s))
  screen = undefined
  screen = await kit.waitFor(page, "아이디|비밀번호|마일리지")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "아이디|비밀번호|마일리지", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|비밀번호 찾기|아이디 찾기")) return kit.stop("아시아나항공 마일리지을(를) 보려면 먼저 아시아나항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("아시아나항공 마일리지 화면이에요. 쓸 수 있는 마일리지, 소멸 예정 마일리지와 날짜, 회원 등급을 읽어 짧게 정리해요. '마일리지로 갈 수 있는 좌석'을 물었으면 마일리지 항공권 예약(마일리지 좌석 조회) 화면에서 그 노선·날짜의 남은 좌석만 읽어요. 읽기만 하고 예약·사용 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

/**
 * 마일리지 확인: 로그인해야 한다. 스카이패스 마일리지 화면을 열어 쓸 수 있는 마일리지, 소멸 예정 마일리지(날짜), 회원 등급을 정리한다.
 * @draft converted from v1 skills/korean-air/tools.json "mileage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function mileage(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.koreanair.com/my-mileage/overview", s))
  screen = undefined
  screen = await kit.waitFor(page, "아이디 저장|마일리지")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "아이디 저장|마일리지", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "아이디 저장|아이디 찾기")) return kit.stop("대한항공 마일리지를 보려면 먼저 대한항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("대한항공 스카이패스 마일리지 화면이에요. 쓸 수 있는 마일리지, 소멸 예정 마일리지와 날짜, 회원 등급(다음 등급까지 남은 것이 보이면 그것도)을 읽어 짧게 정리해요. 읽기만 하고 아무것도 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

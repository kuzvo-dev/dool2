/**
 * 포인트 확인: 로그인해야 한다. 제주항공 마이페이지를 열어 쓸 수 있는 J 포인트, 소멸 예정 포인트, 회원 등급, 쿠폰 수를 정리한다.
 * @draft converted from v1 skills/jeju-air/tools.json "points" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function points(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.jejuair.net/ko/member/mypage/main.do", s))
  screen = undefined
  screen = await kit.waitFor(page, "빠른 로그인|회원전용 혜택|포인트")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "빠른 로그인|회원전용 혜택|포인트", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "빠른 로그인|회원전용 혜택을 받아보세요")) return kit.stop("제주항공 포인트를 보려면 먼저 제주항공을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("제주항공 마이페이지예요. 쓸 수 있는 J 포인트, 소멸 예정 포인트와 날짜, 회원 등급, 쿠폰 수를 읽어 짧게 정리해요. 읽기만 하고 아무것도 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

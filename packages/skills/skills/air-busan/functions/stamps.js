/**
 * 스탬프 확인: 로그인해야 한다. 에어부산 FLY&STAMP 전체조회 화면을 열어 모은 스탬프 수, 소멸 예정 스탬프(날짜), 스탬프로 갈 수 있는 구간(필요 스탬프 수가 보이면)을 정리한다. '스탬프로 제주 갈 수 있어?'에 쓴다.
 * @draft converted from v1 skills/air-busan/tools.json "stamps" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function stamps(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.airbusan.com/web/individual/flynstamp/stamp", s))
  screen = undefined
  screen = await kit.waitFor(page, "회원 로그인|STAMP|스탬프")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "회원 로그인|STAMP|스탬프", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "회원 로그인|ID 저장")) return kit.stop("에어부산 스탬프를 보려면 먼저 에어부산을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("에어부산 나의 STAMP 화면이에요. 지금 쓸 수 있는 스탬프 수, 소멸 예정 스탬프와 날짜를 읽어요. 사용자가 특정 구간(예: 제주)을 물었으면 FLY&STAMP 안내의 구간별 필요 스탬프 수와 견줘 갈 수 있는지 알려 줘요. 읽기만 하고 구매·양도 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

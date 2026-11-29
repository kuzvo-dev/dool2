/**
 * 극장 찾기: 로그인 없이 된다. 지역의 CGV 극장 이름 목록을 예매 화면에서 읽어 돌려준다. 상영 시간을 찾을 때 극장 이름을 정확히 모르면 먼저 부른다. 받은 이름 그대로 cgv_showtimes의 theater에 넘긴다.
 * @draft converted from v1 skills/cgv/tools.json "theaters" (v1 status: 검증됨(2026-11-17, 서울·경기 극장 목록, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.region 지역 (서울 | 경기 | 인천 | 강원 | 대전/충청 | 대구 | 부산/울산 | 경상 | 광주/전라/제주)
 * returns theaters: list 극장
 */
async function theaters(args = {}) {
  const s = kit.scope(args, {"region":"서울"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://cgv.co.kr/cnm/movieBook", s))
  screen = undefined
  screen = await kit.waitFor(page, "극장을 선택해 주세요")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "극장을 선택해 주세요", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  if (!(await kit.clickText(page, kit.fill("극장을 선택해 주세요", s)))) return kit.stop("Could not find 극장을 선택해 주세요 on the page", s)
  screen = undefined
  screen = await kit.waitFor(page, "서울\\(\\d+\\)")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "서울\\(\\d+\\)", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  try {
    await kit.clickText(page, kit.fill("{{region}}(", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 800 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "ul:not([class]) > li > button" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["theaters"] = kit.filterRows(kit.pick(s, "found"), "name", "has", kit.fill("", s))
  return { theaters: kit.value("{{theaters}}", s), next: kit.fill("사용자가 말한 극장 이름을 골라 cgv_showtimes의 theater에 그대로 넘겨요. 비슷한 이름이 여럿이면 물어봐요.", s), screen: s.__screen }
}

/**
 * 극장 찾기: 로그인 없이 된다. 지역의 메가박스 극장 이름과 극장 번호(theater_id)를 돌려준다. 상영 시간을 찾기 전에 극장 번호를 모르면 먼저 부른다(예: 강남 1372, 코엑스 1351, 성수 1331, 홍대 1212). 받은 theater_id로 megabox_showtimes.
 * @draft converted from v1 skills/megabox/tools.json "theaters" (v1 status: 검증됨(2026-11-17, 서울·경기 극장 목록)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.region 지역 (서울 | 경기 | 인천 | 대전/충청/세종 | 부산/대구/경상 | 광주/전라 | 강원 | 제주)
 * returns theaters: list 극장
 */
async function theaters(args = {}) {
  const s = kit.scope(args, {"region":"서울"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.megabox.co.kr/theater/list", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li[data-brch-no]"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{region}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 800 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "li[data-brch-no]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["theaters"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { theaters: kit.value("{{theaters}}", s), next: kit.fill("사용자가 말한 극장의 theater_id로 megabox_showtimes를 불러요. 비슷한 이름이 여럿이면 물어봐요.", s), screen: s.__screen }
}

/**
 * 실시간 예매율 순위: 로그인 없이 된다. 영화진흥위원회 영화관 입장권 통합전산망의 실시간 예매율 순위(CGV·메가박스·롯데시네마 등 극장 전체 합산)를 돌려준다: 순위·제목·개봉일·예매율·예매 관객 수·누적 관객 수. '예매율 1위', '볼 만한 영화 순위'에는 극장 한 곳의 목록(cgv_movies 등) 말고 이것을 먼저 쓴다. 상영 시간은 극장 도구(cgv_showtimes·megabox_showtimes·lotte-cinema_showtimes)로. 관객 수로 본 '박스오피스 1위'는 kobis_box_office.
 * @draft converted from v1 skills/kobis/tools.json "booking_rank" (v1 status: 검증됨(2026-11-19, 실시간 예매율 표 1~20위, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} [args.limit] 몇 위까지 (기본 10)
 * returns movies: list 예매율 순위 (지금 기준)
 */
async function booking_rank(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kobis.or.kr/kobis/business/stat/boxs/findRealTicketList.do", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "table tbody tr"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "table tbody tr" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["movies"] = kit.filterRows(kit.pick(s, "all"), "rank", "lte", kit.fill("{{limit}}", s))
  return { movies: kit.value("{{movies}}", s), next: kit.fill("1위를 물었으면 제목과 예매율을 결론으로 말하고, 이어서 극장 도구로 그 영화의 상영 시간을 찾아요.", s), screen: s.__screen }
}

/**
 * 일별 박스오피스: 로그인 없이 된다. 영화진흥위원회 통합전산망의 일별 박스오피스(어제까지 집계, 극장 전체 합산)를 돌려준다: 집계일과 순위·제목·개봉일·매출 점유율·그날 관객 수·누적 관객 수·스크린 수. '박스오피스 1위', '요즘 제일 많이 본 영화', '관객 수 1위', '누적 관객 몇 명'에 먼저 쓴다. 순위는 공식 박스오피스처럼 매출액 순이다. 앞으로 볼 영화의 인기(예매율)는 kobis_booking_rank.
 * @draft converted from v1 skills/kobis/tools.json "box_office" (v1 status: 검증됨(2026-11-26, 일별 박스오피스 표 1~10위, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} [args.limit] 몇 위까지 (기본 10)
 * returns day: string 집계일 (보통 어제)
 * returns movies: list 그날 박스오피스 순위
 */
async function box_office(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.kobis.or.kr/kobis/business/stat/boxs/findDailyBoxOfficeList.do", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "table tbody tr"; read the screen instead
  screen = screen || (await read())
  s["when"] = kit.find(screen, {"day":"(\\d{4}년 \\d{1,2}월 \\d{1,2}일\\(.\\))"})
  screen = screen || (await read())
  // v1 extracted "table tbody tr" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["movies"] = kit.filterRows(kit.pick(s, "all"), "rank", "lte", kit.fill("{{limit}}", s))
  return { day: kit.value("{{when.day}}", s), movies: kit.value("{{movies}}", s), next: kit.fill("1위 제목과 그날 관객 수·누적 관객 수를 결론으로 말하고 집계일(보통 어제)을 짚어요. 순위는 show_list로 3~5줄(title=제목, sub=관객 수 · 누적, pick 없이). 상영 시간이 궁금하면 극장 도구로 이어서 찾아요.", s), screen: s.__screen }
}

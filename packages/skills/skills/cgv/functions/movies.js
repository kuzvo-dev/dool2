/**
 * 상영 중인 영화: 로그인 없이 된다. CGV 무비차트(예매율 순)를 돌려준다: 순서대로 제목·관람 등급·개봉일 또는 에그지수·누적 관객 수. '요즘 볼 만한 영화'에 쓴다. 제목 일부로 좁힐 수 있다. 시간표는 cgv_showtimes. CGV 한 곳의 순위예요. 극장 전체 예매율 순위('예매율 1위')는 kobis_booking_rank로.
 * @draft converted from v1 skills/cgv/tools.json "movies" (v1 status: 검증됨(2026-11-17, 무비차트 목록·제목 거르기, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.title] 제목 일부 (예: 듄). 비우면 전체
 * @param {number} [args.limit] 몇 편까지 (기본 15)
 * returns movies: list 영화 (무비차트 순)
 */
async function movies(args = {}) {
  const s = kit.scope(args, {"title":"","limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://cgv.co.kr/cnm/cgvChart/movieChart/", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li:has(h3)"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "li:has(h3)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["picked"] = kit.filterRows(kit.pick(s, "found"), "title", "contains", kit.fill("{{title}}", s))
  s["movies"] = kit.mapRows(kit.pick(s, "picked"), {"title":"title","image":"image","grade":"grade","opened":"opened","egg_score":"egg_score","audience":"audience","movie_no":"movie_no","link":"{{#movie_no}}https://cgv.co.kr/cnm/movieBook/movie?movNo={{movie_no}}{{/movie_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { movies: kit.value("{{movies}}", s), next: kit.fill("위에서 3~5편을 제목·예매율·상영 시간으로 짧게 보여 줘요. 시간표를 보려면 극장을 정해 cgv_showtimes.", s), screen: s.__screen }
}

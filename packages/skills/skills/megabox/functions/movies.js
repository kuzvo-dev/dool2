/**
 * 상영 중인 영화: 로그인 없이 된다. 지금 메가박스에서 상영 중인 영화를 예매율 순으로 돌려준다(순위·제목·영화 번호·예매율·개봉일·관람 등급). 제목 일부로 좁힐 수도 있다. 시간표는 megabox_showtimes. 메가박스 한 곳의 순위예요. 극장 전체 예매율 순위('예매율 1위')는 kobis_booking_rank로.
 * @draft converted from v1 skills/megabox/tools.json "movies" (v1 status: 검증됨(2026-11-17, 예매율 순 목록·제목 거르기, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.title] 제목 일부 (예: 헝거게임). 비우면 전체
 * @param {number} [args.limit] 몇 편까지 (기본 15)
 * returns movies: list 영화 (예매율 순)
 */
async function movies(args = {}) {
  const s = kit.scope(args, {"title":"","limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.megabox.co.kr/movie", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "#movieList > li .tit-area .tit"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "#movieList > li:has(.tit-area)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["picked"] = kit.filterRows(kit.pick(s, "found"), "title", "contains", kit.fill("{{title}}", s))
  s["movies"] = kit.mapRows(kit.pick(s, "picked"), {"rank":"rank","title":"title","image":"image","movie_id":"movie_id","booking_rate":"booking_rate","opened":"opened","grade":"grade","link":"{{#movie_id}}https://www.megabox.co.kr/movie-detail?rpstMovieNo={{movie_id}}{{/movie_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { movies: kit.value("{{movies}}", s), next: kit.fill("위에서 3~5편을 제목·예매율·관람평으로 짧게 보여 줘요. 시간표를 보려면 극장을 정해 megabox_showtimes.", s), screen: s.__screen }
}

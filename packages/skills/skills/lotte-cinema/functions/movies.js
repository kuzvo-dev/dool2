/**
 * 상영 중인 영화: 로그인 없이 된다. 지금 롯데시네마에서 상영 중인 영화를 예매순으로 돌려준다(순위·제목·상영 시간(분)·상세 주소). '요즘 볼 만한 영화'에 쓴다. 시간표는 lotte-cinema_showtimes. 롯데시네마 한 곳의 순위예요. 극장 전체 예매율 순위('예매율 1위')는 kobis_booking_rank로.
 * @draft converted from v1 skills/lotte-cinema/tools.json "movies" (v1 status: 검증됨(2026-11-17, 현재 상영작 예매순 목록)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} [args.limit] 몇 편까지 (기본 15)
 * returns movies: list 영화 (예매순)
 */
async function movies(args = {}) {
  const s = kit.scope(args, {"limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lottecinema.co.kr/NLCHS/Movie/List?flag=1", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li.screen_add_box"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "li.screen_add_box:has(a[href*='MovieDetailView'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["movies"] = kit.mapRows(kit.pick(s, "found"), {"rank":"rank","title":"title","image":"image","minutes":"minutes","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { movies: kit.value("{{movies}}", s), next: kit.fill("위에서 3~5편을 제목·예매율로 짧게 보여 줘요. 시간표를 보려면 극장을 정해 lotte-cinema_showtimes.", s), screen: s.__screen }
}

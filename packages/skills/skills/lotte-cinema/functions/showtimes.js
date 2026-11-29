/**
 * 상영 시간 찾기: 로그인 없이 된다. 롯데시네마 극장 하나의 그 날짜 상영 시간표를 영화마다 돌려준다: 영화·관람 등급·회차마다 시작/끝 시각·남은 좌석·상영관. 예매 화면이 보여 주는 날짜(오늘부터 약 8일)만 된다. 이번 요청에서 영화를 말했으면 movie로 그 영화만 받는다. 영화를 말하지 않았으면 모든 영화를 본다(앞선 대화의 영화로 좁히지 않는다). 예매하려면 lotte-cinema_prepare_booking.
 * @draft converted from v1 skills/lotte-cinema/tools.json "showtimes" (v1 status: 검증됨(2026-11-17, 건대입구·월드타워 오늘·토요일 시간표와 남은 좌석)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.region] 극장이 있는 지역 (서울 | 경기/인천 | 충청/대전 | 전라/광주 | 경북/대구 | 경남/부산/울산 | 강원 | 제주)
 * @param {string} args.theater 극장 이름 그대로 (예: 건대입구, 월드타워, 김포공항, 수원). '롯데시네마'는 빼고
 * @param {string} args.date 상영 날짜 YYYY-MM-DD (예: 2026-11-21)
 * @param {string} [args.movie] 이번 요청에서 말한 영화 제목의 일부 (예: 폭설). 없으면 모든 영화
 * returns movies: list 영화마다 회차
 */
async function showtimes(args = {}) {
  const s = kit.scope(args, {"region":"서울"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lottecinema.co.kr/NLCHS/Ticketing", s))
  screen = undefined
  screen = await kit.waitFor(page, "MY 영화관")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "MY 영화관", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  try {
    await kit.clickText(page, kit.fill("{{region}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 600 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("{{theater}}", s)))) return kit.stop("Could not find {{theater}} on the page", s)
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  try {
    await kit.clickText(page, kit.fill("{{date|d}} {{date|dow}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = await kit.waitFor(page, "{{date|re}}\\(")
  if (!screen.found) return kit.stop("롯데시네마 {{theater}}의 {{date}} 시간표는 예매 화면에 아직 없어요(오늘부터 약 8일까지만 열려요). 다른 날짜를 골라 주세요.", s)
  try {
    screen = await read()
    // v1 also waited for the list "li.active .group_time_select"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  // v1 extracted "li.active .group_time_select" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["movies"] = kit.filterRows(kit.pick(s, "all"), "movie", "contains", kit.fill("{{movie}}", s))
  return { movies: kit.value("{{movies}}", s), next: kit.fill("목록이 비어 있으면 그날 상영이 아직 없어요. 영화를 정하지 않은 시간표 질문이면 모든 영화가 필요하니, 결과가 10편에서 잘렸으면 같은 입력에 offset으로 나머지도 바로 읽고 나서 답해요. 사용자가 말한 영화·시간대에 맞는 회차를 show_list(pick one)로 붙여요: title은 시각(15:40~18:28), sub는 상영관·남은 좌석, 매진은 state \"매진\"·tone stop. 글로는 추천 회차와 이유만 짧게. 끝 시각 24:10은 다음 날 0:10이에요. 예매하려면 lotte-cinema_prepare_booking. 비었으면 같은 날 다른 극장에서 바로 찾아요: 가까운 다른 롯데시네마, cgv_showtimes, megabox_showtimes. 묻고 끝내지 않아요.", s), screen: s.__screen }
}

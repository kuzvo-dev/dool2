/**
 * 상영 시간 찾기: 로그인 없이 된다. CGV 극장 하나의 그 날짜 상영 시간표를 영화마다 돌려준다: 영화 제목, 상영관·형식별(예: IMAX관 IMAX LASER 2D) 회차 시작~끝 시각과 남은/전체 좌석(예: 19:40- 22:14 265/268석). 예매 화면의 날짜(오늘부터 약 2주)만 된다. 극장 이름을 모르면 cgv_theaters. 사용자가 말한 영화·시간대만 골라 보여 준다. 예매하려면 cgv_prepare_booking.
 * @draft converted from v1 skills/cgv/tools.json "showtimes" (v1 status: 검증됨(2026-11-26, 왕십리 오늘·이틀 뒤 시간표와 남은 좌석, 지난 날짜는 안내로 멈춤, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.region] 극장이 있는 지역 (서울 | 경기 | 인천 | 강원 | 대전/충청 | 대구 | 부산/울산 | 경상 | 광주/전라/제주)
 * @param {string} args.theater 극장 이름 그대로 (cgv_theaters, 예: 왕십리, 용산아이파크몰, 강남). 'CGV'는 빼고 (예: 강남)
 * @param {string} args.date 상영 날짜 YYYY-MM-DD (예: 2026-11-21)
 * returns movies: list 영화마다 상영
 */
async function showtimes(args = {}) {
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
  if (!(await kit.clickText(page, kit.fill("{{theater}}", s)))) return kit.stop("Could not find {{theater}} on the page", s)
  screen = undefined
  try {
    screen = await kit.waitFor(page, "{{date|dow}}\\s*{{date|dd1|re}}")
  } catch (err) {
    // optional step in v1
  }
  screen = await kit.waitFor(page, "{{date|dow}}\\s*{{date|dd1|re}}")
  if (!screen.found) return kit.stop("CGV {{theater}}의 {{date}} 시간표는 예매 화면에 아직 없어요(오늘부터 약 2주까지만 열려요).", s)
  if (!(await kit.clickText(page, kit.fill("{{date|dow}} {{date|dd1}}", s)))) return kit.stop("Could not find {{date|dow}} {{date|dd1}} on the page", s)
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "*:has(> h2):has(h3)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["movies"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { movies: kit.value("{{movies}}", s), next: kit.fill("목록이 비면 그날 상영이 없거나 아직 안 열렸어요. 사용자가 말한 영화·시간대에 맞는 회차를 show_list(pick one)로 붙여요: title은 시각(15:40~18:28), sub는 상영관·남은 좌석, 매진은 state \"매진\"·tone stop. 글로는 추천 회차와 이유만 짧게. 26:09처럼 24시가 넘으면 다음 날 새벽이에요. 예매하려면 cgv_prepare_booking. 비었으면 같은 날 다른 극장에서 바로 찾아요: 가까운 다른 CGV, megabox_showtimes, lotte_cinema_showtimes. 묻고 끝내지 않아요.", s), screen: s.__screen }
}

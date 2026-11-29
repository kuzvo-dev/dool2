/**
 * 상영 시간 찾기: 로그인 없이 된다. 메가박스 극장 하나의 그 날짜 상영 시간표를 영화마다 돌려준다: 영화·관람 정보·상영관별(관 이름·총 좌석·상영 형식) 회차 시각·남은 좌석. 극장 번호를 모르면 megabox_theaters 먼저. 극장 화면이 보여 주는 날짜(오늘부터 약 2주)만 된다. 사용자가 말한 영화·시간대만 골라 보여 준다. 예매하려면 megabox_prepare_booking.
 * @draft converted from v1 skills/megabox/tools.json "showtimes" (v1 status: 검증됨(2026-11-21, 강남 새벽에 고른 당일·다음 날 시간표와 남은 좌석, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.theater_id 극장 번호 4자리 (megabox_theaters, 예: 1372 강남)
 * @param {string} args.date 상영 날짜 YYYY-MM-DD (예: 2026-11-21)
 * returns movies: list 영화마다 상영
 */
async function showtimes(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.megabox.co.kr/theater/time?brchNo={{theater_id|digits}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "button[date-data]"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{date|yyyy}}년 {{date|m}}월 {{date|d}} 일", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  try {
    await kit.clickText(page, kit.fill("{{date|d}} 일 내일", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  try {
    await kit.clickText(page, kit.fill("{{date|d}} 일 오늘", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  try {
    screen = await read()
    // v1 also waited for the list "td[play-de='{{date|digits}}']"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  // v1 extracted ".theater-list:has(td[play-de='{{date|digits}}'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["movies"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { movies: kit.value("{{movies}}", s), next: kit.fill("목록이 비면 그날 시간표가 아직 없거나 극장 화면 날짜(약 2주) 밖이에요. 사용자가 말한 영화·시간대에 맞는 회차를 show_list(pick one)로 붙여요: title은 시각(15:40~18:28), sub는 상영관·남은 좌석, 매진은 state \"매진\"·tone stop. 글로는 추천 회차와 이유만 짧게. 예매하려면 megabox_prepare_booking. 비었으면 같은 날 다른 극장에서 바로 찾아요: 가까운 다른 메가박스 지점, cgv_showtimes, lotte_cinema_showtimes. 같은 극장을 다시 찾거나 \"어느 쪽이 편하세요?\"로 묻고 끝내지 않아요.", s), screen: s.__screen }
}

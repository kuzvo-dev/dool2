/**
 * 회차·남은 좌석: 로그인 없이 된다. 티켓링크 공연 하나의 정보(공연장·관람 시간·기간·관람 등급·가격)와 지금 달력에서 예매할 수 있는 날짜 목록, 첫 공연일(selected_date)의 회차(시각·출연진)와 좌석 등급별 남은 좌석(매진 포함)을 돌려준다. 다른 날짜의 회차·남은 좌석은 ticketlink_prepare_booking으로 그 날짜를 골라 열어 둔 탭에서 읽는다. 예매하려면 ticketlink_prepare_booking.
 * @draft converted from v1 skills/ticketlink/tools.json "details" (v1 status: 검증됨(2026-11-17, 뮤지컬 상품 정보·예매 가능 날짜·첫 공연일 회차와 등급별 남은 좌석)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.product_id 상품 번호 (ticketlink_search, 예: 66145)
 * returns title: string
 * returns place: string
 * returns runtime: string
 * returns period: string
 * returns age: string
 * returns prices: string
 * returns selected_date: string 회차를 보여 준 날짜
 * returns dates: list 지금 달력에서 예매할 수 있는 날짜
 * returns rounds: list selected_date의 회차 (시각·출연진)
 * returns seats: list 고른 회차의 등급별 남은 좌석
 */
async function details(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ticketlink.co.kr/product/{{product_id|digits}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "STEP1")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "STEP1", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  try {
    screen = await read()
    // v1 also waited for the list "ul.product_time_list > li"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  try {
    screen = await read()
    // v1 also waited for the list "li.product_seat_item"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  s["info"] = kit.find(screen, {"title":"\\n([^\\n]+)\\n+공유하기","place":"장소\\n([^\\n]+)","runtime":"관람시간\\n([^\\n]+)","period":"\\n기간\\n([^\\n]+)","age":"관람등급\\n([^\\n]+)","prices":"\\n가격\\n((?:[^\\n]*원\\n?)+)"})
  screen = screen || (await read())
  // v1 extracted ".react-datepicker__day--selected" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["picked"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted ".react-datepicker__day[aria-disabled='false']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["days"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["dates"] = kit.mapRows(kit.pick(s, "days"), {"date":"label"}, 40)
  screen = screen || (await read())
  // v1 extracted "ul.product_time_list > li" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["times"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["rounds"] = kit.mapRows(kit.pick(s, "times"), {"round":"text"}, 20)
  screen = screen || (await read())
  // v1 extracted "li.product_seat_item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["seats"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { title: kit.value("{{info.title}}", s), place: kit.value("{{info.place}}", s), runtime: kit.value("{{info.runtime}}", s), period: kit.value("{{info.period}}", s), age: kit.value("{{info.age}}", s), prices: kit.value("{{info.prices}}", s), selected_date: kit.value("{{picked.0.label}}", s), dates: kit.value("{{dates}}", s), rounds: kit.value("{{rounds}}", s), seats: kit.value("{{seats}}", s), next: kit.fill("회차와 등급별 남은 좌석을 짧게 알려 주고, 사용자가 다른 날짜를 원하면 dates에서 골라 ticketlink_prepare_booking으로 그 날짜를 열어 남은 좌석을 읽어요. 다 매진이면 다른 날짜를 권해요.", s), screen: s.__screen }
}

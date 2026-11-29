/**
 * 항공편 찾기: 로그인 없이 된다. 출발·도착 공항 코드와 가는 날·인원으로 에어부산 편도 항공편을 찾아 편마다 출발-도착 시각, 편명, 운임 종류별 가격(특가·실속·일반, 원, 1명 기준 — '마감'이면 매진)을 돌려준다. 국내선에서 확인됐고 국제선은 결과가 비면 air_busan_prepare_booking으로 화면에서 찾는다. 왕복은 오는 날로 출발·도착을 바꿔 한 번 더 부른다. 예매하려면 air_busan_prepare_booking. 여러 항공사 가격 비교·최저가·시간대 찾기는 naver_flight_search로 먼저 한 번에 보고, 이 도구는 이 항공사 화면을 직접 봐야 할 때(예매 직전 확인) 쓴다.
 * @draft converted from v1 skills/air-busan/tools.json "search" (v1 status: 검증됨(2026-11-17, 김해→김포 편도: 시각·편명·특가/실속/일반 운임·마감. 국제선은 주소로 연 표가 비어 아직 안 됨)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발 공항 코드 3글자 (예: PUS 김해(부산), GMP 김포, ICN 인천, CJU 제주, USN 울산, TAE 대구)
 * @param {string} args.to 도착 공항 코드 3글자 (예: GMP 김포, CJU 제주, KIX 오사카, FUK 후쿠오카, NRT 도쿄 나리타)
 * @param {string} args.date 가는 날 YYYY-MM-DD (예: 2026-11-27)
 * @param {number} [args.adults] 어른 수 (기본 1)
 * @param {number} [args.children] 만 2~12세 어린이 수
 * returns flights: list 항공편
 */
async function search(args = {}) {
  const s = kit.scope(args, {"adults":1,"children":0})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.airbusan.com/web/individual/booking/flightsAvail?bookingCategory=Individual&onLoadSearchYN=Y&tripType=OW&depCity1={{from|url}}&arrCity1={{to|url}}&depDate1={{date}}&passengerCountAdult={{adults}}&passengerCountChild={{children}}&passengerCountInfant=0", s))
  screen = undefined
  screen = await kit.waitFor(page, "BX\\d{3,4}|운항편이 없|항공편이 없|조회된 항공편")
  screen = await kit.waitFor(page, "BX\\d{3,4}")
  if (!screen.found) return kit.stop("{{date}} {{from}} → {{to}} 에어부산 항공편이 이 화면에 안 나왔어요. 국제선이면 air_busan_prepare_booking으로 예매 화면에서 찾고, 국내선이면 운항하지 않는 날짜·노선일 수 있어요.", s)
  screen = screen || (await read())
  // v1 extracted "table tr:has(> td:nth-child(5))" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["flights"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["flights"] = kit.filterRows(kit.pick(s, "flights"), "flight_no", "has", kit.fill("", s))
  return { flights: kit.value("{{flights}}", s), next: kit.fill("마감이 아닌 운임이 있는 편 2~4개를 시각·편명·가장 싼 운임(특가는 위탁수하물 없음)으로 짧게 보여 주고 고르게 해요. 예매하려면 air_busan_prepare_booking.", s), screen: s.__screen }
}

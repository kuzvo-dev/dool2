/**
 * 항공편 찾기: 로그인 없이 된다. 출발·도착 공항 코드와 가는 날·인원으로 대한항공 항공편을 찾아 편마다 출발·도착 시각, 편명, 운항 항공사(공동운항이면 진에어 등), 소요 시간, 운임 종류별 가격·남은 좌석(일반석 특가/할인/정상, 프레스티지 — 매진·미운영 포함)을 돌려준다. 가격은 인원 전체 합계(원)다. 앞뒤 일주일 날짜별 최저가(nearby)도 함께 준다. 왕복이면 return_date를 넣는데 결과는 가는 편만이다. 예매하려면 korean_air_prepare_booking. 여러 항공사 가격 비교·최저가·시간대 찾기는 naver_flight_search로 먼저 한 번에 보고, 이 도구는 이 항공사 화면을 직접 봐야 할 때(예매 직전 확인) 쓴다.
 * @draft converted from v1 skills/korean-air/tools.json "search" (v1 status: 초안); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발 공항·도시 코드 3글자 (예: GMP 김포, ICN 인천, SEL 서울 전체, PUS 김해, CJU 제주)
 * @param {string} args.to 도착 공항·도시 코드 3글자 (예: CJU 제주, NRT 도쿄 나리타, KIX 오사카, SIN 싱가포르)
 * @param {string} args.date 가는 날 YYYY-MM-DD (예: 2026-11-27)
 * @param {string} [args.return_date] 오는 날 YYYY-MM-DD. 편도면 비운다
 * @param {number} [args.adults] 어른 수 (기본 1)
 * @param {number} [args.children] 만 2~11세 어린이 수
 * @param {string} [args.cabin] 좌석 등급: Y = 일반석(기본), C = 프레스티지, F = 일등석 (Y | C | F)
 * returns flights: list 가는 편 항공편
 * returns nearby: list 앞뒤 날짜별 최저가
 */
async function search(args = {}) {
  const s = kit.scope(args, {"adults":1,"children":0,"cabin":"Y"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.koreanair.com/booking/search?bookingType=R&tripType={{#return_date}}RT&returnDate={{return_date}}&_t={{/return_date}}OW&departure={{from}}&arrival={{to}}&departureDate={{date}}&adults={{adults}}&children={{children}}&cabinClass={{cabin}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "항공편 검색")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "항공편 검색", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("항공편 검색", s)))) return kit.stop("Could not find 항공편 검색 on the page", s)
  screen = undefined
  screen = await kit.waitFor(page, "출발편 선택|가는 편|항공편이 없|운항하지 않|선택하신 날짜")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "출발편 선택|가는 편|항공편이 없|운항하지 않|선택하신 날짜", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await kit.waitFor(page, "출발시간")
  if (!screen.found) return kit.stop("{{date}} {{from}} → {{to}} 대한항공 항공편을 찾지 못했어요. 운항하지 않는 노선·날짜일 수 있어요. 공항 코드나 날짜를 바꿔 볼까요?", s)
  screen = screen || (await read())
  // v1 extracted "li.flight-n__item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["flights"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted "#flexible-date li" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["nearby"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { flights: kit.value("{{flights}}", s), nearby: kit.value("{{nearby}}", s), next: kit.fill("매진·미운영이 아닌 운임이 있는 편 2~4개를 출발 시각·편명·운임 이름·가격(인원 합계)·남은 좌석으로 짧게 보여 주고 고르게 해요. 공동운항(다른 항공사 운항)은 밝혀요. '제일 싼 날'을 물었으면 nearby를 견줘 알려 줘요. 예매하려면 korean_air_prepare_booking에 같은 입력과 고른 편명·운임 이름을 넘겨요.", s), screen: s.__screen }
}

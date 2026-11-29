/**
 * 항공편 찾기: 로그인 없이 된다. 출발·도착 공항 코드와 가는 날로 제주항공 편도 항공편을 찾아 편마다 편명·출발/도착 시각·소요 시간·운임 종류별 가격과 남은 좌석(스탠다드·플렉스 등, 어른 1명 기준 원)을 돌려준다. 앞뒤 날짜별 최저가(nearby)도 함께 준다 — '제일 싼 날'에 쓴다. 왕복은 오는 날로 출발·도착을 바꿔 한 번 더 부른다. 예매하려면 jeju_air_prepare_booking. 여러 항공사 가격 비교·최저가·시간대 찾기는 naver_flight_search로 먼저 한 번에 보고, 이 도구는 이 항공사 화면을 직접 봐야 할 때(예매 직전 확인) 쓴다.
 * @draft converted from v1 skills/jeju-air/tools.json "search" (v1 status: 검증됨(2026-11-17, 김포→제주 편도: 편명·시각·운임별 가격·남은 좌석·날짜별 최저가)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발 공항 코드 3글자 (예: GMP 김포, ICN 인천, PUS 김해, CJU 제주, TAE 대구, CJJ 청주)
 * @param {string} args.to 도착 공항 코드 3글자 (예: CJU 제주, NRT 도쿄 나리타, KIX 오사카, FUK 후쿠오카, BKK 방콕)
 * @param {string} args.date 가는 날 YYYY-MM-DD (예: 2026-11-27)
 * returns flights: list 항공편
 * returns nearby: list 앞뒤 날짜별 최저가
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.jejuair.net/ko/ibe/booking/Availability.do?tripType=OW&depStn={{from|url}}&arrStn={{to|url}}&depDate={{date}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "항공권 검색")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "항공권 검색", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("항공권 검색", s)))) return kit.stop("Could not find 항공권 검색 on the page", s)
  screen = undefined
  screen = await kit.waitFor(page, "출발시간순|운항 스케줄이 없|조회된 항공편이 없|항공편이 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "출발시간순|운항 스케줄이 없|조회된 항공편이 없|항공편이 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await kit.waitFor(page, "출발시간순")
  if (!screen.found) return kit.stop("{{date}} {{from}} → {{to}} 제주항공 항공편이 없어요. 운항하지 않는 노선·날짜일 수 있어요. 날짜나 공항을 바꿔 볼까요?", s)
  screen = await read()
  // v1 also waited for the list ".fare-list .list-item .tk-num"; read the screen instead
  screen = screen || (await read())
  // v1 extracted ".fare-list .list-item:has(.tk-num)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["flights"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted ".air-flight-slide" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["nearby"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { flights: kit.value("{{flights}}", s), nearby: kit.value("{{nearby}}", s), next: kit.fill("출발 시각·편명·스탠다드 가격·남은 좌석으로 2~4편을 짧게 보여 주고 고르게 해요(가장 싼 편은 밝혀요). 가격은 어른 1명 기준이라 인원이 여럿이면 곱해서 대략 알려 줘요. '제일 싼 날'이면 nearby를 견줘요. 예매하려면 jeju_air_prepare_booking.", s), screen: s.__screen }
}

/**
 * 국내 숙소 찾기: 로그인 없이 된다. 지역·숙소 이름·테마(예: 강릉, 가평 풀빌라)로 NOL(야놀자) 국내 숙소를 그 체크인·체크아웃으로 찾아 숙소마다 이름·숙소 id·종류·위치 안내·평점·후기 수·1박 최저가(회원가, 성인 2명 기준)·정가·입실 시각·광고 표시·링크를 돌려준다. 화면에 처음 뜨는 15곳 안팎이다. max_price를 주면 그 값 이하만 남긴다. 인원 맞춘 객실·무료 취소·남은 객실은 yanolja_prepare_booking이 연 숙소 화면에서 본다.
 * @draft converted from v1 skills/yanolja/tools.json "search" (v1 status: 검증됨(2026-11-17, 강릉·해운대 날짜별 숙소 목록·1박 가격 거르기. 인원은 성인 2 고정)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 지역·숙소 이름·테마 (예: 강릉, 가평 풀빌라, 해운대 호텔)
 * @param {string} args.checkin 체크인 날짜 YYYY-MM-DD (예: 2026-11-28)
 * @param {string} args.checkout 체크아웃 날짜 YYYY-MM-DD (예: 2026-11-29)
 * @param {number} [args.max_price] 1박 최대 가격(원). 15만 원 이하면 150000. 없으면 비워 둔다
 * returns stays: list 숙소
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://nol.yanolja.com/discovery/list/search/PRODUCT_CATEGORY_KOREA_ACCOMMODATION?q={{keyword|url}}&checkInDate={{checkin}}&checkOutDate={{checkout}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "개 검색결과|검색 결과가 없|검색결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개 검색결과|검색 결과가 없|검색결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없|검색결과가 없")) return kit.stop("'{{keyword}}'(으)로는 숙소가 안 나와요. 지역 이름(예: 강릉, 해운대)으로 다시 찾아볼까요?", s, {})
  screen = await read()
  // v1 also waited for the list "a[data-card-type][href*='/stay/']"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "a[data-card-type][href*='/stay/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["stays"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { stays: kit.value("{{stays}}", s), next: kit.fill("평점·후기 수·가격을 견줘 2~3곳을 짧게 보여 주고(광고 숙소는 광고라고 알려요) 고르게 해요. 객실·무료 취소·남은 방을 보거나 예약하려면 yanolja_prepare_booking에 stay_id·날짜·인원을 넘겨요. 최저가나 비교를 물으면 같은 날짜·인원으로 다른 숙소 서비스 한두 곳(국내는 yeogi_search·yanolja_search, 해외는 agoda_search·booking_search 중 이것 말고)도 찾아 같은 조건으로 합쳐 견줘요.", s), screen: s.__screen }
}

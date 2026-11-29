/**
 * 식당 빈자리 찾기: 지역·가게 이름·음식으로 캐치테이블 식당을 찾고, 그 날짜·인원으로 예약할 수 있는 시간을 가게마다 돌려준다(이름·지역·음식·별점·리뷰 수·가격대·한 줄 소개·빈 시간). 로그인 없이 된다. 캐치테이블 검색 화면을 그 날짜·인원으로 열고 화면이 받은 결과를 읽는다. 사용자가 고르면 catchtable_prepare_booking으로 예약 직전까지 간다. 요일만 들었으면 날짜로 바꿔 쓴다.
 * @draft converted from v1 skills/catchtable/tools.json "search" (v1 status: 검증됨(2026-11-17, 성수·한남 검색, 날짜·인원별 빈 시간)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 지역·가게 이름·음식 (예: 성수, 한남동 오마카세, ACENO)
 * @param {string} args.date 방문 날짜 YYYY-MM-DD (예: 2026-11-27)
 * @param {number} [args.people] 인원 (기본 2)
 * @param {number} [args.limit] 가게 몇 곳까지 (기본 10)
 * returns shops: list 가게
 */
async function search(args = {}) {
  const s = kit.scope(args, {"people":2,"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://app.catchtable.co.kr/ct/map/search-map?keyword={{keyword|url}}&keywordSearch={{keyword|url}}&serviceType=INTEGRATION&date={{date|yymmdd}}&personCount={{people}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v\d+/search/list$/ (pick data.shopResults.shops); see data.json
  s["found"] = s["found"] || undefined
  s["shops"] = kit.mapRows(kit.pick(s, "found"), {"name":"shopMeta.shopName","shop_id":"shopMeta.urlPathAlias","area":"shopMeta.landName","food":"shopMeta.foodKind","rating":"shopMeta.avgScore","reviews":"shopMeta.reviewCount","price":"{{shopMeta.prices.lunchAndDinnerPriceText}} {{shopMeta.prices.lunchPriceText}} {{shopMeta.prices.dinnerPriceText}}","about":"shopMeta.reviewOverview.title","times":"dining.singleDateSlotInfo.timeSlotList.*.time","link":"https://app.catchtable.co.kr/ct/shop/{{shopMeta.urlPathAlias}}","image":"shopMeta.images.0.thumbUrl"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { shops: kit.value("{{shops}}", s), next: kit.fill("빈 시간이 있는 곳 2~3곳을 골라 보여 주고 고르게 해요. 예약하려면 catchtable_prepare_booking에 shop_id·날짜·시간·인원을 넘겨요.", s) }
}

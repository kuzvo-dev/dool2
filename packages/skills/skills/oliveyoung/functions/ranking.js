/**
 * 랭킹·세일 보기: 로그인 없이 된다. 올리브영 랭킹(오늘 많이 팔린 순) 화면을 열어 분야(전체·스킨케어·마스크팩·클렌징·선케어·메이크업 등)를 누른 뒤 순위대로 브랜드·이름·정가·판매가·표시(세일·쿠폰·증정·오늘드림)·상품 번호·링크를 돌려준다. '요즘 뭐가 인기야?', '선크림 1위 뭐야?', '지금 세일하는 거'에 쓴다(세일 표시가 있는 것만 보려면 on_sale=true). 올영세일 같은 행사 시작 알림은 이 도구를 goal_create로 하루 한 번 불러 세일 표시가 늘었는지 보면 된다.
 * @draft converted from v1 skills/oliveyoung/tools.json "ranking" (v1 status: 검증됨(2026-11-17, 전체·선케어 랭킹, 세일만 거르기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.category] 분야 (기본 전체) (전체 | 스킨케어 | 마스크팩 | 클렌징 | 선케어 | 메이크업 | 네일 | 뷰티소품 | 더모 코스메틱 | 향수/탈취제 | 헤어케어 | 바디케어 | 맨즈에딧 | 건강식품 | 푸드 | 구강용품 | 위생용품)
 * @param {boolean} [args.on_sale] 세일 표시가 있는 것만 (예: '지금 세일하는 것'이면 true). 아니면 비워 둔다
 * @param {number} [args.limit] 몇 위까지 (기본 10)
 * returns products: list 순위대로
 */
async function ranking(args = {}) {
  const s = kit.scope(args, {"category":"전체","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oliveyoung.co.kr/store/main/getBestList.do", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li:has(a.prd_thumb)"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{category}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "li:has(a.prd_thumb):has(.tx_name)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["picked"] = kit.filterRows(kit.pick(s, "found"), "flags", "contains", kit.fill("{{#on_sale}}세일{{/on_sale}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "picked"), {"name":"name","image":"image","brand":"brand","product_no":"product_no","price":"price","normal_price":"normal_price","flags":"flags","link":"https://www.oliveyoung.co.kr/store/goods/getGoodsDetail.do?goodsNo={{product_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("1~5위를 순위·브랜드·이름·판매가로 짧게 보여 주고 세일·증정이 있으면 함께 알려 줘요. 주문하려면 oliveyoung_prepare_order에 product_no를 넘겨요.", s), screen: s.__screen }
}

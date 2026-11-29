/**
 * 상품 찾기: 로그인 없이 된다. 올리브영에서 검색어로 화장품·생활용품을 찾아 브랜드·이름·정가·판매가·별점(100점 만점)·리뷰 수·표시(세일·쿠폰·증정·오늘드림)·상품 번호·링크를 돌려준다. 검색 화면을 열고 sort 글자를 눌러 정렬한 뒤 화면 목록(24개)을 읽는다. '건성용 수분크림'처럼 피부 타입·기능을 검색어에 넣으면 된다. '2만 원 이하'는 max_price로 거른다. 많이 팔리는 순위는 oliveyoung_ranking, 주문은 oliveyoung_prepare_order에 product_no를 넘긴다.
 * @draft converted from v1 skills/oliveyoung/tools.json "search" (v1 status: 검증됨(2026-11-17, 수분크림·클렌징폼 검색, 정렬 누르기·가격 거르기, 화면 목록 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드·성분 (예: 건성 수분크림, 클렌징폼, 선크림, 라운드랩)
 * @param {string} [args.sort] 정렬 (기본 인기순) (인기순 | 판매순 | 낮은 가격순 | 높은 가격순 | 리뷰 많은 순 | 할인율순 | 신상품순)
 * @param {number} [args.max_price] 최대 판매가(원) (예: 2만 원 이하면 20000). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"인기순","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.oliveyoung.co.kr/store/search/getSearchMain.do?query={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "ul.cate_prd_list > li"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{sort}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = await read()
  // v1 also waited for the list "ul.cate_prd_list > li"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "ul.cate_prd_list > li:has(.tx_name)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["cheap"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","image":"image","brand":"brand","product_no":"product_no","price":"price","normal_price":"normal_price","rating":"rating","reviews":"reviews","flags":"flags","link":"https://www.oliveyoung.co.kr/store/goods/getGoodsDetail.do?goodsNo={{product_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 브랜드·이름·판매가·별점·리뷰 수로 짧게 보여 주고, 세일·쿠폰·증정 표시가 있으면 함께 알려 줘요. 주문하려면 oliveyoung_prepare_order에 product_no를 넘겨요.", s), screen: s.__screen }
}

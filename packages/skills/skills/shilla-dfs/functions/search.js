/**
 * 면세품 찾기: 로그인 없이 된다. 신라인터넷면세점에서 검색어로 면세품을 찾아 브랜드·이름·면세가(달러)·원화 환산가·별점·리뷰 수·관심 수·품절 여부·상품 번호·링크를 돌려준다. 검색 화면을 열고 sort 글자를 눌러 정렬한 뒤 화면 목록(40개)을 읽는다. '$50 이하 향수'처럼 달러 조건은 max_usd로 거른다. 회원 할인율·적립금 적용가는 로그인해야 보인다. 주문하려면 shilla_dfs_prepare_order에 product_no를 넘긴다(출국 정보가 필요).
 * @draft converted from v1 skills/shilla-dfs/tools.json "search" (v1 status: 검증됨(2026-11-18, 향수·핸드크림 검색, 정렬 누르기·달러 거르기, 화면 목록 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드 (예: 향수, 조 말론, 립스틱, 위스키)
 * @param {string} [args.sort] 정렬 (기본 구매많은순) (구매많은순 | 신상품순 | 낮은가격순 | 높은가격순 | 할인율순 | 리뷰많은순)
 * @param {number} [args.max_usd] 최대 면세가(달러) (예: $50 이하면 50). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"sort":"구매많은순","limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.shilladfs.com/estore/kr/ko/search?text={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li:has(a.pro_link)"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{sort}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = await read()
  // v1 also waited for the list "li:has(a.pro_link)"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "li:has(a.pro_link)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["cheap"] = kit.filterRows(kit.pick(s, "found"), "price_usd", "lte", kit.fill("{{max_usd}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","image":"image","brand":"brand","product_no":"product_no","price_usd":"price_usd","price_krw":"price_krw","rating":"rating","reviews":"reviews","likes":"likes","sold_out":"sold_out","link":"https://www.shilladfs.com/estore/kr/ko/p/{{product_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 브랜드·이름·면세가(달러와 원)·별점으로 짧게 보여 주고 품절은 빼요. 면세품은 출국 정보(출국일·출국 공항·항공편)가 있어야 살 수 있어요. 주문하려면 shilla_dfs_prepare_order에 product_no를 넘겨요.", s), screen: s.__screen }
}

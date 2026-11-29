/**
 * 면세품 찾기: 로그인 없이 된다. 신세계인터넷면세점에서 검색어로 면세품을 찾아 브랜드·이름·할인가(달러)·원화 환산가·정가(달러)·할인율·표시(세일·사은품·단독 등)·품절 여부·상품 번호·링크를 돌려준다. 검색 화면을 주소로 열고 화면 목록(랭킹순)을 읽는다. '$30 이하 핸드크림 세트'처럼 달러 조건은 max_usd로 거른다. 회원 최대혜택가는 로그인해야 보인다. 주문하려면 shinsegae_dfs_prepare_order에 product_no를 넘긴다(출국 정보가 필요).
 * @draft converted from v1 skills/shinsegae-dfs/tools.json "search" (v1 status: 검증됨(2026-11-18, 핸드크림·향수 검색, 달러 거르기, 화면 목록 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품·브랜드 (예: 핸드크림, 향수, 조 말론, 선글라스)
 * @param {number} [args.max_usd] 최대 할인가(달러) (예: $30 이하면 30). 없으면 비워 둔다
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 상품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ssgdfs.com/kr/search/resultsTotal?query={{keyword|url}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li.prodCont"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "li.prodCont:has(.prodName)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["cheap"] = kit.filterRows(kit.pick(s, "found"), "price_usd", "lte", kit.fill("{{max_usd}}", s))
  s["products"] = kit.mapRows(kit.pick(s, "cheap"), {"name":"name","image":"image","brand":"brand","product_no":"product_no","price_usd":"price_usd","price_krw":"price_krw","normal_usd":"normal_usd","discount":"discount","flags":"flags","sold_out":"sold_out","link":"https://www.ssgdfs.com/kr/goos/initDetailGoos?goos_cd={{product_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("값이 맞는 것 3~5개를 브랜드·이름·할인가(달러와 원)·할인율로 짧게 보여 주고 품절은 빼요. 면세품은 출국 정보(출국일·출국 공항·항공편)가 있어야 살 수 있어요. 주문하려면 shinsegae_dfs_prepare_order에 product_no를 넘겨요.", s), screen: s.__screen }
}

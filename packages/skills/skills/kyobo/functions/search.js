/**
 * 책 찾기: 교보문고에서 책을 제목·저자·주제로 찾아 제목·종류([국내도서]/[eBook] 등)·저자·출판사·출간일·판매가·정가·할인율·별점·배송 종류와 도착 예정·전자책 링크·품절 여부·상품 번호(S…/E…)·ISBN·링크를 돌려준다. 로그인 없이 된다. 전자책만 보려면 kind=eBook. 매장 재고는 kyobo_store_stock, 주문·매장에서 받기는 kyobo_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/kyobo/tools.json "search" (v1 status: 검증됨(2026-11-17, 데미안·파이썬 입문 검색)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 책 제목·저자·주제 (예: 데미안, 파이썬 입문, 토익 문제집)
 * @param {string} [args.kind] 전체(기본) · 국내도서 · eBook(전자책) · 외국도서 (전체 | 국내도서 | eBook | 외국도서)
 * @param {number} [args.limit] 몇 권까지 (기본 8)
 * returns books: list 책
 */
async function search(args = {}) {
  const s = kit.scope(args, {"kind":"전체","limit":8})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://search.kyobobook.co.kr/search?keyword={{keyword|url}}&gbCode=TOT&target=total", s))
  screen = undefined
  try {
    screen = await read()
    // v1 also waited for the list "li.prod_item"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("교보문고에서 '{{keyword}}'(으)로 찾은 책이 없어요. 제목이나 저자를 조금 바꿔 볼까요?", s, {})
  try {
    await kit.clickText(page, kit.fill("{{kind}} (", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "li.prod_item:has(input[data-pid])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["books"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","image":"image","kind":"kind","author":"author","publisher":"publisher","date":"date","price":"price","regular_price":"regular_price","discount":"discount","rating":"rating","delivery":"delivery","arrival":"arrival","ebook_link":"ebook_link","stock":"stock","product_id":"product_id","isbn":"isbn","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("찾는 책으로 보이는 2~3권을 제목·저자·출판사·가격·도착 예정으로 보여 줘요. 매장에서 찾아가려면 kyobo_store_stock으로 재고를 보고, 주문은 kyobo_prepare_order에 product_id를 넘겨요.", s), screen: s.__screen }
}

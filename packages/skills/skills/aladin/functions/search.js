/**
 * 책 찾기: 알라딘에서 새 책을 제목·저자·주제로 찾아 제목·종류([국내도서]/[eBook] 등)·저자·출판사·출간·판매가·정가·할인율·별점·배송(양탄자배송 도착 예정)·전자책 가격·품절 여부·상품 번호·링크를 돌려준다. 로그인 없이 된다. 더 싼 중고를 보려면 aladin_used, 주문하려면 aladin_prepare_order에 item_id를 넘긴다.
 * @draft converted from v1 skills/aladin/tools.json "search" (v1 status: 검증됨(2026-11-17, 데미안·어린왕자 검색)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 책 제목·저자·주제 (예: 어린 왕자, 데미안, 한강)
 * @param {string} [args.kind] Book 국내도서(기본) · eBook 전자책 · All 전체(음반·굿즈 포함) (Book | eBook | All)
 * @param {number} [args.limit] 몇 권까지 (기본 8)
 * returns books: list 책
 */
async function search(args = {}) {
  const s = kit.scope(args, {"kind":"Book","limit":8})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.aladin.co.kr/search/wsearchresult.aspx?SearchTarget={{kind}}&SearchWord={{keyword|url}}", s))
  screen = undefined
  try {
    screen = await read()
    // v1 also waited for the list "div.ss_book_box"; read the screen instead
  } catch (err) {
    // optional step in v1
  }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("알라딘에서 '{{keyword}}'(으)로 찾은 책이 없어요. 제목이나 저자를 조금 바꿔 볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "div.ss_book_box[itemid]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["books"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","image":"image","kind":"kind","author":"author","publisher":"publisher","date":"date","price":"price","regular_price":"regular_price","discount":"discount","rating":"rating","delivery":"delivery","ebook_price":"ebook_price","stock":"stock","item_id":"item_id","link":"https://www.aladin.co.kr/shop/wproduct.aspx?ItemId={{item_id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("찾는 책으로 보이는 2~3권을 제목·저자·출판사·가격으로 보여 줘요. 싸게 사고 싶다고 했으면 aladin_used로 중고 가격을 함께 봐요. 주문하려면 aladin_prepare_order에 item_id를 넘겨요.", s), screen: s.__screen }
}

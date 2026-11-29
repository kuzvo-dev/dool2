/**
 * 책 찾기: yes24에서 책을 제목·저자·주제로 찾아 제목·종류([도서]/[eBook])·저자·출판사·출간일·판매가·정가·할인율·별점·배송(언제 도착)·전자책 가격·중고 상품 수·품절 여부·상품 번호·링크를 돌려준다. 로그인 없이 된다. 전자책만 보려면 kind=EBOOK. 주문하려면 yes24_prepare_order에 goods_no를 넘긴다.
 * @draft converted from v1 skills/yes24/tools.json "search" (v1 status: 검증됨(2026-11-17, 어린왕자·데미안 검색)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 책 제목·저자·주제 (예: 어린 왕자, 한강, 파이썬 입문)
 * @param {string} [args.kind] BOOK 국내도서(기본) · EBOOK 전자책 · ALL 전체(음반·굿즈 포함) (BOOK | EBOOK | ALL)
 * @param {number} [args.limit] 몇 권까지 (기본 8)
 * returns books: list 책
 */
async function search(args = {}) {
  const s = kit.scope(args, {"kind":"BOOK","limit":8})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.yes24.com/", s))
  screen = undefined
  await page.goto(kit.fill("https://www.yes24.com/product/search?domain={{kind}}&query={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색결과가 없습니다|검색 결과가 없습니다|카트에 넣기")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색결과가 없습니다|검색 결과가 없습니다|카트에 넣기", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("yes24에서 '{{keyword}}'(으)로 찾은 책이 없어요. 제목이나 저자를 조금 바꿔 볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "#yesSchList > li[data-goods-no]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["books"] = kit.mapRows(kit.pick(s, "rows"), {"title":"title","image":"image","kind":"kind","author":"author","publisher":"publisher","date":"date","price":"price","regular_price":"regular_price","discount":"discount","rating":"rating","delivery":"delivery","ebook_price":"ebook_price","used_count":"used_count","stock":"stock","goods_no":"goods_no","link":"https://www.yes24.com/product/goods/{{goods_no}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("찾는 책으로 보이는 2~3권을 제목·저자·출판사·가격·도착 예정으로 보여 줘요. 같은 책의 다른 판(양장·개정판)이 여럿이면 차이를 짧게 말해요. 주문하려면 yes24_prepare_order에 goods_no를 넘겨요.", s), screen: s.__screen }
}

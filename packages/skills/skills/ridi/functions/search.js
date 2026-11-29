/**
 * 작품 찾기: 로그인 없이 된다. 리디에서 전자책·웹소설·만화를 제목·저자로 찾아 제목·저자(역자 포함)·출판사·분류·판매가·정가·대여 가격·권수(화수)·완결 여부·표시(Select=리디셀렉트 구독으로 읽기, 대여, 할인)·작품 번호·링크를 돌려준다. 사려면 ridi_prepare_purchase에 book_id를 넘긴다.
 * @draft converted from v1 skills/ridi/tools.json "search" (v1 status: 검증됨(2026-11-17, 데미안·판타지 검색, 화면 속 데이터)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 제목·저자·키워드 (예: 데미안, 전지적 독자 시점, 무라카미 하루키)
 * @param {number} [args.limit] 몇 개까지 (기본 8)
 * returns books: list 작품
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":8})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://ridibooks.com/search?q={{keyword|url}}", s))
  screen = undefined
  s["found"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.gridData.riGrid.grid.cells.*.cell__SearchBookListWithTab.books"})
  s["books"] = kit.mapRows(kit.pick(s, "found.0"), {"title":"book.title.main","authors":"book.authors.*.name","publisher":"book.publicationInfo.name","category":"book.categories.0.name","price":"book.priceInfo.purchase.sellingPrice","regular_price":"book.priceInfo.purchase.fullPrice","rental_price":"book.priceInfo.rental.sellingPrice","volumes":"book.series.totalEpisodeCount","unit":"book.series.unit","complete":"book.series.isCompleted","badges":"badges.*.text","book_id":"id","link":"https://ridibooks.com/books/{{id}}","image":"{{#id}}https://img.ridicdn.net/cover/{{id}}/large{{/id}}"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { books: kit.value("{{books}}", s), next: kit.fill("찾는 작품으로 보이는 2~3개를 제목·저자·가격으로 보여 줘요. 표시에 Select가 있으면 리디셀렉트 구독으로 읽을 수 있다고, 대여 가격이 있으면 대여도 된다고 말해요. 사려면 ridi_prepare_purchase에 book_id를 넘겨요.", s) }
}

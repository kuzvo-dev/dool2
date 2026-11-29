/**
 * 신발 찾기: 로그인 없이 된다. ABC마트·그랜드스테이지(나이키·아디다스·뉴발란스 등 스니커즈는 그랜드스테이지) 온라인몰에서 신발을 찾아 브랜드·이름·가격·정가·상품 번호·온라인 주문 가능한 사이즈·품절 사이즈·사진·링크를 돌려준다. 매장 재고를 보려면 고른 상품의 product_no로 abcmart_store_stock을 부른다. 검색어는 사이트 표기대로 띄어 쓰고 따옴표는 뺀다(예: "에어 포스 1 07", "덩크 로우", "뉴발란스 530"). 같은 이름이 여럿이면 색이 다른 상품이니 사진을 보거나 store_stock 결과의 color로 확인한다. 그랜드스테이지에 없으면 ABC-MART 쪽 결과를 알아서 연다.
 * @draft converted from v1 skills/abcmart/tools.json "search" (v1 status: 검증됨(2026-11-21, 에어 포스 1 07 그랜드스테이지 검색 — 이름·가격·온라인 사이즈·사진·링크)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 신발 (예: 나이키 에어 포스 1 07, 반스 올드스쿨). 따옴표(')는 빼고, 모델명은 사이트처럼 띄어 쓴다
 * @param {boolean} [args.abcmart] true면 ABC-MART 쪽(키즈·캐주얼·컴포트 위주)부터 찾는다. 기본은 그랜드스테이지(스니커즈)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns products: list 찾은 상품 (베스트상품순)
 */
async function search(args = {}) {
  const s = kit.scope(args, {"abcmart":false,"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  if (kit.fill("{{^abcmart}}1{{/abcmart}}", s).trim() !== '') {
    await page.goto(kit.fill("https://grandstage.a-rt.com/display/search-word/result?searchWord={{keyword|url}}", s))
    screen = undefined
  }
  if (kit.fill("{{#abcmart}}1{{/abcmart}}", s).trim() !== '') {
    await page.goto(kit.fill("https://abcmart.a-rt.com/display/search-word/result?searchWord={{keyword|url}}", s))
    screen = undefined
  }
  screen = await kit.waitFor(page, "개의 상품이 있습니다|등록된 결과가 없습니다|에서 확인해 주세요|보안 확인")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개의 상품이 있습니다|등록된 결과가 없습니다|에서 확인해 주세요|보안 확인", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  s["other"] = kit.find(screen, {"gs":"(GRAND STAGE)에서 확인해 주세요","abc":"(ABC-MART)에서 확인해 주세요"})
  if (kit.fill("{{other.gs}}", s).trim() !== '') {
    await page.goto(kit.fill("https://grandstage.a-rt.com/display/search-word/result?searchWord={{keyword|url}}", s))
    screen = undefined
  }
  if (kit.fill("{{other.abc}}", s).trim() !== '') {
    await page.goto(kit.fill("https://abcmart.a-rt.com/display/search-word/result?searchWord={{keyword|url}}", s))
    screen = undefined
  }
  if (kit.fill("{{other.gs}}{{other.abc}}", s).trim() !== '') {
    screen = await kit.waitFor(page, "개의 상품이 있습니다|등록된 결과가 없습니다")
    if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "개의 상품이 있습니다|등록된 결과가 없습니다", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  }
  screen = screen || (await read())
  if (kit.has(screen, "등록된 결과가 없습니다")) return kit.stop("ABC마트에 '{{keyword}}' 신발이 없어요. 낱말을 줄이거나 사이트 표기(예: '에어 포스 1', '덩크 로우')로 다시 찾아볼게요.", s, {})
  screen = screen || (await read())
  // v1 extracted "li.prod-item[data-product-no]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["products"] = kit.mapRows(kit.pick(s, "all"), {"brand":"brand","name":"name","price":"price","regular_price":"regular_price","product_no":"product_no","sizes":"sizes","sold_out_sizes":"sold_out_sizes","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { products: kit.value("{{products}}", s), next: kit.fill("맞는 상품 2~4개를 사진 카드로 보여 줘요. 매장 재고를 물었으면 고른 상품의 product_no와 사이즈로 abcmart_store_stock을 불러요(온라인 품절 사이즈도 매장엔 있을 수 있어요).", s), screen: s.__screen }
}

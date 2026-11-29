/**
 * 사이즈 재고 보기: 로그인 없이 된다. 유니클로 상품 화면을 그 색상·사이즈로 열어 온라인 재고(재고 있음·재고 적음·품절)와 지금 가격, 화면에 고른 색상·사이즈 이름을 돌려준다. 색상 코드·사이즈 코드는 uniqlo_search의 color_codes·size_codes에서 고른다(예: 블랙 09, L 005). 매장 재고는 uniqlo_store_stock.
 * @draft converted from v1 skills/uniqlo/tools.json "stock" (v1 status: 검증됨(2026-11-18, 색상·사이즈 코드로 온라인 재고·가격)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.product_no uniqlo_search가 준 상품 번호 (예: E465734-000)
 * @param {string} args.color_code 색상 코드 두 자리 (예: 09)
 * @param {string} args.size_code 사이즈 코드 세 자리 (예: 005)
 * @param {string} [args.price_group] 가격 그룹 (기본 00)
 * returns color: string 화면에 고른 색상 (예: 09 BLACK)
 * returns size: string 화면에 고른 사이즈 (예: WOMEN L)
 * returns stock: string 온라인 재고 (재고 있음·재고 적음·품절 등)
 * returns price: string 지금 가격 (원)
 * returns link: string
 */
async function stock(args = {}) {
  const s = kit.scope(args, {"price_group":"00"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.uniqlo.com/kr/ko/products/{{product_no}}/{{price_group}}?colorDisplayCode={{color_code}}&sizeDisplayCode={{size_code}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "장바구니에 담기|품절|재입고")
  if (!screen.found) return kit.stop("이 상품 화면이 열리지 않았어요. 판매가 끝났거나 번호가 바뀌었을 수 있어요. uniqlo_search로 다시 찾아볼게요.", s)
  screen = screen || (await read())
  s["f"] = kit.find(screen, {"color":"컬러: ([^\\n]+)","size":"사이즈: ([^\\n]+)","stock":"(재고 있음|재고 적음|재고 부족|품절 임박|일시 품절|품절|재고 없음)","price":"\\n([\\d,]+)원\\n"})
  return { color: kit.value("{{f.color}}", s), size: kit.value("{{f.size}}", s), stock: kit.value("{{f.stock}}", s), price: kit.value("{{f.price}}", s), link: kit.value("https://www.uniqlo.com/kr/ko/products/{{product_no}}/{{price_group}}?colorDisplayCode={{color_code}}&sizeDisplayCode={{size_code}}", s), next: kit.fill("온라인 재고와 가격을 짧게 알려 줘요. 매장에서 사려면 uniqlo_store_stock, 주문하려면 uniqlo_prepare_order로 이어 가요.", s) }
}

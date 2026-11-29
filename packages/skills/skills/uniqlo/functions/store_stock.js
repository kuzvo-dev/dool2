/**
 * 매장 재고 보기: 로그인 없이 된다. 유니클로 상품 화면을 그 색상·사이즈로 열고 '매장 선택'에서 사용자가 말한 매장(또는 동네)을 찾아 그 매장의 재고를 읽게 탭을 넘긴다. 매장 고르기는 화면마다 달라 브라우저 도구로 이어서 한다. 온라인 재고만 필요하면 uniqlo_stock.
 * @draft converted from v1 skills/uniqlo/tools.json "store_stock" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.product_no uniqlo_search가 준 상품 번호 (예: E465734-000)
 * @param {string} args.color_code 색상 코드 두 자리 (예: 09)
 * @param {string} args.size_code 사이즈 코드 세 자리 (예: 005)
 * @param {string} args.store 매장 이름이나 동네 (예: 강남, 명동중앙, 판교)
 * @param {string} [args.price_group] 가격 그룹 (기본 00)
 */
async function store_stock(args = {}) {
  const s = kit.scope(args, {"price_group":"00"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.uniqlo.com/kr/ko/products/{{product_no}}/{{price_group}}?colorDisplayCode={{color_code}}&sizeDisplayCode={{size_code}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "매장 선택|재고가 있는 인근 매장")
  if (!screen.found) return kit.stop("이 상품은 매장 재고를 볼 수 없어요(온라인 전용이거나 판매가 끝났어요). uniqlo_stock으로 온라인 재고를 볼 수 있어요.", s)
  screen = screen || (await read())
  return { handoff: kit.fill("유니클로 상품 화면(색상·사이즈 골라 둠)이에요. '매장 재고 현황'의 '매장 선택'을 눌러 '{{store}}'로 매장을 찾아 고르고, 그 매장의 이 색상·사이즈 재고(재고 있음·적음·없음)를 읽어요. 매장이 여러 곳 나오면 가까운 2~3곳 재고를 함께 알려 줘요. 위치 권한을 묻는 창은 허용하지 말고 이름으로 찾아요. 장바구니·주문 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

/**
 * 네이버페이 주문 찾기: 네이버 로그인이 필요하다. 네이버페이 결제 내역(스마트스토어·브랜드스토어·예약·구독 등)을 최근 것부터 한 쪽(15건 안팎)씩 읽어 상품명·상태(결제완료·배송중·구매확정완료·취소완료 등)·금액·결제 때·적립·사진·주문 상세 주소를 돌려준다. 지난 주문 찾기(반품·교환·배송 조회·구매확정·후기·재주문·지출 정리)에서 쿠팡과 함께 먼저 본다. 찾는 물건이 있으면 keyword로 거르고, 첫 쪽에 없으면 page를 2·3으로 넘긴다.
 * @draft converted from v1 skills/naver/tools.json "orders" (v1 status: 검증됨(2026-11-20, 결제 내역 1쪽 15건, 낱말 거르기, 상태·금액·적립·사진·상세 주소)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.keyword] 상품명에 든 말로 거르기 (예: "스피커", "휴지"). 없으면 전부
 * @param {number} [args.page] 몇 쪽 (1쪽이 최근 15건 안팎)
 * returns orders: list 결제 내역 (최근 것부터)
 */
async function orders(args = {}) {
  const s = kit.scope(args, {"page":1})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://pay.naver.com/pc/history?page={{page}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "결제일시|로그인 상태 유지|결제 내역이 없습니다")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "결제일시|로그인 상태 유지|결제 내역이 없습니다", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "로그인 상태 유지|아이디 또는 전화번호")) return kit.stop("네이버에 로그인돼 있지 않아요.", s, { login: true })
  screen = screen || (await read())
  // v1 extracted "li:has(a[class*='PaymentItem_view-detail'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["orders"] = kit.filterRows(kit.pick(s, "all"), "name", "contains", kit.fill("{{keyword}}", s))
  return { orders: kit.value("{{orders}}", s), next: kit.fill("찾는 주문이 없으면 page를 넘기거나 쿠팡(coupang_orders)도 본다. 반품·교환·구매확정·배송 조회는 그 줄의 link를 browser_open으로 열어 이어서 한다(구매확정·반품 신청 버튼은 승인).", s), screen: s.__screen }
}

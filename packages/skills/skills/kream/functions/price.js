/**
 * 시세 확인: KREAM 상품 하나의 시세를 돌려준다: 즉시 구매가, 발매가, 모델번호, 최근 거래가 변동, 최근 체결 거래(사이즈·거래가·언제). 로그인 없이 최근 거래 몇 건까지 보인다(전체 시세는 로그인 후). '이 신발 최근 거래가 알려 줘'에 쓴다. 사이즈를 말했으면 그 사이즈 거래만 골라 알려 준다.
 * @draft converted from v1 skills/kream/tools.json "price" (v1 status: 검증됨(2026-11-17, 즉시 구매가·발매가·최근 체결 5건)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.product_id kream_search의 상품 id (예: 1085277)
 * returns name: string
 * returns buy_now: integer 즉시 구매가(원)
 * returns release_price: integer 발매가(원)
 * returns model: string 모델번호
 * returns change: string 최근 거래가 변동 (예: ▲ 1,000원(+0.9%))
 * returns trades: list 최근 체결 거래
 * returns link: string
 */
async function price(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://kream.co.kr/products/{{product_id}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "발매가|거래가")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "발매가|거래가", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  s["info"] = kit.find(screen, {"buy_now":"발매가 [\\d,]+원\\s+(?:\\d+%\\s+)?([\\d,]+)원","name":"발매가 [\\d,]+원\\s+(?:\\d+%\\s+)?[\\d,]+원\\s+([^\\n]+)","release_price":"발매가 ([\\d,]+)원","model":"모델번호 ([^\\s\"]+)","change":"([▲▼] ?[\\d,]+원\\s*\\([^)]*\\))"})
  screen = screen || (await read())
  // v1 extracted ".tab_content.show .transaction_history_summary__content__item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["trades"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { name: kit.value("{{info.name}}", s), buy_now: kit.value("{{info.buy_now}}", s), release_price: kit.value("{{info.release_price}}", s), model: kit.value("{{info.model}}", s), change: kit.value("{{info.change}}", s), trades: kit.value("{{trades}}", s), link: kit.value("https://kream.co.kr/products/{{product_id}}", s), next: kit.fill("즉시 구매가와 최근 거래가(사용자 사이즈가 있으면 그 사이즈)를 짧게 알려 줘요. 사거나 팔려면 kream_prepare_buy·kream_prepare_sell(로그인 필요).", s), screen: s.__screen }
}

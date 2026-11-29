/**
 * 가상자산 시세: 로그인 없이 된다. 네이버페이 증권에서 비트코인·이더리움 같은 가상자산의 지금 시세를 읽어 원화 가격(업비트나 빗썸)·전일 대비·글로벌 달러 가격·한국 프리미엄·시세 시각·링크를 돌려준다. '비트코인 얼마야', '이더리움 시세', '코인 올랐어?'에 뉴스로 짐작하지 말고 먼저 쓴다. 주식은 naver_stock.
 * @draft converted from v1 skills/naver/tools.json "crypto" (v1 status: 검증됨(2026-11-26, 업비트 BTC·ETH 원화·글로벌 가격·프리미엄, 화면 읽기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.symbol 영문 기호 (예: BTC 비트코인, ETH 이더리움, XRP 리플, SOL 솔라나, DOGE 도지코인)
 * @param {string} [args.exchange] 원화 가격을 볼 거래소 (UPBIT | BITHUMB)
 * returns symbol: string
 * returns price: string 원화 가격
 * returns change: string 전일 대비 (금액과 %)
 * returns global: string 글로벌 달러 가격과 등락률
 * returns premium: string 한국 프리미엄
 * returns when: string 시세 시각
 * returns link: string
 */
async function crypto(args = {}) {
  const s = kit.scope(args, {"exchange":"UPBIT"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://m.stock.naver.com/crypto/{{exchange}}/{{symbol}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "원\\s*\\n|원$|정보를 불러올 수 없습니다")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "원\\s*\\n|원$|정보를 불러올 수 없습니다", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "정보를 불러올 수 없습니다")) return kit.stop("'{{symbol}}' 시세를 찾지 못했어요. 그 거래소에 없는 코인이거나 기호가 틀렸어요. 영문 기호(예: BTC, ETH)를 확인하고, 빗썸(exchange BITHUMB)에서도 찾아봐요.", s, {})
  screen = screen || (await read())
  s["q"] = kit.find(screen, {"price":"\\n\\s*([\\d,.]+원)\\s*\\n","change":"[\\d,.]+원\\s*\\n\\s*([+\\-−▲▼]?\\s*[\\d,.]+\\s*\\([\\d.+\\-−]+%\\))","global":"글로벌\\s*\\n\\s*(\\$[\\d,.]+\\s*\\([+\\-−]?[\\d.]+%\\))","premium":"한국프리미엄\\s*\\n\\s*([+\\-−]?[\\d.]+%)","when":"(\\d{4}\\. \\d{1,2}\\. \\d{1,2}\\.\\s*[가-힣0-9:]*)"})
  return { symbol: kit.value("{{symbol}}", s), price: kit.value("{{q.price}}", s), change: kit.value("{{q.change}}", s), global: kit.value("{{q.global}}", s), premium: kit.value("{{q.premium}}", s), when: kit.value("{{q.when}}", s), link: kit.value("https://m.stock.naver.com/crypto/{{exchange}}/{{symbol}}", s), next: kit.fill("원화 가격과 전일 대비를 결론 한 줄로, 글로벌 달러 가격과 한국 프리미엄은 덧붙여요. 시세는 계속 바뀌니 시각을 함께 말해요. 'N원 밑으로 가면 알려 줘'면 goal_create로 이 도구를 30분 넘는 간격으로 다시 읽어요.", s) }
}

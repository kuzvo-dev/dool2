/**
 * 주가 보기: 로그인 없이 된다. 네이버페이 증권에서 종목 이름(또는 6자리 종목 코드)으로 지금 주가를 읽어 이름·코드·시장(코스피·코스닥)·현재가·전일 대비·등락률·전일 종가·시가·고가·저가·거래량·장 상태·시세 시각·링크를 돌려준다. '○○ 주가', '얼마야', '몇 % 올랐어', 'N% 넘게 움직이면 알려 줘'(지켜보기 기준가) 같은 질문에 뉴스(naver_news)로 짐작하지 말고 먼저 쓴다. 코스피·코스닥 같은 지수, 애플·AAPL 같은 해외 주식도 된다. 장이 닫혀 있으면 마지막 종가다. 이름이 비슷한 종목이 여럿이면 이름이 똑같은 것, 없으면 첫 번째를 읽고 나머지는 matches로 돌려준다.
 * @draft converted from v1 skills/naver/tools.json "stock" (v1 status: 검증됨(2026-11-21, 카카오·005930·에코프로비엠·코스피·AAPL·없는 이름, 장마감 종가·전일 종가·시가·고가·저가·거래량)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.query 종목 이름이나 종목 코드 하나 (예: "카카오", "005930", "에코프로비엠", "코스피", "AAPL"). '주가' 같은 말은 빼고 이름만
 * returns name: string 종목 이름
 * returns code: string 종목 코드 (예: 035720, 해외는 AAPL)
 * returns market: string 시장 (코스피·코스닥·국내지수·나스닥 증권거래소 등)
 * returns price: string 현재가 (장이 닫혔으면 마지막 종가, 예: 30,650)
 * returns change: string 전일 대비 (예: -1,250)
 * returns change_pct: string 등락률 % (예: -3.92)
 * returns direction: string 상승 · 하락 · 보합
 * returns prev_close: string 전일 종가 (지켜보기 기준가로 쓰기 좋다)
 * returns open: string 시가
 * returns high: string 고가
 * returns low: string 저가
 * returns volume: string 거래량
 * returns status: string 장 상태: OPEN 장중 · CLOSE 장마감 · PREOPEN 장 시작 전
 * returns traded_at: string 시세 시각 (그 시장 시간, 예: 2026-11-20T20:20:23+09:00)
 * returns currency: string 통화 (해외 주식만, 예: USD). 비면 원
 * returns link: string 네이버페이 증권 종목 화면
 * returns matches: list 이름으로 찾은 종목 (읽은 종목이 맨 앞이 아닐 수도 있다)
 */
async function stock(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://m.stock.naver.com/search", s))
  screen = undefined
  screen = await kit.waitFor(page, "종목")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "종목", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  await kit.typeInto(page, "종목", kit.fill("{{query}}", s))
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  // v1 read the response the page itself loads from /stock\.naver\.com/ac\?q=/ (pick items); see data.json
  s["all"] = s["all"] || undefined
  s["cands"] = kit.mapRows(kit.pick(s, "all[category=stock|index]"), {"name":"name","code":"code","market":"typeName","nation":"nationCode","category":"category","reuters":"reutersCode"}, 8)
  if (kit.fill("{{^cands.0}}1{{/cands.0}}", s).trim() !== '') {
    screen = screen || (await read())
    if (kit.has(screen, "종목")) return kit.stop("'{{query}}'(으)로 찾은 종목이 없어요. 회사 이름을 정확히(예: 삼성전자) 쓰거나 6자리 종목 코드로 다시 찾아요.", s, {})
  }
  s["exact"] = kit.filterRows(kit.pick(s, "cands"), "name", "eq", kit.fill("{{query}}", s))
  if (kit.fill("{{#exact.0}}1{{/exact.0}}", s).trim() !== '') {
    s["pick"] = kit.mapRows(kit.pick(s, "exact"), {"name":"name","code":"code","market":"market","nation":"nation","category":"category","reuters":"reuters"}, 1)
  }
  if (kit.fill("{{^exact.0}}1{{/exact.0}}", s).trim() !== '') {
    s["pick"] = kit.mapRows(kit.pick(s, "cands"), {"name":"name","code":"code","market":"market","nation":"nation","category":"category","reuters":"reuters"}, 1)
  }
  s["idx"] = kit.filterRows(kit.pick(s, "pick"), "category", "eq", kit.fill("index", s))
  s["kr"] = kit.filterRows(kit.pick(s, "pick[category=stock]"), "nation", "eq", kit.fill("KOR", s))
  s["world"] = kit.filterRows(kit.pick(s, "pick[category=stock]"), "nation", "ne", kit.fill("KOR", s))
  if (kit.fill("{{#kr.0}}1{{/kr.0}}", s).trim() !== '') {
    await page.goto(kit.fill("https://m.stock.naver.com/domestic/stock/{{pick.0.code}}/total", s))
    screen = undefined
  }
  if (kit.fill("{{#idx.0}}1{{/idx.0}}", s).trim() !== '') {
    await page.goto(kit.fill("https://m.stock.naver.com/domestic/index/{{pick.0.code}}/total", s))
    screen = undefined
  }
  if (kit.fill("{{#world.0}}1{{/world.0}}", s).trim() !== '') {
    await page.goto(kit.fill("https://m.stock.naver.com/worldstock/stock/{{pick.0.reuters}}/total", s))
    screen = undefined
  }
  if (kit.fill("{{^world.0}}1{{/world.0}}", s).trim() !== '') {
    s["qs"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.dehydratedState.queries"})
  }
  if (kit.fill("{{^world.0}}1{{/world.0}}", s).trim() !== '') {
    s["kb"] = kit.filterRows(kit.pick(s, "qs"), "queryKey.0.url", "eq", kit.fill("/stock/domestic/basic", s))
  }
  if (kit.fill("{{^world.0}}1{{/world.0}}", s).trim() !== '') {
    s["ki"] = kit.filterRows(kit.pick(s, "qs"), "queryKey.0.url", "eq", kit.fill("/stock/domestic/integration", s))
  }
  if (kit.fill("{{^world.0}}1{{/world.0}}", s).trim() !== '') {
    s["infos"] = kit.mapRows(kit.pick(s, "ki.0.state.data.result.totalInfos"), {"key":"key","value":"value"}, undefined)
  }
  if (kit.fill("{{#world.0}}1{{/world.0}}", s).trim() !== '') {
    // v1 read the response the page itself loads from //front-api/stock/foreign/basic\?code={{pick.0.reuters|url|re}}/ (pick result); see data.json
    s["wb"] = s["wb"] || undefined
  }
  if (kit.fill("{{#world.0}}1{{/world.0}}", s).trim() !== '') {
    s["infos"] = kit.mapRows(kit.pick(s, "wb.stockItemTotalInfos"), {"key":"key","value":"value"}, undefined)
  }
  s["prev"] = kit.filterRows(kit.pick(s, "infos"), "key", "eq", kit.fill("전일", s))
  s["open"] = kit.filterRows(kit.pick(s, "infos"), "key", "eq", kit.fill("시가", s))
  s["high"] = kit.filterRows(kit.pick(s, "infos"), "key", "eq", kit.fill("고가", s))
  s["low"] = kit.filterRows(kit.pick(s, "infos"), "key", "eq", kit.fill("저가", s))
  s["vol"] = kit.filterRows(kit.pick(s, "infos"), "key", "eq", kit.fill("거래량", s))
  s["matches"] = kit.mapRows(kit.pick(s, "cands"), {"name":"name","code":"code","market":"market"}, undefined)
  return { name: kit.value("{{kb.0.state.data.result.stockName}}{{wb.stockName}}", s), code: kit.value("{{pick.0.code}}", s), market: kit.value("{{pick.0.market}}", s), price: kit.value("{{kb.0.state.data.result.closePrice}}{{wb.closePrice}}", s), change: kit.value("{{kb.0.state.data.result.compareToPreviousClosePrice}}{{wb.compareToPreviousClosePrice}}", s), change_pct: kit.value("{{kb.0.state.data.result.fluctuationsRatio}}{{wb.fluctuationsRatio}}", s), direction: kit.value("{{kb.0.state.data.result.compareToPreviousPrice.text}}{{wb.compareToPreviousPrice.text}}", s), prev_close: kit.value("{{prev.0.value}}", s), open: kit.value("{{open.0.value}}", s), high: kit.value("{{high.0.value}}", s), low: kit.value("{{low.0.value}}", s), volume: kit.value("{{vol.0.value}}", s), status: kit.value("{{kb.0.state.data.result.marketStatus}}{{wb.marketStatus}}", s), traded_at: kit.value("{{kb.0.state.data.result.localTradedAt}}{{wb.localTradedAt}}", s), currency: kit.value("{{wb.currencyType.code}}", s), link: kit.value("{{kb.0.state.data.result.endUrl}}{{wb.endUrl}}", s), matches: kit.value("{{matches}}", s), next: kit.fill("현재가·전일 대비·등락률을 시세 시각과 함께 show_result 한 장으로 보여 줘요. 장마감(CLOSE)이면 마지막 종가라고 짚어요. 등락률(change_pct)은 전일 종가(prev_close) 대비예요. 'N% 넘게 움직이면 알려 줘'면 지금 price와 prev_close를 기준가로 적어 두고, 살펴볼 때마다 이 도구로 다시 읽어 견줘요. 다른 종목을 말한 것 같으면 matches에서 골라 code로 다시 불러요.", s) }
}

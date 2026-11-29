/**
 * 국내선 항공권 비교: 로그인 없이 된다. 네이버 항공권에서 국내선 편도를 여러 항공사(대한항공·아시아나·제주항공·진에어·티웨이·이스타·에어부산·파라타 등) 한 번에 찾아 편마다 항공사·출발/도착 시각·소요 시간·좌석 등급·가격을 돌려준다. 기본은 가격 낮은 순. '제일 싼 비행기', '저녁 비행기 있어?'에 항공사 사이트를 하나씩 열기 전에 먼저 쓴다. 왕복이면 가는 날·오는 날을 따로 두 번 부른다. 예매는 그 항공사 도구나 사이트에서 승인받고 한다.
 * @draft converted from v1 skills/naver-flight/tools.json "search" (v1 status: 검증됨(2026-11-26, 김포→제주 12/15 가격 낮은 순·출발 시간대·최대 가격, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발 공항 코드 (김포 GMP, 인천 ICN, 제주 CJU, 김해 PUS, 대구 TAE, 광주 KWJ, 청주 CJJ, 여수 RSU, 울산 USN, 포항 KPO, 양양 YNY, 사천 HIN, 무안 MWX, 군산 KUV, 원주 WJU)
 * @param {string} args.to 도착 공항 코드 (위와 같음)
 * @param {string} args.date 가는 날 YYYY-MM-DD (예: 2026-12-15)
 * @param {string} [args.after] 이 시각 이후 출발만 (예: 18:00)
 * @param {string} [args.before] 이 시각 이전 출발만 (예: 12:00)
 * @param {number} [args.max_price] 이 가격(원) 이하만
 * @param {boolean} [args.by_time] true면 출발 빠른 순 (기본은 가격 낮은 순)
 * returns flights: list 항공편 (같은 편이 좌석 등급마다 따로 나와요)
 */
async function search(args = {}) {
  const s = kit.scope(args, {"by_time":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://flight.naver.com/flights/domestic/{{from}}-{{to}}-{{date|digits}}?adult=1&fareType=YC", s))
  screen = undefined
  screen = await kit.waitFor(page, "출발시각 빠른 순|항공편이 없|검색 결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "출발시각 빠른 순|항공편이 없|검색 결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "항공편이 없|검색 결과가 없")) return kit.stop("{{date}} {{from}}→{{to}} 국내선 항공편이 없어요. 날짜나 공항(예: 김포 대신 인천)을 바꿔 다시 찾아요.", s, {})
  if (kit.fill("{{^by_time}}1{{/by_time}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("출발시각 빠른 순", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  if (kit.fill("{{^by_time}}1{{/by_time}}", s).trim() !== '') {
    // v1 slept 800 ms here; the sandbox has no timers, the next read polls instead
  }
  if (kit.fill("{{^by_time}}1{{/by_time}}", s).trim() !== '') {
    try {
      await kit.clickText(page, kit.fill("가격 낮은 순", s))
      screen = undefined
    } catch (err) {
      // optional step in v1
    }
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "[class*=\"domestic_Flight\"]" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["f1"] = kit.filterRows(kit.pick(s, "all"), "depart", "gte", kit.fill("{{after}}", s))
  s["f2"] = kit.filterRows(kit.pick(s, "f1"), "depart", "lte", kit.fill("{{before}}", s))
  s["flights"] = kit.filterRows(kit.pick(s, "f2"), "price", "lte", kit.fill("{{max_price}}", s))
  return { flights: kit.value("{{flights}}", s), next: kit.fill("결론 한 줄: 가장 싼 편(항공사·출발 시각·좌석 등급·가격). show_list로 3~6편(title=출발→도착 시각·항공사, sub=좌석 등급·소요 시간, value=가격)을 붙여요. 가격은 어른 1명 편도, 결제 수단 할인 전이에요. 왕복이면 오는 날도 이 도구로 따로 찾아 합계를 말해요. 예매를 원하면 그 항공사로 예매를 준비한다고 제안해요(결제는 승인 뒤).", s), screen: s.__screen }
}

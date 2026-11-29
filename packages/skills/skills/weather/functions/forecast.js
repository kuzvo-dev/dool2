/**
 * 날씨: 날씨를 물으면 먼저 쓴다(브라우저로 날씨 사이트를 열지 않는다). 지역(시·구·동) 하나로 지금 기온·요약, 미세먼지·자외선, 오늘부터 열흘 예보(오전·오후 하늘과 비 올 확률, 최저·최고 기온)를 한 번에 돌려준다. 묻는 날의 줄만 골라 2~3문장으로 답하고 우산·옷차림 한마디를 붙인다. 지역을 안 말하면 기억된 동네나 서울로 본다. 시간대별(몇 시에 비)이 꼭 필요할 때만 브라우저로 더 본다.
 * @draft converted from v1 skills/weather/tools.json "forecast" (v1 status: 검증됨(2026-11-26, 서울·부산 해운대구·성수동·없는 지역)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.place 지역 이름 (예: 서울, 부산 해운대구, 성수동)
 * returns area: string 찾은 지역
 * returns now: string 지금 기온
 * returns summary: string 어제와 비교·지금 하늘
 * returns air: strings 미세먼지·초미세먼지·자외선
 * returns days: list 오늘부터 날짜별 예보
 */
async function forecast(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://search.naver.com/search.naver?query={{place|url}}%20%EB%82%A0%EC%94%A8", s))
  screen = undefined
  screen = await kit.waitFor(page, "최저기온|검색결과가 없습니다")
  screen = await kit.waitFor(page, "최저기온")
  if (!screen.found) return kit.stop("'{{place}}' 날씨를 찾지 못했어요. 시·구·동 이름으로 다시 찾아볼게요.", s)
  screen = screen || (await read())
  // v1 extracted ".weather_info" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["info"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted ".title_area h2, .select_box .btn_select" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["where"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted ".week_item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["days"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { area: kit.value("{{where.0.name}}", s), now: kit.value("{{info.0.now}}", s), summary: kit.value("{{info.0.summary}}", s), air: kit.value("{{info.0.air}}", s), days: kit.value("{{days}}", s), next: kit.fill("묻는 날의 줄로 짧게 답해요. 비 올 확률이 40% 넘으면 우산, 일교차가 크면 겉옷을 한마디로 권해요.", s), screen: s.__screen }
}

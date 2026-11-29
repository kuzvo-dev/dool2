/**
 * 대중교통 길찾기: 로그인 없이 된다. 출발지에서 도착지까지 지하철·버스 길을 카카오맵에서 찾아, 빠른 순서대로 경로마다 걸리는 시간·요금·환승 횟수·걷는 시간과 구간(무엇을 어디서 어디까지 타는지)·구간마다 그 정류장·역의 막차 시각을 돌려준다. 길·환승·막차·첫차·'몇 시까지 나가야 해' 같은 물음에 먼저 쓴다. 막차가 궁금하면 구간 막차를 보고 '늦어도 언제 어디서 타야 하는지'를 계산해 가장 늦게까지 되는 경로를 고른다(앞 구간 막차가 늦어도 갈아탈 곳 막차가 먼저 끊길 수 있다). 결과는 show_route로 경로 카드를 붙여 보여 준다.
 * @draft converted from v1 skills/kakao-map/tools.json "transit" (v1 status: 검증됨(2026-11-19, 강남역→대화역 8경로·구간 막차, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.from 출발지: 역·정류장·장소 이름 (예: 강남역, 판교역, 서울시청)
 * @param {string} args.to 도착지: 역·정류장·장소 이름 (예: 대화역, 일산 호수공원)
 * returns from: string 카카오맵이 고른 출발지 (예: 강남역 2호선). 사용자가 말한 곳과 다르면 확인해요
 * returns to: string 카카오맵이 고른 도착지
 * returns link: string 카카오맵에서 이 길찾기를 여는 주소
 * returns routes: list 경로 (빠른 순)
 */
async function transit(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://map.kakao.com/?q={{from|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v1/mapsearch/map\?q=/ (pick place.0); see data.json
  s["s"] = s["s"] || undefined
  await page.goto(kit.fill("https://map.kakao.com/?q={{to|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //api/v1/mapsearch/map\?q=/ (pick place.0); see data.json
  s["e"] = s["e"] || undefined
  await page.goto(kit.fill("https://map.kakao.com/?map_type=TYPE_MAP&target=traffic&rt={{s.x}},{{s.y}},{{e.x}},{{e.y}}&rt1={{s.name|url}}&rt2={{e.name|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //route/pubtrans\.json/ (pick in_local.routes); see data.json
  s["found"] = s["found"] || undefined
  s["routes"] = kit.mapRows(kit.pick(s, "found"), {"kind":"type","time":"time.text","minutes":"time.value","fare":"fare.text","transfers":"transfers","walk":"walkingTime.text","legs":"summaries.*.infomation","last":"steps.*.expectedTime.lastTime","first":"steps.*.expectedTime.firstTime"}, 8)
  return { from: kit.value("{{s.name}}", s), to: kit.value("{{e.name}}", s), link: kit.value("https://map.kakao.com/?map_type=TYPE_MAP&target=traffic&rt={{s.x}},{{s.y}},{{e.x}},{{e.y}}&rt1={{s.name|url}}&rt2={{e.name|url}}", s), routes: kit.value("{{routes}}", s), next: kit.fill("막차를 물었으면 경로마다 '늦어도 출발 시각'을 셈해 가장 늦게까지 되는 길과 가장 빠른 길을 골라요. show_route로 경로 카드를 붙이고, 답 글은 결론 한 줄(언제·어디서·무엇을)과 놓쳤을 때 대안만.", s) }
}

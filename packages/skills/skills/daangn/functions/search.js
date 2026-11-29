/**
 * 중고 매물 찾기: 로그인 없이 된다. 당근 중고거래에서 동네 근처 매물을 찾아 제목·가격·동네·올린 때·판매 상태·사진·링크를 돌려준다. 중고 매물·직거래 질문에 중고나라(joongna_search)·번개장터(bunjang_search)와 함께 쓴다. 동네(region)를 주면 그 동네 근처에서 찾고(예: 역삼동, 성수동1가), 없으면 이 브라우저에 지난번 정한 동네에서 찾는다(결과의 searched_region). '25만 원 아래'면 max_price. 제목에 '삽니다·구해요'(사는 글)나 칩·부품만 파는 글이 섞이니 제목을 보고 거른다.
 * @draft converted from v1 skills/daangn/tools.json "search" (v1 status: 검증됨(2026-11-21, 닌텐도 스위치·갤럭시 버즈4, 동네 바꾸기 역삼동·성복동, 가격 거르기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 물건 (예: 닌텐도 스위치, 아기 의자)
 * @param {string} [args.region] 동네 이름 (읍·면·동, 예: 역삼동, 성수동1가, 서초4동). 같은 이름이 여럿이면 첫 동네라 헷갈리면 비워 둔다. 없으면 지난번 동네
 * @param {number} [args.min_price] 최소 가격(원). 칩·부품·사는 글을 거르려면 시세의 절반쯤으로
 * @param {number} [args.max_price] 최대 가격(원) (예: 25만 원 아래면 250000)
 * @param {boolean} [args.on_sale] 판매 중인 매물만 (기본 예). 예약중·거래완료까지 보려면 false
 * @param {number} [args.limit] 몇 개까지 (기본 20)
 * returns searched_region: string 찾아본 동네 (그 근처 매물이 나온다)
 * returns items: list 매물 (화면 순서대로)
 */
async function search(args = {}) {
  const s = kit.scope(args, {"on_sale":true,"limit":20})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.daangn.com/kr/search/buy-sell/?q={{keyword|url}}{{#on_sale}}&only_on_sale=true{{/on_sale}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "중고거래 검색 결과|검색 결과가 없|검색결과가 없")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "중고거래 검색 결과|검색 결과가 없|검색결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  s["shell"] = await kit.embedded(page, undefined, {"css":"script","pick":"state.loaderData.routes/_buy-sell-shell","after":"window.__remixContext ="})
  if (kit.fill("{{#region}}1{{/region}}", s).trim() !== '') {
    if (!(await kit.clickText(page, kit.fill("{{shell.searchRegion.fullName}}", s)))) return kit.stop("Could not find {{shell.searchRegion.fullName}} on the page", s)
    screen = undefined
  }
  if (kit.fill("{{#region}}1{{/region}}", s).trim() !== '') {
    await kit.typeInto(page, "지역 검색|지역 이름|서초4동", kit.fill("{{region}}", s))
    screen = undefined
  }
  if (kit.fill("{{#region}}1{{/region}}", s).trim() !== '') {
    // v1 read the response the page itself loads from //kr/api/v1/regions/keyword\?/ (pick locations); see data.json
    s["places"] = s["places"] || undefined
  }
  if (kit.fill("{{^region}}1{{/region}}", s).trim() !== '') {
    screen = screen || (await read())
    if (kit.has(screen, "검색 결과가 없|검색결과가 없|지역을 찾을 수 없")) return kit.stop("당근에 '{{keyword}}' 매물이 지금 이 동네 근처에 없어요. 다른 이름이나 다른 동네로 찾아볼까요?", s, {})
  }
  if (kit.fill("{{#places.0.id}}1{{/places.0.id}}", s).trim() !== '') {
    await page.goto(kit.fill("https://www.daangn.com/kr/search/buy-sell/?q={{keyword|url}}{{#on_sale}}&only_on_sale=true{{/on_sale}}&in={{places.0.name|url}}-{{places.0.id}}", s))
    screen = undefined
  }
  if (kit.fill("{{#places.0.id}}1{{/places.0.id}}", s).trim() !== '') {
    screen = await kit.waitFor(page, "중고거래 검색 결과|검색 결과가 없|검색결과가 없")
    if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "중고거래 검색 결과|검색 결과가 없|검색결과가 없", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  }
  if (kit.fill("{{#places.0.id}}1{{/places.0.id}}", s).trim() !== '') {
    s["shell"] = await kit.embedded(page, undefined, {"css":"script","pick":"state.loaderData.routes/_buy-sell-shell","after":"window.__remixContext ="})
  }
  s["cheap"] = kit.filterRows(kit.pick(s, "shell.buySellArticles"), "price", "lte", kit.fill("{{max_price}}", s))
  s["found"] = kit.filterRows(kit.pick(s, "cheap"), "price", "gte", kit.fill("{{min_price}}", s))
  s["items"] = kit.mapRows(kit.pick(s, "found"), {"title":"title","price":"price","region":"region.name","posted":"createdAt","bumped":"boostedAt","status":"status","link":"https://www.daangn.com{{href}}","image":"thumbnail"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { searched_region: kit.value("{{shell.searchRegion.fullName}}", s), items: kit.value("{{items}}", s), next: kit.fill("찾아본 동네(searched_region)를 먼저 말하고, 사는 글·칩·부품은 빼고 조건에 맞는 매물 3~5개를 가격·동네·올린 때와 함께 보여 줘요. 중고나라(joongna_search)·번개장터(bunjang_search) 결과와 함께 대략의 시세를 말해요. 상태 설명은 그 매물의 link를 browser_open으로 열어 봐요.", s) }
}

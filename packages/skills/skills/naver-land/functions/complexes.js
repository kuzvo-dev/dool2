/**
 * 단지 찾기: 로그인 없이 된다. 아파트·빌라(연립)·재건축 단지를 이름(+동네)으로 네이버페이 부동산에서 찾아 단지 번호(complex_id)·이름·주소(시·구·동)·종류를 돌려준다. 실거래가·시세를 물으면 블로그·뉴스보다 이걸 먼저 쓰고, 고른 단지의 complex_id로 naver_land_trades를 부른다. 같은 이름이 여러 곳이면 사용자가 말한 동네와 맞는 단지를 고르고, 동네를 모르면 2~3곳을 보여 주고 물어요. 결과가 없으면 이름을 줄이거나(예: '래미안크레시티아파트' → '래미안크레시티') 동네를 빼고 다시 찾는다. 단지로 묶이지 않은 다세대·단독주택은 여기 없다.
 * @draft converted from v1 skills/naver-land/tools.json "complexes" (v1 status: 검증됨(2026-11-19, 래미안크레시티·은마 단지 번호까지, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.name 단지 이름 (예: 래미안크레시티, 은마, 헬리오시티). '아파트'는 빼도 돼요
 * @param {string} [args.area] 동네 이름 하나 (예: 전농동, 대치동, 송파구). 같은 이름의 단지가 많을 때 붙여요. '서울 동대문구'처럼 시를 붙이지 않아요
 * returns complexes: list 찾은 단지 (이름이 맞는 순)
 */
async function complexes(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://fin.land.naver.com/search?q={{name|url}}{{#area}}%20{{area|url}}{{/area}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //search/autocomplete/complexes\?keyword=/ (pick result.list); see data.json
  s["found"] = s["found"] || undefined
  s["complexes"] = kit.mapRows(kit.pick(s, "found"), {"complex_id":"complexNumber","name":"complexName","address":"legalDivisionName","type":"type","link":"https://fin.land.naver.com/complexes/{{complexNumber}}?tab=transaction"}, 10)
  return { complexes: kit.value("{{complexes}}", s), next: kit.fill("사용자가 말한 동네와 맞는 단지 하나면 바로 naver_land_trades(complex_id)로 최근 거래를 봐요. 비었으면 이름을 줄이거나 동네를 빼고 다시 찾고, 그래도 없으면 단지로 묶이지 않은 집이라 여기선 안 나온다고 말해요.", s) }
}

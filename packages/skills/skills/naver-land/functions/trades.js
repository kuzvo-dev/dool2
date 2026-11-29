/**
 * 실거래가 보기: 로그인 없이 된다. 단지 하나의 국토교통부 신고 실거래(최근 1년, 최신 순)를 면적(평형) 하나·거래 종류 하나로 돌려준다: 계약일·층·동·거래가(매매) 또는 보증금·월세(전월세)·갱신·해제 여부. 단지 이름·세대수·사용승인과 그 단지의 면적 목록(areas: 평형 번호·전용㎡·공급㎡·평)도 함께 온다. complex_id는 naver_land_complexes로 먼저 찾는다. 평형을 안 주면 대표 평형이 오니, 사용자가 말한 면적(예: 34평·84㎡)이 다르면 areas의 pyeong_types 번호로 다시 부른다. 거래가 비면 그 기간에 신고가 없는 것이라 years를 3·5로 늘려 본다.
 * @draft converted from v1 skills/naver-land/tools.json "trades" (v1 status: 검증됨(2026-11-19, 래미안크레시티 매매·전세·평형 고르기·3년, 은마 월세, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {number} args.complex_id 단지 번호 (naver_land_complexes의 complex_id, 예: 103797)
 * @param {number} [args.pyeong_type] 평형 번호 (이 도구 결과 areas의 pyeong_types 중 하나). 안 주면 그 단지의 대표 평형. 같은 전용면적이면 A·B·C 어느 번호든 거래 목록이 같아요
 * @param {string} [args.trade] 거래 종류: A1 매매 · B1 전세 · B2 월세 (A1 | B1 | B2)
 * @param {string} [args.years] 몇 년 치 거래를 볼지 (거래가 드문 빌라·소단지는 3이나 5) (1 | 3 | 5)
 * returns name: string 단지 이름
 * returns households: string 세대수 (예: 2,397)
 * returns approved: string 사용승인 (예: 2014. 10.(13년차))
 * returns area: string 거래 목록의 면적: 공급㎡ (전용㎡) (예: 112.53A㎡ (84.96A))
 * returns link: string 이 면적·거래 종류의 실거래가 화면
 * returns areas: list 이 단지의 평형 묶음
 * returns trades: list 실거래 (최신 순)
 */
async function trades(args = {}) {
  const s = kit.scope(args, {"trade":"A1","years":"1"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://fin.land.naver.com/complexes/{{complex_id}}?tab=transaction{{#pyeong_type}}&transactionPyeongTypeNumber={{pyeong_type}}{{/pyeong_type}}&transactionTradeType={{trade}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //complex/pyeongGroups\?complexNumber={{complex_id}}/ (pick result); see data.json
  s["groups"] = s["groups"] || undefined
  // v1 read the response the page itself loads from //complex/pyeong/realPrice/list\?complexNumber={{complex_id}}&.*pyeongTypeNumber={{#pyeong_type}}{{pyeong_type}}{{/pyeong_type}}{{^pyeong_type}}[1-9]\d*{{/pyeong_type}}&.*tradeType={{trade}}/ (pick result); see data.json
  s["rows"] = s["rows"] || undefined
  try {
    await kit.clickText(page, kit.fill("{{years}}년", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  // v1 read the response the page itself loads from //complex/pyeong/realPrice/list\?complexNumber={{complex_id}}&.*pyeongTypeNumber={{#pyeong_type}}{{pyeong_type}}{{/pyeong_type}}{{^pyeong_type}}[1-9]\d*{{/pyeong_type}}&.*tradeType={{trade}}/ (pick result); see data.json
  s["rows"] = s["rows"] || undefined
  screen = screen || (await read())
  s["sel"] = kit.find(screen, {"name":"([^\\n]+)\\n(?:VR\\n투어\\n)?알림\\n관심단지","households":"([\\d,]+)세대","approved":"세대\\s*(\\d{4}\\. ?\\d{1,2}\\.(?:\\s*\\(\\d+년차\\))?)","area":"(\\d+(?:\\.\\d+)?[A-Z]?㎡ \\(\\d+(?:\\.\\d+)?[A-Z]?\\))"})
  s["areas"] = kit.mapRows(kit.pick(s, "groups"), {"pyeong":"representativePyeongName","pyeong_types":"pyeongTypes.*.number","names":"pyeongTypes.*.name","exclusive_m2":"pyeongTypes.*.exclusiveArea","supply_m2":"pyeongTypes.*.supplyArea","households":"householdCount"}, undefined)
  s["trades"] = kit.mapRows(kit.pick(s, "rows"), {"date":"tradeDate","floor":"floor","dong":"dongName","price":"dealPrice","deposit":"deposit","rent":"monthlyRent","previous_deposit":"alreadyDeposit","previous_rent":"alreadyMonthlyRent","kind":"{{tradeCategory}}{{#isRenew}} · 갱신{{/isRenew}}{{#isDelete}} · 해제{{/isDelete}}"}, 40)
  return { name: kit.value("{{sel.name}}", s), households: kit.value("{{sel.households}}", s), approved: kit.value("{{sel.approved}}", s), area: kit.value("{{sel.area}}", s), link: kit.value("https://fin.land.naver.com/complexes/{{complex_id}}?tab=transaction{{#pyeong_type}}&transactionPyeongTypeNumber={{pyeong_type}}{{/pyeong_type}}&transactionTradeType={{trade}}", s), areas: kit.value("{{areas}}", s), trades: kit.value("{{trades}}", s), next: kit.fill("최근 거래는 show_list로 줄마다 붙여요: title 계약일, sub 면적·층(동), value 가격(17억 9,000만처럼 억·만 원으로), 해제된 거래는 state로. 답 글은 최근 거래 한 줄과 최근 3개월 범위만. 면적이 사용자가 말한 것과 다르면 areas의 번호로 다시 불러요. trades가 비면 그 기간에 신고된 거래가 없는 것이니 years를 늘려 보고, 그래도 없으면 그렇다고 말해요.", s) }
}

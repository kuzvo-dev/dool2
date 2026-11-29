/**
 * 요금제 찾기: 로그인 없이 된다. KT 모바일 요금제 목록(요금제 이름·데이터·음성/문자·월 요금·선택약정 할인가·자세히 보기 링크)을 돌려준다. '더 싼 요금제 있어?', '데이터 무제한 얼마야?'에 쓴다. max_price를 주면 월 요금이 그 이하인 것만. 온라인 전용(요고)은 kind로 고른다. 지금 쓰는 요금제·사용량과 견주려면 kt_usage, 실제로 바꾸려면 kt_change_plan.
 * @draft converted from v1 skills/kt/tools.json "plans" (v1 status: 검증됨(2026-11-17, 통합요금제 5개·온라인전용 탭·월 요금 상한 거르기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.kind] 요금제 묶음. 통합요금제(매장·일반) 또는 온라인전용(요고, 더 싼 온라인 가입용) (통합요금제 | 온라인전용(요고))
 * @param {number} [args.max_price] 월 요금 상한(원, 할인 전 기본 요금 기준). 예: 50000
 * returns plans: list 요금제
 */
async function plans(args = {}) {
  const s = kit.scope(args, {"kind":"통합요금제"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://product.kt.com/wDic/index.do?CateCode=6002", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "table.plan-list tr"; read the screen instead
  try {
    await kit.clickText(page, kit.fill("{{kind}}", s))
    screen = undefined
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "table.plan-list tr:has(th.title)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["plans"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { plans: kit.value("{{plans}}", s), next: kit.fill("사용자가 쓰는 데이터 양에 맞는 2~3개를 골라 월 요금과 함께 짧게 보여 줘요. '~'가 붙은 요금은 그 묶음의 가장 싼 단계예요(자세한 단계는 link). 바꾸려면 kt_change_plan.", s), screen: s.__screen }
}

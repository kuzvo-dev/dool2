/**
 * 요금제 찾기: 로그인 없이 된다. LG U+ 모바일 통합 요금제를 묶음별로 돌려준다(요금제 이름·데이터·월 요금·약정 할인가). group: 'MB~ 월'=데이터 30GB 아래 데이터플랜(싼 쪽, 기본), 'GB~ 월'=31GB 이상 데이터플랜, '무제한 월'=무제한 플러스플랜. max_price로 월 요금 상한. '더 싼 요금제 있어?'에 쓴다. 지금 쓰는 양은 lguplus_usage, 바꾸려면 lguplus_change_plan.
 * @draft converted from v1 skills/lguplus/tools.json "plans" (v1 status: 검증됨(2026-11-18, 통합 요금제 세 묶음 펼쳐 읽기·월 요금 상한)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.group] 요금제 묶음: 'MB~ 월'(30GB 아래, 싼 쪽) · 'GB~ 월'(31GB 이상) · '무제한 월'(무제한 플러스플랜) (MB~ 월 | GB~ 월 | 무제한 월)
 * @param {number} [args.max_price] 월 요금 상한(원, 약정 할인 전). 예: 50000
 * returns plans: list 요금제
 */
async function plans(args = {}) {
  const s = kit.scope(args, {"group":"MB~ 월"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lguplus.com/mobile/plan/mplan/plan-all", s))
  screen = undefined
  screen = await kit.waitFor(page, "MB~\\s*월 [\\d,]+원~")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "MB~\\s*월 [\\d,]+원~", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  // v1 slept 1000 ms here; the sandbox has no timers, the next read polls instead
  if (!(await kit.clickText(page, kit.fill("{{group}}", s)))) return kit.stop("Could not find {{group}} on the page", s)
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "ul.plan-list > li" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["plans"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { plans: kit.value("{{plans}}", s), next: kit.fill("사용자가 쓰는 데이터 양에 맞는 2~3개를 월 요금·약정 할인가와 함께 짧게 보여 줘요. 다른 묶음도 보려면 group을 바꿔 다시 불러요. 바꾸려면 lguplus_change_plan.", s), screen: s.__screen }
}

/**
 * 요금제 찾기: 로그인 없이 된다. SK텔레콤 T world의 데이터 적게 쓰는 사람용 '라이트' 요금제를 묶음별로 읽어 요금제 이름·데이터·월 요금·선택약정 반영가·요금제 id를 돌려준다. group: '라이트 39'=월 3.9~4.9만 원(가장 쌈, 기본), '라이트 55'=5.5~5.9만 원, '라이트 69'=6.9~7.9만 원(100GB 이상). max_price로 월 요금 상한. '데이터 덜 쓰는데 더 싼 요금제 있어?'에 쓴다. 무제한(베스트) 요금제는 link의 요금제 화면에서 본다. 지금 쓰는 양은 skt_usage, 바꾸려면 skt_change_plan.
 * @draft converted from v1 skills/skt/tools.json "plans" (v1 status: 검증됨(2026-11-18, 라이트 세 묶음 펼쳐 읽기·월 요금 상한)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.group] 요금제 묶음: '라이트 39'(월 3.9~4.9만 원) · '라이트 55'(5.5~5.9만 원) · '라이트 69'(6.9~7.9만 원, 100GB 이상) (라이트 39 | 라이트 55 | 라이트 69)
 * @param {number} [args.max_price] 월 요금 상한(원, 선택약정 전). 예: 45000
 * returns plans: list 요금제
 */
async function plans(args = {}) {
  const s = kit.scope(args, {"group":"라이트 39"})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tworld.co.kr/web/product/plan/list", s))
  screen = undefined
  screen = await kit.waitFor(page, "선택약정 반영 시")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "선택약정 반영 시", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  if (!(await kit.clickText(page, kit.fill("라이트", s)))) return kit.stop("Could not find 라이트 on the page", s)
  screen = undefined
  screen = await kit.waitFor(page, "{{group}}")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "{{group}}", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  if (!(await kit.clickText(page, kit.fill("{{group}}", s)))) return kit.stop("Could not find {{group}} on the page", s)
  screen = undefined
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  // v1 extracted "a[href*='/product/callplan/']" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["plans"] = kit.filterRows(kit.pick(s, "found"), "price", "lte", kit.fill("{{max_price}}", s))
  return { plans: kit.value("{{plans}}", s), next: kit.fill("사용자가 쓰는 데이터 양에 맞는 1~3개를 월 요금·선택약정 반영가로 짧게 보여 줘요. 다른 묶음은 group을 바꿔 다시 불러요. 바꾸려면 skt_change_plan.", s), screen: s.__screen }
}

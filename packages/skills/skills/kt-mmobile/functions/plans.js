/**
 * 요금제 찾기: 로그인 없이 된다. kt M모바일 유심/eSIM 요금제 목록(요금제 이름·망(LTE/5G)·데이터·음성·문자·월 기본료·할인 후 월 요금·요금제 코드)을 인기순으로 돌려준다. '더 싼 요금제 있어?', '7GB 요금제 얼마야?'에 쓴다. max_price는 월 기본료 상한, keyword는 이름에 든 말(예: 7GB, 5G, 무제한). 지금 쓰는 양과 견주려면 kt_mmobile_usage, 실제로 바꾸려면 kt_mmobile_change_plan.
 * @draft converted from v1 skills/kt-mmobile/tools.json "plans" (v1 status: 검증됨(2026-11-17, 유심 요금제 193개 인기순·월 기본료 상한·이름 거르기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.keyword] 요금제 이름에 든 말 (예: 7GB, 5G, 맘껏). 없으면 전체
 * @param {number} [args.max_price] 월 기본료 상한(원, VAT 포함). 예: 30000
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns plans: list 요금제 (인기순)
 */
async function plans(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ktmmobile.com/rate/rateList.do", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list "li.rate-plan__item h3"; read the screen instead
  screen = screen || (await read())
  // v1 extracted "li.rate-plan__item" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["cheap"] = kit.filterRows(kit.pick(s, "all"), "price", "lte", kit.fill("{{max_price}}", s))
  s["hits"] = kit.filterRows(kit.pick(s, "cheap"), "name", "contains", kit.fill("{{keyword}}", s))
  s["plans"] = kit.mapRows(kit.pick(s, "hits"), {"name":"name","network":"network","data":"data","voice":"voice","sms":"sms","price":"price","promo_price":"promo_price","plan_code":"plan_code"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { plans: kit.value("{{plans}}", s), next: kit.fill("사용자가 쓰는 데이터 양에 맞는 2~3개를 월 기본료와 할인 후 요금(몇 달 할인인지는 요금제 화면 확인)으로 짧게 보여 줘요. 바꾸려면 kt_mmobile_change_plan에 요금제 이름을 넘겨요.", s), screen: s.__screen }
}

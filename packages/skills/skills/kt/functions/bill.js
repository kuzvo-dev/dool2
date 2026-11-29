/**
 * 요금 확인: 이번 달 지금까지 쓴 요금(실시간 요금)이나 지난달 청구 요금(요금명세서, 항목별)을 KT 마이에서 읽는다. 로그인해야 한다. '이번 달 요금 얼마야?', '지난달 왜 더 나왔어?'에 쓴다. 지난달과 견주려면 month에 지난달을 넣는다.
 * @draft converted from v1 skills/kt/tools.json "bill" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.month] 청구 월 YYYY-MM (예: 2026-10). 없으면 이번 달 실시간 요금
 */
async function bill(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://my.kt.com/usage/MobileRealtimeFeeList.do", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "reCAPTCHA|아이디 저장|비밀번호 찾기|간편 로그인")) return kit.stop("KT 요금을 보려면 먼저 KT를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("KT 마이 '모바일 실시간요금' 화면이에요. month가 비었으면 이번 달 지금까지 요금 합계와 큰 항목(기본료·할인·부가서비스·소액결제·콘텐츠)을 읽어요. month({{month}})가 있으면 https://my.kt.com/bill/BillChargeTotalList.do (요금명세서)를 열어 그 달 청구 금액·납부 기한·항목별 금액을 읽고, 왜 더 나왔냐고 물으면 그 전달과 견줘 늘어난 항목을 짚어요. 숫자는 화면 그대로 적어요. '납부'·'즉시납부' 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('kt')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

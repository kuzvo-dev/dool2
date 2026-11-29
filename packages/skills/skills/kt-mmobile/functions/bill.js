/**
 * 요금 확인: 청구 요금(월별 합계·항목별 금액·납부 상태)을 kt M모바일 마이페이지 '요금조회'에서 읽는다. 로그인해야 한다. '지난달 요금 왜 더 나왔어?'에 쓴다: 그 달과 전달 항목을 견준다.
 * @draft converted from v1 skills/kt-mmobile/tools.json "bill" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.month] 청구 월 YYYY-MM (예: 2026-10). 없으면 가장 최근 청구
 */
async function bill(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ktmmobile.com/mypage/chargeView01.do", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "아이디|요금")
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|아이디 저장|간편 로그인|로그인 상태 유지")) return kit.stop("kt M모바일 요금을 보려면 먼저 kt M모바일을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("kt M모바일 마이페이지 '요금조회' 화면이에요. month({{month}})가 있으면 그 달을, 없으면 가장 최근 청구 월을 골라 청구 합계·납부 기한·납부 상태와 항목별 금액(기본료·할인·부가서비스·소액결제·통화료)을 화면 그대로 읽어요. 왜 더 나왔냐고 물으면 그 전달도 열어 늘어난 항목을 짚어요. '납부하기'는 누르지 않아요. 로그인 화면이 나오면 connect_ask('kt-mmobile')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

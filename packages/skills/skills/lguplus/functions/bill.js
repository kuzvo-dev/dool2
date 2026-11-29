/**
 * 요금 확인: 이번 달 지금까지 요금(실시간 요금)이나 청구 요금(월별 합계·항목별)을 LG U+ MY의 요금 조회 화면에서 읽는다. 로그인해야 한다. '이번 달 요금 얼마 나와?', '지난달 왜 더 나왔어?'에 쓴다.
 * @draft converted from v1 skills/lguplus/tools.json "bill" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.month] 청구 월 YYYY-MM (예: 2026-10). 없으면 이번 달 실시간 요금
 */
async function bill(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.lguplus.com/mypage", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "아이디|U\\+ID|MY")
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|비밀번호 재설정|다른 방법으로 로그인|간편 로그인|U\\+ID로 로그인|로그인 상태 유지")) return kit.stop("LG U+ 요금을 보려면 먼저 LG U+를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("LG U+ MY 화면이에요. MY 메뉴의 '요금 조회/납부'로 가요. month({{month}})가 비었으면 이번 달 실시간 요금 합계와 큰 항목을, 있으면 그 달 청구서의 합계·납부 기한·납부 상태·항목별 금액(기본료·할인·부가서비스·소액결제)을 화면 그대로 읽어요. 왜 더 나왔냐고 물으면 그 전달과 견줘 늘어난 항목을 짚어요. '납부하기'는 누르지 않아요. 로그인 화면이 나오면 connect_ask('lguplus')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

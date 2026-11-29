/**
 * 요금 확인: 이번 달 지금까지 요금(실시간 이용요금)이나 지난 청구 요금(요금안내서: 월별 합계·항목별)을 T world에서 읽는다. 로그인해야 한다. '이번 달 요금 얼마 나왔어?', '지난달 왜 더 나왔어?'에 쓴다.
 * @draft converted from v1 skills/skt/tools.json "bill" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.month] 청구 월 YYYY-MM (예: 2026-10). 없으면 이번 달 실시간 요금
 */
async function bill(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tworld.co.kr/web/myt-fare/bill/hotbill", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "T ID|로그인해 보세요|잔여|요금|가입")
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "T ID로 T world에|로그인해 보세요|비밀번호 마스킹|아이디 찾기|비밀번호 찾기")) return kit.stop("SK텔레콤 요금을 보려면 먼저 T world를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("T world '실시간 이용요금' 화면이에요. month({{month}})가 비었으면 이번 달 지금까지 요금 합계와 큰 항목(기본료·할인·부가서비스·소액결제)을 읽어요. month가 있으면 https://www.tworld.co.kr/web/myt-fare/billguide/paid-amt-month (요금안내서)를 열어 그 달 청구 금액·납부 상태·항목별 금액을 읽고, 왜 더 나왔냐고 물으면 전달과 견줘 늘어난 항목을 짚어요. 납부 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('skt')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

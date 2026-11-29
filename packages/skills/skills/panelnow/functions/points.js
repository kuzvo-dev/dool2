/**
 * 포인트 내역: 패널나우 내 포인트(지금 잔액·이번 달 적립·최근 적립/사용 내역)를 읽는다. 로그인해야 한다. '이번 달에 포인트 얼마나 모았어?'에 쓴다. 바꾸려면 panelnow_exchange.
 * @draft converted from v1 skills/panelnow/tools.json "points" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.month] 월 YYYY-MM (없으면 이번 달)
 */
async function points(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.panelnow.co.kr/", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인\\s+회원가입")) return kit.stop("패널나우 포인트를 보려면 먼저 패널나우를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("패널나우 첫 화면이에요. 오른쪽 위 내 계정 메뉴에서 포인트 내역(마이페이지)으로 가요. 지금 포인트 잔액, month({{month}}, 없으면 이번 달) 적립 합계, 최근 적립·사용 내역(날짜·설문 번호·포인트)을 정리해요. 적립 예정(대기) 포인트가 따로 보이면 함께 알려요. 교환 버튼은 누르지 않아요. 로그인 화면이 나오면 connect_ask('panelnow')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

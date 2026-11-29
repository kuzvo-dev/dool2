/**
 * 데이터 사용량: 이번 달 남은 데이터·음성·문자(기본 제공량·쓴 양)를 LG U+ MY의 사용량 조회 화면에서 읽는다. 로그인해야 한다. '데이터 얼마나 남았어?'에 쓴다. 요금은 lguplus_bill.
 * @draft converted from v1 skills/lguplus/tools.json "usage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function usage(args = {}) {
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
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|비밀번호 재설정|다른 방법으로 로그인|간편 로그인|U\\+ID로 로그인|로그인 상태 유지")) return kit.stop("LG U+ 사용량을 보려면 먼저 LG U+를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("LG U+ MY 화면이에요. 첫 화면에 남은 데이터가 보이면 그대로 읽고, 아니면 MY 메뉴의 '사용내역 조회'(실시간 이용량)로 가요. 회선이 여럿이면 사용자가 말한 번호(모르면 대표 회선)를 골라 데이터·음성·문자마다 기본 제공량·쓴 양·남은 양을 '데이터 ○GB 남음 / 기본 ○GB'처럼 정리하고, 쉐어링·테더링 남은 양이 보이면 함께 적어요. 충전·선물은 누르지 않아요. 로그인 화면이 나오면 connect_ask('lguplus')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

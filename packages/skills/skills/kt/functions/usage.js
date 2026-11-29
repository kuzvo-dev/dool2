/**
 * 데이터 이용량: 이번 달 남은 데이터·음성·문자(기본 제공량과 쓴 양)를 KT 마이의 이용량 조회 화면에서 읽는다. 로그인해야 한다. '데이터 얼마나 남았어?'에 쓴다. 요금이 궁금하면 kt_bill.
 * @draft converted from v1 skills/kt/tools.json "usage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function usage(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://my.kt.com/usage/MoUsageList.do", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "reCAPTCHA|아이디 저장|비밀번호 찾기|간편 로그인")) return kit.stop("KT 데이터 이용량을 보려면 먼저 KT를 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("KT 마이 '이용량 조회' 화면이에요. 회선이 여럿이면 사용자가 말한 번호(모르면 첫 회선)를 골라요. 데이터·음성·문자마다 기본 제공량·쓴 양·남은 양을 읽고, 이월·쉐어링·충전 데이터가 따로 있으면 함께 적어요. '남은 데이터 ○GB / 기본 ○GB, 음성 ○분 남음'처럼 짧게 정리해요. 기준 날짜가 보이면 같이 알려요. '충전'·'선물' 버튼은 돈이 드니 누르지 않아요. 로그인 화면이 나오면 connect_ask('kt')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

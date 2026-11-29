/**
 * 데이터 이용량: 이번 달 남은 데이터·음성·문자(기본 제공량·쓴 양)를 kt M모바일 마이페이지 '이용량 조회'에서 읽는다. 로그인해야 한다. '데이터 얼마나 남았어?'에 쓴다. 요금은 kt_mmobile_bill.
 * @draft converted from v1 skills/kt-mmobile/tools.json "usage" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function usage(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ktmmobile.com/mypage/callView01.do", s))
  screen = undefined
  try {
    screen = await kit.waitFor(page, "아이디|이용량")
  } catch (err) {
    // optional step in v1
  }
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "아이디 찾기|비밀번호 찾기|아이디 저장|간편 로그인|로그인 상태 유지")) return kit.stop("kt M모바일 이용량을 보려면 먼저 kt M모바일을 연결(로그인)해야 해요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("kt M모바일 마이페이지 '이용량 조회' 화면이에요. 회선이 여럿이면 사용자가 말한 번호(모르면 첫 회선)를 골라요. 데이터·음성·문자마다 기본 제공량·쓴 양·남은 양을 읽고 '데이터 ○GB 남음 / 기본 ○GB'처럼 짧게 정리해요. 소진 뒤 속도(예: 1Mbps)와 당겨쓰기 가능 여부가 보이면 함께 알려요. '당겨쓰기 신청'·'충전'은 누르지 않아요. 로그인 화면이 나오면 connect_ask('kt-mmobile')(연결한 적이 있으면 두리가 그때 쓴 방법으로 알아서 다시 로그인해요).", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

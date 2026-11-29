/**
 * 선정 결과·리뷰 마감: 로그인한 사용자의 레뷰 신청·선정 내역을 본다. '지난주에 신청한 거 선정됐어?', '리뷰 마감 언제야?'에 쓴다. 캠페인마다 상태(신청·선정·미선정·리뷰 작성 중)·발표일·리뷰 등록 마감일을 정리한다. 마감을 챙겨 달라면 goal_create로 알림을 만든다.
 * @draft converted from v1 skills/revu/tools.json "my_campaigns" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function my_campaigns(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.revu.net/mypage/campaigns", s))
  screen = undefined
  // v1 slept 2000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인 / 회원가입 후 이용해주세요|SNS 계정으로 시작하기")) return kit.stop("레뷰 로그인이 필요해요. 연결하면 선정 결과와 리뷰 마감을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("레뷰 마이페이지 캠페인 화면이에요. 신청·선정·리뷰 작성 탭을 차례로 보며 캠페인마다 이름·상태·발표일·방문/체험 기간·리뷰 등록 마감일을 읽어 마감 가까운 순으로 정리해요. 리뷰 등록·취소 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

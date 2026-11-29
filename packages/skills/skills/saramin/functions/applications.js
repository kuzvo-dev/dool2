/**
 * 지원 현황: 로그인해야 된다. 사람인 지원 현황을 열어 지원한 공고마다 회사·공고·지원일·열람 여부(이력서 열람/미열람)·진행 상태를 정리한다. '이력서 열람한 회사 있어?'에 쓴다. 지원 취소는 하지 않는다.
 * @draft converted from v1 skills/saramin/tools.json "applications" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function applications(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.saramin.co.kr/zf_user/persons/apply-status-list", s))
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "소셜 계정으로 간편 로그인|아이디 찾기|아이디 저장")) return kit.stop("사람인 로그인이 필요해요. 연결하면 지원 현황을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("사람인 지원 현황 화면이에요(주소가 바뀌었으면 상단 '마이페이지 > 지원 현황'). 지원한 공고마다 회사·공고 제목·지원일·이력서 열람 여부·진행 상태를 최근 순으로 정리하고, 열람한 회사는 따로 짚어요. 지원 취소 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

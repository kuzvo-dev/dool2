/**
 * 감상 내역: 로그인해야 된다. 왓챠에서 보고 있는(이어 보기) 작품과 어디까지 봤는지를 읽는다. '그 드라마 몇 화까지 봤지?'에 쓴다. 프로필 고르기가 나오면 기억해 둔 내 프로필(없으면 사용자 이름과 같은 프로필)을 고르고, 그래도 모르면 빠른 답으로 묻는다.
 * @draft converted from v1 skills/watcha/tools.json "history" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.title] 찾는 작품 이름 (비우면 전체)
 */
async function history(args = {}) {
  const s = kit.scope(args, {"title":""})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://watcha.com/watching/video", s))
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "왓챠파티\\n로그인\\n|로그인/가입 방법을 선택해 주세요")) return kit.stop("왓챠 로그인이 필요해요. 연결하면 감상 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("왓챠 '보는 중' 화면이에요. 프로필 고르기가 나오면 기억해 둔 내 프로필(없으면 사용자 이름과 같은 프로필)을 고르고, 그래도 모르면 프로필 이름을 빠른 답으로 물어요. 작품 이름과 회차, 남은 시간(진행 막대)을 읽어요. 찾는 작품({{title}})이 있으면 그 작품만, 없으면 최근 5개를 정리해요. 지우기 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

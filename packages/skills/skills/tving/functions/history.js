/**
 * 시청 내역: 로그인해야 된다. 티빙 시청 내역(최근 3개월)을 열어 작품·회차·어디까지 봤는지를 읽는다. '어제 보던 거 어디까지 봤어?'에 쓴다. 프로필 고르기가 나오면 기억해 둔 내 프로필(없으면 사용자 이름과 같은 프로필)을 고르고, 그래도 모르면 빠른 답으로 묻는다.
 * @draft converted from v1 skills/tving/tools.json "history" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function history(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tving.com/my/watch", s))
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "\\n로그인\\n찾기|가입하고 시작하기")) return kit.stop("티빙 로그인이 필요해요. 연결하면 시청 내역을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("티빙 마이 > 시청내역 화면이에요. 프로필 고르기가 나오면 기억해 둔 내 프로필(없으면 사용자 이름과 같은 프로필)을 고르고, 그래도 모르면 프로필 이름을 빠른 답으로 물어요. 최근 본 순서로 작품 이름·회차·본 정도(진행 막대나 남은 시간)를 5개 안팎 읽어 정리해요. 삭제 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

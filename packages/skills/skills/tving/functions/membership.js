/**
 * 이용권 확인: 로그인해야 된다. 티빙 마이 화면에서 지금 이용권 이름·다음 결제일·결제 금액·결제 수단(끝자리만)을 확인한다. 해지·변경은 하지 않는다.
 * @draft converted from v1 skills/tving/tools.json "membership" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 */
async function membership(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.tving.com/my", s))
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인하기\\n|가입하고 시작하기")) return kit.stop("티빙 로그인이 필요해요. 연결하면 이용권과 다음 결제일을 바로 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("티빙 마이 화면이에요. 이용권 칸(또는 '이용권 관리'·'결제 내역')을 열어 지금 이용권 이름, 다음 결제일, 결제 금액, 결제 수단(카드 번호는 끝 4자리만)을 읽어 짧게 정리해요. 해지·변경 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

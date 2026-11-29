/**
 * 내 서재 보기: 리디 내 서재를 열어 최근 산·빌린 작품의 제목·산 날짜·읽은 정도와, 연재 작품에 새 화가 올라왔는지를 읽어 정리한다. 로그인(연결)해야 된다. '이번 달에 산 책 뭐 있어?', '보던 웹툰 새 화 나왔어?'에 쓴다.
 * @draft converted from v1 skills/ridi/tools.json "library" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} [args.title] 찾을 작품 이름 (새 화를 볼 작품 등). 비우면 최근 목록
 * @param {number} [args.count] 최근 몇 개까지 (기본 10)
 */
async function library(args = {}) {
  const s = kit.scope(args, {"count":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://ridibooks.com/library", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그아웃 상태입니다|로그인하여 내 서재")) return kit.stop("리디에 로그인해야 내 서재를 볼 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("리디 내 서재 화면이에요. '{{title}}'가 있으면 그 작품을 찾아(서재 검색을 써도 돼요) 마지막으로 읽은 화·지금까지 나온 화와 새 화(UP·NEW 표시)가 있는지 읽어요. 비어 있으면 최근 산·빌린 작품 {{count}}개의 제목·산 날짜(대여면 남은 기간)를 정리해요. 새 화를 보려면 작품 화면으로 들어가 목록만 읽고, 구매·대여·삭제 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

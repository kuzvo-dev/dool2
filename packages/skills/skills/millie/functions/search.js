/**
 * 책 검색: 밀리의서재에서 책·오디오북을 검색어로 찾아 제목·저자·종류(전자책·오디오북·챗북)를 읽어 정리한다. 밀리의서재 검색은 로그인해야 돼서 연결이 필요하다. 연결 전이면 millie_best로 인기 책을 먼저 보여 준다.
 * @draft converted from v1 skills/millie/tools.json "search" (v1 status: 초안); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 제목·저자·키워드 (예: 데미안, 오디오북 에세이)
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.millie.co.kr/v3/search/result/{{keyword|url}}?type=total&searchBack=y&category=total", s))
  screen = undefined
  // v1 slept 2500 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  if (kit.has(screen, "로그인 후 이용 가능한 서비스")) return kit.stop("밀리의서재 검색은 로그인해야 쓸 수 있어요.", s, { login: true })
  screen = screen || (await read())
  return { handoff: kit.fill("밀리의서재 '{{keyword}}' 검색 결과 화면이에요. 위에서부터 8권까지 제목·저자·종류(전자책·오디오북·챗북)를 읽고, 책 번호는 링크 주소(/v4/book/…)에서 읽어 함께 정리해요. 완독 예상 시간이 필요하면 millie_book에 책 번호를 넘겨요. 담기·바로 읽기 버튼은 누르지 않아요.", s), url: screen.snapshot.url, screen: screen.text.slice(0, 6000) }
  return {  }
}

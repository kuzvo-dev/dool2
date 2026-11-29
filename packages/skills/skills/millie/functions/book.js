/**
 * 책 자세히 보기: 밀리의서재 책 화면을 열어 별점·출판사·분야·출간일·서재에 담은 사람 수·리뷰 수·완독 예상 시간(분)·완독할 확률(%)을 돌려준다. 로그인 없이 된다. '2시간이면 다 읽는 소설'처럼 읽는 시간으로 고를 때 millie_best 결과의 책마다 쓴다.
 * @draft converted from v1 skills/millie/tools.json "book" (v1 status: 검증됨(2026-11-17, 책 화면 완독 지수)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.book_id millie_best가 준 책 번호 (예: 3c6a6202ffc142a6)
 * returns rating: number 별점 (5점 만점)
 * returns publisher: string
 * returns category: string 분야
 * returns published: string 출간일
 * returns shelved: string 이 책이 담긴 서재 수 (2.7만+ 등)
 * returns reviews: integer 리뷰 수
 * returns read_minutes: integer 완독 예상 시간 (분)
 * returns finish_rate: integer 완독할 확률 (%)
 * returns link: string
 */
async function book(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.millie.co.kr/v4/book/{{book_id}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "이 책이 담긴 서재|책 소개")
  if (!screen.found) return kit.stop("이 책 화면이 열리지 않았어요. 서비스가 끝났거나 번호가 바뀌었을 수 있어요.", s)
  // v1 slept 1000 ms here; the sandbox has no timers, the next read polls instead
  screen = screen || (await read())
  s["info"] = kit.find(screen, {"rating":"\\n(\\d\\.\\d)\\n+[^\\n]+\\n+[^\\n]+\\n+\\d{4}\\.\\d{2}\\.\\d{2}","publisher":"\\n\\d\\.\\d\\n+([^\\n]+)\\n+[^\\n]+\\n+\\d{4}\\.\\d{2}\\.\\d{2}","category":"\\n\\d\\.\\d\\n+[^\\n]+\\n+([^\\n]+)\\n+\\d{4}\\.\\d{2}\\.\\d{2}","published":"\\n(\\d{4}\\.\\d{2}\\.\\d{2})\\n+이 책이 담긴","shelved":"이 책이 담긴 서재 ([^\\n]+)","reviews":"리뷰 (\\d[\\d,]*)","read_minutes":"완독 예상 시간 (\\d+)분","finish_rate":"완독할 확률 (\\d+)%"})
  return { rating: kit.value("{{info.rating}}", s), publisher: kit.value("{{info.publisher}}", s), category: kit.value("{{info.category}}", s), published: kit.value("{{info.published}}", s), shelved: kit.value("{{info.shelved}}", s), reviews: kit.value("{{info.reviews}}", s), read_minutes: kit.value("{{info.read_minutes}}", s), finish_rate: kit.value("{{info.finish_rate}}", s), link: kit.value("https://www.millie.co.kr/v4/book/{{book_id}}", s), next: kit.fill("완독 예상 시간은 분 단위예요. 사용자에게는 '3시간 반쯤'처럼 시간으로 바꿔 말해요.", s) }
}

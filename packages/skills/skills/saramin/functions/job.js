/**
 * 공고 자세히: 로그인 없이 된다. 사람인 공고 번호로 공고 화면을 열어 제목·회사·경력·학력·근무 형태·급여·근무지역·마감일 같은 요약 칸을 돌려준다. 상세 요강(그림인 경우가 많음)은 열린 탭에서 브라우저로 읽는다. 번호는 saramin_search에서.
 * @draft converted from v1 skills/saramin/tools.json "job" (v1 status: 검증됨(2026-11-18, 공고 요약, 화면 읽기)); not yet run in v2.
 * Partial: waits for a CSS list; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.job_id 공고 번호 (예: 52912345)
 * returns title: string 공고 제목
 * returns company: string 회사
 * returns summary: list 요약 (경력·학력·근무형태·급여·근무지역 등)
 * returns deadline: string 마감일
 * returns url: string 공고 주소
 */
async function job(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx={{job_id}}", s))
  screen = undefined
  screen = await read()
  // v1 also waited for the list ".jv_cont .cont dl, .jv_summary dl"; read the screen instead
  screen = screen || (await read())
  // v1 extracted ".jv_header" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["head"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  // v1 extracted "dl" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["summary"] = []
  s.__screen = screen.text.slice(0, 6000)
  screen = screen || (await read())
  s["d"] = kit.find(screen, {"deadline":"마감일\\s*\\n?\\s*([0-9.]+\\s*[0-9:]*)"})
  return { title: kit.value("{{head.0.title}}", s), company: kit.value("{{head.0.company}}", s), summary: kit.value("{{summary}}", s), deadline: kit.value("{{d.deadline}}", s), url: kit.value("https://www.saramin.co.kr/zf_user/jobs/relay/view?rec_idx={{job_id}}", s), next: kit.fill("경력·급여·근무지·마감을 짧게 말해요. 상세 요강이 필요하면 열린 탭을 브라우저로 읽어요. 지원하려면 saramin_prepare_apply.", s), screen: s.__screen }
}

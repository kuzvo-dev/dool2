/**
 * 공고 찾기: 로그인 없이 된다. 사람인에서 직무·기술·회사 이름으로 채용 공고를 찾아(지역·신입/경력, 정확도순 또는 최신순) 공고 제목·회사·마감·지역·경력·학력·고용 형태·직무 분야·공고 번호·주소를 돌려준다. 재택·연봉 같은 조건은 keyword에 넣거나(예: '디자이너 재택') 결과를 보고 고른다. 자세한 내용은 saramin_job, 지원은 saramin_prepare_apply.
 * @draft converted from v1 skills/saramin/tools.json "search" (v1 status: 검증됨(2026-11-18, 공고 검색, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 직무·기술·회사 이름 (예: 프론트엔드, 디자이너 재택, 백엔드 Java)
 * @param {string} [args.region] 지역 코드: 101000 서울, 102000 경기, 108000 인천, 106000 부산, 103000 광주, 104000 대전, 105000 대구. 비우면 전국 (101000 | 102000 | 108000 | 106000 | 103000 | 104000 | 105000)
 * @param {string} [args.career] 1 신입, 2 경력. 비우면 전체 (1 | 2)
 * @param {boolean} [args.latest] true면 최신 등록순
 * returns jobs: list 공고
 */
async function search(args = {}) {
  const s = kit.scope(args, {"latest":false})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.saramin.co.kr/zf_user/search/recruit?searchType=search&searchword={{keyword|url}}{{#region}}&loc_mcd={{region}}{{/region}}{{#career}}&exp_cd={{career}}{{/career}}{{#latest}}&recruitSort=reg_dt{{/latest}}&recruitPageCount=40", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색결과가 없습니다|검색 결과가 없습니다|입사지원")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색결과가 없습니다|검색 결과가 없습니다|입사지원", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("사람인에서 '{{keyword}}' 공고를 못 찾았어요. 다른 직무 이름으로 찾아볼까요?", s, {})
  screen = screen || (await read())
  // v1 extracted "div.item_recruit" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["jobs"] = []
  s.__screen = screen.text.slice(0, 6000)
  return { jobs: kit.value("{{jobs}}", s), next: kit.fill("조건에 맞는 5개 안팎을 제목·회사·마감·경력으로 보여 줘요. 연봉·자격 요건은 saramin_job으로 봐요.", s), screen: s.__screen }
}

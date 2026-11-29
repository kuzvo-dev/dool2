/**
 * 습득물 찾기: 로그인 없이 된다. 경찰청 유실물 통합 조회(옛 LOST112 — 2026년 1월부터 경찰민원24로 옮겨 옛 주소는 열리지 않는다)에서 경찰서·지하철·버스·공항 등에 들어온 습득물을 찾아 물건 이름·분류·습득일·습득 장소·보관 장소·관리번호·링크를 돌려준다. 서울교통공사 등 지하철 유실물도 여기 함께 올라온다. '지하철에 두고 내린 우산 찾아 줘'에 쓴다: 사용자에게 사이트·전화로 알아보라고 하지 말고 이걸로 먼저 찾는다. 고른 물건의 보관 상태·연락처는 lost112_detail로.
 * @draft converted from v1 skills/lost112/tools.json "search" (v1 status: 검증됨(2026-11-21, 우산 지하철 7일 758건·2호선 20건, 결과 없음 안내)); not yet run in v2.
 * Partial: waits for a CSS list; chooses from a dropdown; extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 물건 이름 한 낱말 (예: 우산, 지갑, 에어팟, 카드지갑). 사이트가 첫 낱말로만 찾으니 색·브랜드는 빼고 넣는다
 * @param {string} [args.from] 습득일 시작 YYYY-MM-DD (예: 2026-11-20). 비우면 최근 7일
 * @param {string} [args.to] 습득일 끝 YYYY-MM-DD. 비우면 오늘
 * @param {string} [args.place_type] 잃어버린 곳 종류. 비우면 전부 (지하철 | 버스 | 택시 | 기차 | 공항 | 노상 | 백화점/매장 | 음식점(업소포함) | 상점 | 공공기관 | 영화관 | 학교 | 회사 | 주택 | 놀이공원 | 유원지 | 우체국(통) | 기타)
 * @param {string} [args.storage] 보관 장소 이름 낱말 (예: 2호선, 을지로입구역, 서초경찰서). 지하철은 '역 이름(호선)'으로 보관된다. 낱말 단위로 찾으니 '역' 한 글자는 안 된다. 비우면 전부
 * @param {string} [args.area] 주운 곳의 시·군·구 (예: 강남구, 성남시). 비우면 전부
 * returns total: string 조건에 맞는 습득물 수
 * returns items: list 습득물 (최근 습득 순, 50개까지)
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://minwon24.police.go.kr/cvlcpt/cvlcptAply.do?cvlcptId=MW-201", s))
  screen = undefined
  screen = await kit.waitFor(page, "습득물명")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "습득물명", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = await read()
  // v1 also waited for the list ".krds-structured-list li.structured-item"; read the screen instead
  // v1 chose "50개" in the dropdown "목록 표시 개수"; do it from the snapshot if needed
  // v1 slept 1500 ms here; the sandbox has no timers, the next read polls instead
  await kit.typeInto(page, "^습득물명$", kit.fill("{{keyword}}", s))
  screen = undefined
  if (kit.fill("{{from}}", s).trim() !== '') {
    await kit.typeInto(page, "^습득일자$", kit.fill("{{from}}", s))
    screen = undefined
  }
  if (kit.fill("{{to}}", s).trim() !== '') {
    await kit.typeInto(page, "^YYYY-MM-DD$", kit.fill("{{to}}", s))
    screen = undefined
  }
  if (kit.fill("{{place_type}}", s).trim() !== '') {
    // v1 chose "{{place_type}}" in the dropdown "^습득장소$"; do it from the snapshot if needed
  }
  if (kit.fill("{{storage}}", s).trim() !== '') {
    await kit.typeInto(page, "^보관장소$", kit.fill("{{storage}}", s))
    screen = undefined
  }
  if (kit.fill("{{area}}", s).trim() !== '') {
    await kit.typeInto(page, "^지역상세$", kit.fill("{{area}}", s))
    screen = undefined
  }
  await page.press("Escape")
  screen = undefined
  if (!(await kit.clickText(page, kit.fill("검색하기", s)))) return kit.stop("Could not find 검색하기 on the page", s)
  screen = undefined
  // v1 slept 3000 ms here; the sandbox has no timers, the next read polls instead
  screen = await kit.waitFor(page, "검색 결과가 없습니다|자세히 보기")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색 결과가 없습니다|자세히 보기", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  s["count"] = kit.find(screen, {"total":"총 ([0-9,]+)개의 항목"})
  screen = screen || (await read())
  if (kit.has(screen, "검색 결과가 없습니다")) return kit.stop("경찰민원24에 그 기간 '{{keyword}}' 습득물이 아직 없어요. 지하철 유실물은 하루 이틀 뒤에 올라오기도 해요. 기간을 넓히거나 다른 낱말(예: 장우산→우산)로 다시 찾아볼게요.", s, {})
  screen = screen || (await read())
  // v1 extracted ".krds-structured-list li.structured-item:has(h4)" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["rows"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["items"] = kit.mapRows(kit.pick(s, "rows"), {"name":"name","category":"category","found_date":"found_date","found_place":"found_place","storage":"storage","id":"id","sn":"sn","link":"https://minwon24.police.go.kr/cvlcpt/selectFindListDetail.do?cvlcptId=MW-201&pkupCmdtyMngId={{id}}&sortSn={{sn}}"}, 50)
  return { total: kit.value("{{count.total}}", s), items: kit.value("{{items}}", s), next: kit.fill("사용자가 말한 물건(색·모양·브랜드)과 잃어버린 곳·날짜에 맞는 것 2~5개를 습득일·보관 장소와 함께 보여 줘요. 맞아 보이는 게 있으면 그 id·sn으로 lost112_detail을 불러 보관 상태·연락처·찾는 방법까지 알려 줘요. 없으면 기간을 넓혀 한 번 더 찾고, 그래도 없으면 분실물 신고 초안을 만들어 두자고 해요.", s), screen: s.__screen }
}

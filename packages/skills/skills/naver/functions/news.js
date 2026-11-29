/**
 * 뉴스 찾기: 로그인 없이 된다. 네이버 뉴스에서 검색어로 기사를 찾아 제목·언론사·올린 때·요약 문구·원문 주소·네이버뉴스 주소를 돌려준다. '○○ 뉴스', '요즘 ○○ 소식', '○○ 났대?', 아침 브리핑, 공고·리콜·정책 소식 지켜보기처럼 기사로 확인할 일에 브라우저로 검색 화면을 여는 대신 먼저 쓴다. 주가는 naver_stock, 코인은 naver_crypto, 상품 가격은 naver_shopping으로 읽는다. 답에서 기사 내용을 쓸 때는 줄마다 끝에 출처를 ([언론사](link)) 마크다운 링크로 붙인다. 요약에서는 줄마다 다른 기사를 쓴다. 기관이 하는 사업·지원금·행사는 기사보다 그 기관 누리집·보도자료·신청 페이지를 열어 그 주소를 붙인다. 동네 소식은 개발·교통·공사·구청 공지에 더해 새 가게·팝업·축제·행사·맛집도 챙기고 홍보성 할인 글만 뺀다. 혜택·이벤트·지원 사업은 기사만 보고 '없다'고 하지 말고 korea_kr_events·기관 누리집·공식 SNS 이벤트 게시판을 본다. 분야가 여럿이면 분야마다 따로 부른다(예: '반도체', '부동산'). 기본은 관련도순(주요 언론사·많이 다룬 기사 먼저), 지켜보기·속보는 sort=dd(최신순).
 * @draft converted from v1 skills/naver/tools.json "news" (v1 status: 검증됨(2026-11-19, 반도체·자동차 리콜 무상수리, 기간 1일·1주·전체, 관련도·최신순, 화면 읽기)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.query 찾을 말 1~4낱말 (예: "반도체", "서울 아파트값", "K-패스 환급"). 띄어 쓴 낱말이 모두 들어간 기사를 찾는다
 * @param {string} [args.period] 기간: 1d 하루 · 1w 일주일(기본) · 1m 한 달 · all 전체. 아침 브리핑은 1d (1d | 1w | 1m | all)
 * @param {string} [args.sort] r 관련도순(기본, 주요 기사 먼저) · dd 최신순(지켜보기·속보) (r | dd)
 * @param {number} [args.limit] 몇 개까지 (기본 6)
 * returns articles: list 찾은 기사 (위에서부터)
 */
async function news(args = {}) {
  const s = kit.scope(args, {"period":"1w","sort":"r","limit":6})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://search.naver.com/search.naver?where=news&query={{query|url}}&nso=so:{{sort}},p:{{period}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "기사|검색결과가 없습니다|검색 결과가 없습니다")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "기사|검색결과가 없습니다|검색 결과가 없습니다", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("그 기간에는 이 말로 나온 기사가 없어요. 기간을 넓히거나(period 1m·all) 낱말을 줄여 다시 찾아요.", s, {})
  screen = screen || (await read())
  // v1 extracted ".fds-news-item-list-tab > div:has(a[data-heatmap-target=\".tit\"])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["all"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["found"] = kit.filterRows(kit.pick(s, "all"), "title", "has", kit.fill("", s))
  s["articles"] = kit.mapRows(kit.pick(s, "found"), {"title":"title","press":"press","when":"when","summary":"summary","link":"link","naver_link":"naver_link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { articles: kit.value("{{articles}}", s), next: kit.fill("기사 내용을 쓴 줄마다 끝에 ([언론사](link))를 붙여요. 요약 문구는 본문 앞부분일 뿐이라, 수치·결론을 확인해야 하면 naver_link(없으면 link)를 browser_open으로 열어 본문을 읽어요. 같은 일을 다룬 기사는 하나로 묶어요.", s), screen: s.__screen }
}

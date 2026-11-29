/**
 * 공연 찾기: 로그인 없이 된다. 검색어(공연 이름·장르·배우·공연장)로 티켓링크 공연·전시를 찾아 제목·공연장·기간·좌석 등급별 가격·상품 번호를 돌려준다. 스포츠 경기는 여기서 안 나온다. 날짜별 회차와 남은 좌석은 ticketlink_details에 product_id를 넘겨 본다.
 * @draft converted from v1 skills/ticketlink/tools.json "search" (v1 status: 검증됨(2026-11-17, 뮤지컬·콘서트 검색)); not yet run in v2.
 * Partial: extracts a list with CSS selectors. Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 검색어 (예: 뮤지컬, 시카고, 조승우, 블루스퀘어)
 * @param {number} [args.limit] 몇 개까지 (기본 10)
 * returns shows: list 공연
 */
async function search(args = {}) {
  const s = kit.scope(args, {"limit":10})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.ticketlink.co.kr/search?query={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색결과")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색결과", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  // v1 extracted "ul.result_lst li:has(a.result_info[href*='/product/'])" with CSS selectors; the page bridge reads the accessibility tree,
  // so the rows are left to the reader: the screen text is returned with the result
  s["found"] = []
  s.__screen = screen.text.slice(0, 6000)
  s["shows"] = kit.mapRows(kit.pick(s, "found"), {"title":"title","image":"image","place":"place","period":"period","price":"price","product_id":"product_id","link":"link"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { shows: kit.value("{{shows}}", s), next: kit.fill("기간이 사용자가 말한 날짜에 걸치는 것 2~4개를 제목·공연장·기간·가격대로 보여 줘요. 회차·남은 좌석은 ticketlink_details. 목록이 비면 다른 검색어를 써 봐요.", s), screen: s.__screen }
}

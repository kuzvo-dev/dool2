/**
 * 볼 만한 전시: 로그인 없이 된다. 국립현대미술관(서울·과천·덕수궁·청주)의 현재·예정 전시를 돌려준다: 전시명·관·전시실·기간(시작·끝)·관람료·작가·한 줄 소개·예약 주소(booking_url). 한 쪽에 8개씩이라 더 보려면 page를 늘린다. '이번 달에 끝나는 전시'는 end로 고른다. 관람 예약은 mmca_prepare_booking에 booking_url 끝 숫자(booking_id)를 넘긴다.
 * @draft converted from v1 skills/mmca/tools.json "exhibitions" (v1 status: 검증됨(2026-11-17, 전체·과천 현재 전시, 예정 전시, 화면이 받은 목록 읽기)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} [args.branch] 관: 비우면 전체, 130 서울, 110 과천, 120 덕수궁, 150 청주
 * @param {string} [args.when] progressList 현재 전시, futureProgressList 예정 전시 (progressList | futureProgressList)
 * @param {number} [args.page] 쪽 (8개씩)
 * returns total: integer 조건에 맞는 전시 수
 * returns exhibitions: list 전시
 */
async function exhibitions(args = {}) {
  const s = kit.scope(args, {"branch":"","when":"progressList","page":1})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.mmca.go.kr/exhibitions/{{when|url}}.do?searchExhPlaCd={{branch|url}}&pageIndex={{page}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //exhibitions/AjaxExhibitionList\.do/; see data.json
  s["found"] = s["found"] || undefined
  s["exhibitions"] = kit.mapRows(kit.pick(s, "found.exhibitionsList"), {"title":"exhTitle","branch":"exhPlaNm","room":"exhPlaDtl","start":"exhStDt","end":"exhEdDt","fee":"exhAdm","kind":"exhTpCd","artists":"exhArtist","about":"exhContentsSumm","booking_url":"bookingUrl","link":"https://www.mmca.go.kr/exhibitions/exhibitionsDetail.do?exhFlag=1&exhId={{exhId}}","image":"{{#exhThumbImg}}https://www.mmca.go.kr{{exhThumbImg}}{{/exhThumbImg}}"}, 20)
  return { total: kit.value("{{found.paginationInfo.totalRecordCount}}", s), exhibitions: kit.value("{{exhibitions}}", s), next: kit.fill("사용자 조건(관·끝나는 날)에 맞는 2~4개를 전시명·관·기간·관람료로 보여 줘요. total이 8보다 많으면 page를 늘려 더 볼 수 있어요. 예약하려면 mmca_prepare_booking에 booking_url 끝 숫자를 booking_id로 넘겨요.", s) }
}

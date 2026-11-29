/**
 * 상품 찾기: 다이소몰에서 상품을 찾아 비교에 쓸 칸을 돌려준다(이름·상품 번호·가격·평점·리뷰 수·누적 주문 수·분류·품절 여부·매장 픽업 가능 여부·링크). 로그인 없이 된다. 가격 거르기는 없어서 '5천 원 이하'면 결과의 price로 골라 준다. 대량(묶음) 상품은 이름과 가격을 보고 구분한다. 사려면 daiso_mall_prepare_order에 product_id를 넘긴다.
 * @draft converted from v1 skills/daiso-mall/tools.json "search" (v1 status: 검증됨(2026-11-17, 검색·정렬)); not yet run in v2.
 * Partial: reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 찾을 상품 (예: 서랍 정리함, AA 건전지)
 * returns products: list 상품
 * returns total: integer 전체 검색 결과 수
 */
async function search(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.daisomall.co.kr/ds/dst/SCR_DST_0015?searchTerm={{keyword|url}}", s))
  screen = undefined
  // v1 read the response the page itself loads from //ssn/search/SearchGoods\?/ (pick resultSet.result.-1); see data.json
  s["res"] = s["res"] || undefined
  s["products"] = kit.mapRows(kit.pick(s, "res.resultDocuments"), {"name":"pdNm","product_id":"pdNo","price":"pdPrc","rating":"avgStscVal","reviews":"revwCnt","ordered":"totOrQy","category":"exhSmallCtgrNm","sold_out":"soldOutYn","pickup":"pkupOrPsblYn","link":"https://www.daisomall.co.kr/pd/pdr/SCR_PDR_0001?pdNo={{pdNo}}","image":"{{#pdImgUrl}}https://cdn.daisomall.co.kr{{pdImgUrl}}{{/pdImgUrl}}"}, 20)
  return { products: kit.value("{{products}}", s), total: kit.value("{{res.totalSize}}", s), next: kit.fill("가격·평점·리뷰 수를 견줘 2~3개를 짧게 보여 주고 고르게 해요. 가격 조건이 있으면 price로 걸러요. 사려면 daiso_mall_prepare_order에 product_id를 넘겨요.", s) }
}

/**
 * 국내 숙소 찾기: 로그인 없이 된다. 지역·숙소 이름·역 이름(예: 서면, 강릉, 강남역)으로 여기어때 국내 숙소를 체크인·체크아웃·인원에 맞춰 찾아 숙소마다 이름·숙소 id·등급·위치·평점(10점 만점)·평가 수·1박 가격(회원가)·정가·남은 객실 안내·판매 상태·링크를 돌려준다. 첫 화면 20곳 중 그 날짜에 팔고 있는(매진 아닌) 곳만 남긴다. max_price를 주면 그 값 이하만 남긴다. 객실별 가격·무료 취소·남은 방은 yeogi_rooms, 예약은 yeogi_prepare_booking.
 * @draft converted from v1 skills/yeogi/tools.json "search" (v1 status: 검증됨(2026-11-17, 강릉·서면 날짜·인원별 숙소, 1박 가격 거르기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.keyword 지역·숙소 이름·역 이름 (예: 서면, 강릉, 강남역 호텔)
 * @param {string} args.checkin 체크인 날짜 YYYY-MM-DD (예: 2026-11-28)
 * @param {string} args.checkout 체크아웃 날짜 YYYY-MM-DD (예: 2026-11-29)
 * @param {number} [args.people] 인원 (기본 2)
 * @param {number} [args.max_price] 1박 최대 가격(원). 10만 원 이하면 100000. 없으면 비워 둔다
 * returns stays: list 숙소
 */
async function search(args = {}) {
  const s = kit.scope(args, {"people":2})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.yeogi.com/domestic-accommodations?keyword={{keyword|url}}&checkIn={{checkin}}&checkOut={{checkout}}&personal={{people}}", s))
  screen = undefined
  s["found"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.domesticList.body.items"})
  s["rows"] = kit.mapRows(kit.pick(s, "found"), {"name":"meta.name","stay_id":"meta.id","grade":"meta.grade","area":"{{meta.address.address}} {{meta.address.traffic}}","rating":"meta.review.rate","reviews":"meta.review.count","price":"room.stay.price.discountPrice","original_price":"room.stay.price.strikePrice","rooms_left":"room.stay.label.remain","sale_status":"room.stay.status","link":"https://www.yeogi.com/domestic-accommodations/{{meta.id}}","image":"meta.newImages.0"}, 30)
  s["open_rows"] = kit.filterRows(kit.pick(s, "rows"), "price", "has", kit.fill("", s))
  s["stays"] = kit.filterRows(kit.pick(s, "open_rows"), "price", "lte", kit.fill("{{max_price}}", s))
  return { stays: kit.value("{{stays}}", s), next: kit.fill("예약 가능한 곳 중 평점·평가 수·가격을 견줘 2~3곳을 짧게 보여 주고 고르게 해요. 목록이 비면 다른 지역 이름이나 가격으로 다시 찾아요. 객실·무료 취소를 보려면 yeogi_rooms에 stay_id·날짜·인원을 넘겨요. 최저가나 비교를 물으면 같은 날짜·인원으로 다른 숙소 서비스 한두 곳(국내는 yeogi_search·yanolja_search, 해외는 agoda_search·booking_search 중 이것 말고)도 찾아 같은 조건으로 합쳐 견줘요.", s) }
}

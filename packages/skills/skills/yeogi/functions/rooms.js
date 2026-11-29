/**
 * 객실·취소 규정 보기: 로그인 없이 된다. yeogi_search로 고른 숙소의 객실을 그 날짜·인원으로 열어 객실마다 이름·객실 id·숙박 가격(회원가)·할인 전 가격·취소 규정(무료취소 기한)·남은 수량·입실/퇴실 시각·기준/최대 인원·패키지 안내를 돌려준다. 숙박이 없는(대실만) 객실은 뺀다. 예약하려면 yeogi_prepare_booking에 고른 객실 이름을 넘긴다.
 * @draft converted from v1 skills/yeogi/tools.json "rooms" (v1 status: 검증됨(2026-11-17, 강릉 호텔 객실별 가격·무료취소 기한·남은 수량)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.stay_id yeogi_search가 준 숙소 id (예: 48951)
 * @param {string} args.checkin 체크인 YYYY-MM-DD
 * @param {string} args.checkout 체크아웃 YYYY-MM-DD
 * @param {number} [args.people] 인원 (기본 2)
 * returns stay: string 숙소 이름
 * returns address: string
 * returns rooms: list 객실
 */
async function rooms(args = {}) {
  const s = kit.scope(args, {"people":2})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://www.yeogi.com/domestic-accommodations/{{stay_id|digits}}?checkIn={{checkin}}&checkOut={{checkout}}&personal={{people}}", s))
  screen = undefined
  s["info"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.accommodationInfo"})
  s["all"] = kit.mapRows(kit.pick(s, "info.rooms"), {"name":"name","room_id":"id","price":"stay.price.discountPrice","original_price":"stay.price.strikePrice","cancel":"stay.label.cancel","cancel_type":"stay.label.cancelType","stock":"stay.stockCount","rooms_left":"stay.label.remain","check_in_out":"stay.label.checkInOut","base_people":"additional.basePersonalCount","max_people":"additional.maxPersonalCount","package":"additional.packageText"}, 60)
  s["rooms"] = kit.filterRows(kit.pick(s, "all"), "price", "has", kit.fill("", s))
  return { stay: kit.value("{{info.meta.name}}", s), address: kit.value("{{info.meta.address}}", s), rooms: kit.value("{{rooms}}", s), next: kit.fill("인원(max_people)에 맞고 사용자가 바란 조건(무료 취소·조식·뷰)에 맞는 객실 2~3개를 가격·취소 규정과 함께 보여 줘요. 예약하려면 yeogi_prepare_booking에 stay_id·날짜·인원·객실 이름을 넘겨요.", s) }
}

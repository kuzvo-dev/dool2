/**
 * 충전소 자세히: 로그인 없이 된다. naver_map_chargers가 준 place_id로 충전소 하나를 자세히 본다: 지금 영업 상태와 운영 시간, 이용 제한(투숙객 전용·입주민 전용 등), 충전 요금(회원·비회원 kWh당), 주차 요금, 사업자와 연락처, 충전기마다 종류·출력·커넥터·지금 상태·마지막 충전 시작 시각. 갈 곳을 정하기 전에 1~3곳만 확인할 때 쓴다.
 * @draft converted from v1 skills/naver-map/tools.json "charger" (v1 status: 검증됨(2026-11-19, 휴게소·호텔 충전소의 운영 시간·이용 제한·요금·충전기별 상태, 화면에 박힌 데이터 읽기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.place_id naver_map_chargers가 준 장소 번호 (예: 1439847464)
 * returns name: string
 * returns open_now: string 지금 영업 상태 (예: 24시간 영업, 영업 중, 영업 종료)
 * returns hours_note: string 영업 상태 덧말 (예: 연중무휴, 22:00에 영업 종료)
 * returns hours: strings 요일별 운영 시간 (모두 같으면 매일 그 시간)
 * returns access_limit: string 이용 제한 (예: 투숙객 전용, 이용자 제한 없음)
 * returns notice: string 안내 사항
 * returns prices: list 충전 요금 (kWh당)
 * returns parking: string 주차 요금
 * returns free_parking: boolean
 * returns spot: string 충전소 위치 종류 (예: 주차장, 휴게소)
 * returns operator: string 운영 기관
 * returns phone: string 운영 기관 연락처
 * returns address: string
 * returns link: string
 * returns chargers: list 충전기
 */
async function charger(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://pcmap.place.naver.com/place/{{place_id}}/home", s))
  screen = undefined
  s["page"] = await kit.embedded(page, undefined, {"css":"script","after":"__APOLLO_STATE__"})
  s["d"] = kit.filterRows(kit.pick(s, "page.ROOT_QUERY.*"), "__typename", "eq", kit.fill("PlaceDetail", s))
  s["b"] = kit.filterRows(kit.pick(s, "page.*"), "__typename", "eq", kit.fill("PlaceDetailBase", s))
  s["live"] = kit.filterRows(kit.pick(s, "page.ROOT_QUERY.*"), "__typename", "eq", kit.fill("EvChargingStationResult", s))
  s["info"] = kit.mapRows(kit.pick(s, "d"), {"open_now":"newBusinessHours.0.businessStatusDescription.status","hours_note":"newBusinessHours.0.businessStatusDescription.description","hours":"evChargingStation.operationTime"}, 1)
  s["prices"] = kit.mapRows(kit.pick(s, "d.0.evChargingStation.chargingCost"), {"for":"power","member":"memberCost","nonmember":"nonMemberCost"}, 10)
  s["chargers"] = kit.mapRows(kit.pick(s, "live.0.chargers"), {"kind":"powerType","kw":"power","plug":"connectorType","status":"status","charge_start":"chargeStartAt"}, 40)
  return { name: kit.value("{{b.0.name}}", s), open_now: kit.value("{{info.0.open_now}}", s), hours_note: kit.value("{{info.0.hours_note}}", s), hours: kit.value("{{info.0.hours}}", s), access_limit: kit.value("{{d.0.evChargingStation.accessLimit}}", s), notice: kit.value("{{d.0.evChargingStation.notice}}", s), prices: kit.value("{{prices}}", s), parking: kit.value("{{d.0.evChargingStation.parkingCost}}", s), free_parking: kit.value("{{d.0.evChargingStation.freeParking}}", s), spot: kit.value("{{d.0.evChargingStation.locationDetail}}", s), operator: kit.value("{{d.0.evChargingStation.vendorName}}", s), phone: kit.value("{{d.0.evChargingStation.vendorCall}}", s), address: kit.value("{{b.0.address}}", s), link: kit.value("https://map.naver.com/p/entry/place/{{place_id}}", s), chargers: kit.value("{{chargers}}", s), next: kit.fill("답은 결론 한 줄: 지금 쓸 수 있는지(빈 충전기 수)·운영 시간·이용 제한이 있으면 그것부터. 투숙객·입주민 전용이면 다른 곳을 권해요. 요금은 회원·비회원을 구분해 짧게. 상태는 몇 분 늦을 수 있어요.", s) }
}

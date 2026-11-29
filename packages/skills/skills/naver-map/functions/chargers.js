/**
 * 전기차 충전소 찾기: 로그인 없이 된다. 지역(강릉, 강남구 역삼동)이나 장소(횡성휴게소 강릉방향, 강릉역) 근처 전기차 충전소를 네이버 지도에서 찾아, 충전소마다 급속(초급속 포함)·완속 대수와 지금 비어 있는(충전가능) 대수·쓰는 중 대수·최대 출력·급속 커넥터·사업자·개방 여부·무료 주차·주소·장소 번호를 돌려준다. "충전소 어디", "급속 비어 있어?", "가는 길에 충전" 물음에 쓴다. 가는 길이면 길목 휴게소마다 따로 불러요(방향까지). 운영 시간·요금·이용 제한(투숙객 전용 등)은 naver_map_charger(place_id)로 봐요. 기본은 50kW 이상 급속이 있고 누구나 쓰는(개방) 곳만이에요.
 * @draft converted from v1 skills/naver-map/tools.json "chargers" (v1 status: 검증됨(2026-11-19, 강릉 15곳·횡성휴게소 강릉방향 15곳·급속 빈 대수·사업자, 화면에 박힌 데이터 읽기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.where 찾을 곳: 시·군·구·동 이름(예: 강릉, 강남구 역삼동) 또는 장소 이름(예: 횡성휴게소 강릉방향, 강릉역, 이마트 강릉점). 휴게소는 가는 방향까지
 * @param {number} [args.min_kw] 이 출력(kW) 이상 충전기가 있는 곳만. 50 급속(기본), 100·200 더 빠른 곳, 0이면 완속만 있는 곳도
 * @param {boolean} [args.public_only] true면 누구나 쓰는(개방) 충전소만. false면 아파트·호텔 투숙객 전용 같은 비개방도
 * returns near: string 장소로 찾았으면 그 장소 이름(목록은 그 근처, distance가 거리). 비면 지역으로 찾은 것
 * returns total: integer 지역으로 찾았을 때 그 지역의 조건에 맞는 충전소 수 (목록은 앞 15곳)
 * returns stations: list 충전소 (네이버 지도 관련도 순)
 */
async function chargers(args = {}) {
  const s = kit.scope(args, {"min_kw":50,"public_only":true})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://pcmap.place.naver.com/place/list?query={{where|url}}", s))
  screen = undefined
  s["spot_page"] = await kit.embedded(page, undefined, {"css":"script","after":"__APOLLO_STATE__"})
  s["spots"] = kit.filterRows(kit.pick(s, "spot_page.*"), "__typename", "eq", kit.fill("PlaceListBusinessesItem", s))
  await page.goto(kit.fill("https://pcmap.place.naver.com/rest/evcs?query={{#spots.0.x}}%EC%A0%84%EA%B8%B0%EC%B0%A8%EC%B6%A9%EC%A0%84%EC%86%8C&x={{spots.0.x}}&y={{spots.0.y}}{{/spots.0.x}}{{^spots.0.x}}{{where|url}}%20%EC%A0%84%EA%B8%B0%EC%B0%A8%EC%B6%A9%EC%A0%84%EC%86%8C{{/spots.0.x}}&chargingspeed={{min_kw}}%3A999{{#public_only}}&evcsProperties=public{{/public_only}}", s))
  screen = undefined
  s["ev_page"] = await kit.embedded(page, undefined, {"css":"script","after":"__APOLLO_STATE__"})
  s["res"] = kit.filterRows(kit.pick(s, "ev_page.ROOT_QUERY.*"), "__typename", "eq", kit.fill("PlaceListResult", s))
  s["area_rows"] = kit.mapRows(kit.pick(s, "res"), {"rc":"{{^spots.0.x}}{{businesses.analyzedQuery.rcode}}{{/spots.0.x}}","n":"businesses.total"}, 1)
  s["area"] = kit.filterRows(kit.pick(s, "area_rows"), "rc", "has", kit.fill("", s))
  s["found"] = kit.filterRows(kit.pick(s, "ev_page.*"), "__typename", "eq", kit.fill("PlaceListBusinessesItem", s))
  s["rows"] = kit.mapRows(kit.pick(s, "found"), {"located":"{{spots.0.x}}{{res.0.businesses.analyzedQuery.rcode}}","name":"name","operator":"evChargingStationInfo.vendor","fast_free":"evChargingStationInfo.chargers[powerType=급속|초급속][status=충전가능].length","fast_busy":"evChargingStationInfo.chargers[powerType=급속|초급속][status=충전중|사용중].length","fast_total":"evChargingStationInfo.chargers[powerType=급속|초급속].length","fast_plug":"evChargingStationInfo.chargers[powerType=급속|초급속].0.connectorType","max_kw":"evChargingStationInfo.powers.-1","slow_free":"evChargingStationInfo.chargers[powerType=완속|중속][status=충전가능].length","slow_total":"evChargingStationInfo.chargers[powerType=완속|중속].length","summary":"markerLabel.text","is_public":"evChargingStationInfo.isPublic","free_parking":"evChargingStationInfo.isFreeParking","distance":"{{#spots.0.x}}{{distance}}{{/spots.0.x}}","address":"fullAddress","place_id":"id","link":"https://map.naver.com/p/entry/place/{{id}}"}, 15)
  s["stations"] = kit.filterRows(kit.pick(s, "rows"), "located", "has", kit.fill("", s))
  return { near: kit.value("{{spots.0.name}}", s), total: kit.value("{{area.0.n}}", s), stations: kit.value("{{stations}}", s), next: kit.fill("show_list(pick 없이)로 3~6곳: 빈 급속이 많은 곳부터, title=충전소 이름, sub=사업자 · 최대 kW · 짧은 주소, state=\"급속 <fast_free>/<fast_total> 비어 있음\", tone=빈 급속 있으면 done·다 충전 중이면 wait·상태 모르면 stop, url=link, from=\"네이버 지도\". 휴게소면 그 방향 이름만. 수퍼차저는 그 회사 차 전용. 상태는 몇 분 늦을 수 있어요. stations·near가 다 비면 위치를 못 찾은 것: 시·군 이름이나 근처 장소 이름으로 다시. near만 있으면 근처에 조건에 맞는 곳이 없는 것(min_kw를 낮추거나 public_only=false). 운영 시간·요금은 naver_map_charger.", s) }
}

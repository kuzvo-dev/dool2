/**
 * 가게 자세히: 로그인 없이 된다. naver_map_places가 준 place_id로 가게 하나를 자세히 본다: 지금 영업 상태, 요일별 영업시간·브레이크타임·라스트오더, 메뉴와 가격, 편의(주차·포장·예약 등), 소개, 전화, 주소, 홈페이지·네이버 예약 주소, 리뷰 수와 리뷰에서 많이 말한 점. '그 집 자세히', '메뉴 뭐 있어?', '몇 시까지 해?', '쉬는 날 있어?'에 브라우저로 지도 페이지를 열기 전에 먼저 쓴다.
 * @draft converted from v1 skills/naver-map/tools.json "place" (v1 status: 검증됨(2026-11-26, 성수 브런치집의 요일별 영업시간·라스트오더·메뉴 가격·편의, 화면에 박힌 데이터 읽기)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.place_id naver_map_places가 준 장소 번호 (예: 1943210266)
 * returns name: string
 * returns category: string
 * returns open_now: string 지금 영업 상태 (영업 중·영업 전·브레이크타임·휴무)
 * returns open_note: string 다음 변화 (예: 11:00에 영업 시작)
 * returns hours: list 요일별 영업시간
 * returns menus: list 메뉴 (가게가 올린 순서, 10개까지)
 * returns conveniences: strings 편의 (포장, 예약, 주차 등)
 * returns about: string 가게 소개
 * returns phone: string
 * returns address: string
 * returns homepage: string
 * returns booking: string 네이버 예약 주소 (있으면)
 * returns reviews: integer 방문자 리뷰 수
 * returns praised: list 리뷰에서 많이 말한 점
 * returns link: string
 */
async function place(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://pcmap.place.naver.com/place/{{place_id}}/home", s))
  screen = undefined
  s["page"] = await kit.embedded(page, undefined, {"css":"script","after":"__APOLLO_STATE__"})
  s["d"] = kit.filterRows(kit.pick(s, "page.ROOT_QUERY.*"), "__typename", "eq", kit.fill("PlaceDetail", s))
  s["b"] = kit.filterRows(kit.pick(s, "page.*"), "__typename", "eq", kit.fill("PlaceDetailBase", s))
  s["menu_all"] = kit.filterRows(kit.pick(s, "page.*"), "__typename", "eq", kit.fill("PlaceMenuItem", s))
  s["stats"] = kit.filterRows(kit.pick(s, "page.*"), "__typename", "eq", kit.fill("VisitorReviewStatsResult", s))
  s["hours"] = kit.mapRows(kit.pick(s, "d.0.newBusinessHours.0.businessHours"), {"day":"day","open":"businessHours.start","close":"businessHours.end","break_start":"breakHours.0.start","break_end":"breakHours.0.end","last_order":"lastOrderTimes.0.time","note":"description"}, 10)
  s["menus"] = kit.mapRows(kit.pick(s, "menu_all"), {"name":"name","price":"price.displayText"}, 10)
  s["praised"] = kit.mapRows(kit.pick(s, "stats.0.analysis.themes"), {"label":"label","count":"count"}, 5)
  return { name: kit.value("{{b.0.name}}", s), category: kit.value("{{b.0.category}}", s), open_now: kit.value("{{d.0.newBusinessHours.0.businessStatusDescription.status}}", s), open_note: kit.value("{{d.0.newBusinessHours.0.businessStatusDescription.description}}", s), hours: kit.value("{{hours}}", s), menus: kit.value("{{menus}}", s), conveniences: kit.value("{{b.0.conveniences}}", s), about: kit.value("{{d.0.description}}", s), phone: kit.value("{{b.0.phone}}", s), address: kit.value("{{b.0.roadAddress}}", s), homepage: kit.value("{{d.0.homepages.repr.url}}", s), booking: kit.value("{{d.0.naverBooking.naverBookingUrl}}", s), reviews: kit.value("{{b.0.visitorReviewsTotal}}", s), praised: kit.value("{{praised}}", s), link: kit.value("https://map.naver.com/p/entry/place/{{place_id}}", s), next: kit.fill("영업시간은 요일이 다 같으면 '매일 11:00~20:00(라스트오더 19:00)'처럼 한 줄로, 다르면 다른 요일만 짚어요. 메뉴는 대표 3~5개와 가격대만. 비어 있는 항목(휴무·브레이크타임)은 '지도에 안 나와 있어요'라고 하고 전화하라고 하지 않아요. 예약 주소가 있으면 예약 가능 시간을 찾아 줄 수 있다고 quick replies로 제안해요.", s) }
}

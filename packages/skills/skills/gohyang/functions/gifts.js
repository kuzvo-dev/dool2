/**
 * 답례품 찾기: 로그인 없이 된다. 고향사랑e음 답례품몰에서 지역(시·도·시·군·구 이름)이나 답례품 이름으로 찾아, 받을 포인트(max_points) 안의 답례품 이름·지역·포인트·품절·마을기업 여부·사진·링크를 돌려준다. 기부액의 30%가 포인트라 10만 원이면 max_points=30000. '답례품 골라 줘'에는 뉴스만 보지 말고 후보 지역마다 이걸로 실제 목록을 본 뒤 고른다. 사는 곳(내 정보의 주소)의 시·군·구에는 기부할 수 없으니 빼고 찾는다.
 * @draft converted from v1 skills/gohyang/tools.json "gifts" (v1 status: 검증됨(2026-11-24, 전북·감귤, 3만 P 거르기, 목록 48개 고르기, 화면이 받은 응답 읽기)); not yet run in v2.
 * Partial: chooses from a dropdown; reads a network response the page loads (capture). Those steps return the screen text instead.
 * @param {object} [args]
 * @param {string} args.keyword 지역이나 답례품 이름 한 낱말 (예: "전북", "보령", "감귤", "한우"). 띄어 쓴 여러 낱말은 그대로 붙은 이름만 나와 거의 안 걸리니 "제주 감귤"은 "감귤"로 찾고 지역(region)을 본다
 * @param {number} [args.max_points] 받을 포인트 (기부액의 30%: 10만 원 → 30000). 이보다 비싼 답례품은 뺀다
 * @param {number} [args.limit] 몇 개까지 (기본 12)
 * returns gifts: list 답례품 (지자체가 정한 대표 답례품이 위에, 나머지는 무작위)
 * returns total: integer 이 검색어로 나오는 답례품 전체 수 (포인트 거르기 전)
 */
async function gifts(args = {}) {
  const s = kit.scope(args, {"max_points":30000,"limit":12})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://ilovegohyang.go.kr/goods/index-main.html?keyword={{keyword|url}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색결과\\s*[1-9][\\d,]*\\s*건")
  if (!screen.found) return kit.stop("이 말로 나온 답례품이 없어요. 한 낱말로(예: 감귤, 한우), 또는 시·도 이름(예: 전북, 경북)으로 다시 찾아요.", s)
  // v1 chose "48개" in the dropdown "목록 표시"; do it from the snapshot if needed
  // v1 read the response the page itself loads from //api/item/list/list-new\?.*itemsPerPage=48/; see data.json
  s["data"] = s["data"] || undefined
  s["all"] = kit.mapRows(kit.pick(s, "data.content"), {"name":"itemName","region":"locgovNm","points":"salePrice","sold_out":"itemSoldOutFlag","village":"communityBusinessYn","link":"https://ilovegohyang.go.kr/items/details.html?code={{itemUserCode}}","image":"https://ilovegohyang.go.kr{{itemImage}}"}, 48)
  s["fit"] = kit.filterRows(kit.pick(s, "all"), "points", "lte", kit.fill("{{max_points}}", s))
  s["gifts"] = kit.mapRows(kit.pick(s, "fit"), {"name":"name","region":"region","points":"points","sold_out":"sold_out","village":"village","link":"link","image":"image"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { gifts: kit.value("{{gifts}}", s), total: kit.value("{{data.totalElements}}", s), next: kit.fill("후보 지역마다 2~3개씩 골라 이름·포인트를 표처럼 보여 주고 줄마다 ([답례품](link))를 붙여요. 품절(sold_out)은 빼요. 기부하려면 로그인한 고향사랑e음에서 그 지역 기부 → 답례품 신청이고, 결제라 승인을 받아요.", s) }
}

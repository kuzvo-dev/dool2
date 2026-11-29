/**
 * 가격비교: 로그인 없이 된다. 네이버 가격비교에서 상품을 찾아 여러 쇼핑몰(쿠팡·G마켓·11번가·옥션·스마트스토어 등)의 가격을 한 번에 돌려준다: 상품명·가격·배송비·판매처, 가격비교 상품이면 판매처 수와 최저가 판매처 5곳(이름·가격). '제일 싼 곳', '다른 데서 더 싸게 파는지', '최저가' 질문에 쇼핑몰을 하나씩 찾기 전에 먼저 쓴다. 모델명(예: SM-R540N)까지 넣으면 정확하다. 싼 순(price_asc)이면 한쪽 단품·부품·중고가 앞에 섞이니 제목을 보고 거른다. 광고(ad) 줄은 순위가 아니다.
 * @draft converted from v1 skills/naver/tools.json "shopping" (v1 status: 검증됨(2026-11-21, 갤럭시 버즈4 SM-R540N 가격비교·판매처별 최저가·배송비; 몇 분 안에 여러 번 부르면 네이버가 보안 확인을 띄움)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.query 찾을 상품 (예: "갤럭시 버즈4 SM-R540N", "에어팟 프로 3"). 모델명이 있으면 넣는다
 * @param {string} [args.sort] rel 네이버 랭킹순(기본) · price_asc 낮은 가격순 · price_dsc 높은 가격순 · review 리뷰 많은순 · date 등록일순 (rel | price_asc | price_dsc | review | date)
 * @param {number} [args.min_price] 최소 가격(원). 한쪽 단품·부품을 거르려면 정가의 절반쯤으로
 * @param {number} [args.max_price] 최대 가격(원) (예: 30만 원 안쪽이면 300000)
 * @param {number} [args.limit] 몇 개까지 (기본 15)
 * returns total: integer 검색된 상품 수
 * returns products: list 상품 (화면 순서대로)
 */
async function shopping(args = {}) {
  const s = kit.scope(args, {"sort":"rel","limit":15})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://search.shopping.naver.com/search/all?query={{query|url}}&sort={{sort}}{{#min_price}}&minPrice={{min_price}}{{/min_price}}{{#max_price}}&maxPrice={{max_price}}{{/max_price}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "검색 결과|검색결과가 없|보안 확인을 완료|접속이\\s*일시적으로\\s*제한|비정상적인\\s*접근|로그인 상태 유지")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "검색 결과|검색결과가 없|보안 확인을 완료|접속이\\s*일시적으로\\s*제한|비정상적인\\s*접근|로그인 상태 유지", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  screen = screen || (await read())
  if (kit.has(screen, "로그인 상태 유지")) return kit.stop("네이버 쇼핑이 로그인 화면으로 넘어갔어요(네이버가 연결되지 않은 PC). 다시 부르지 말고 쿠팡·11번가·G마켓 도구로 같은 상품을 찾아 답하고, 네이버를 연결하면 가격비교도 볼 수 있다고 quick replies로 제안해요.", s, {})
  screen = screen || (await read())
  if (kit.has(screen, "접속이\\s*일시적으로\\s*제한|비정상적인\\s*접근")) return kit.stop("네이버 쇼핑이 지금 이 PC의 접속을 잠시 막았어요. 다시 부르지 말고 쿠팡·11번가·G마켓 도구로 같은 상품을 찾아 이어 가요.", s, { blocked: true })
  screen = screen || (await read())
  if (kit.has(screen, "보안 확인을 완료해 주세요")) return kit.stop("네이버 쇼핑이 지금 보안 확인(로봇 확인)을 하고 있어요. 쿠팡·11번가·G마켓에서 하나씩 찾아 이어 갈게요.", s, { blocked: true })
  screen = screen || (await read())
  if (kit.has(screen, "검색결과가 없습니다|검색 결과가 없습니다")) return kit.stop("네이버 가격비교에 '{{query}}' 상품이 없어요. 더 짧은 이름이나 모델명으로 다시 찾아볼까요?", s, {})
  s["res"] = await kit.embedded(page, undefined, {"css":"script#__NEXT_DATA__","pick":"props.pageProps.compositeList"})
  s["products"] = kit.mapRows(kit.pick(s, "res.list"), {"name":"item.productTitle","price":"item.price","shipping":"item.dlvryFee","mall":"item.mallName","mall_count":"item.mallCount","offer_malls":"item.lowMallList.*.name","offer_prices":"item.lowMallList.*.price","rating":"item.scoreInfo","reviews":"item.reviewCount","ad":"{{#item.adId}}광고{{/item.adId}}","link":"{{#item.lowMallList}}https://search.shopping.naver.com/catalog/{{item.id}}{{/item.lowMallList}}{{^item.lowMallList}}{{item.mallProductUrl}}{{/item.lowMallList}}","image":"item.imageUrl"}, Number(kit.fill("{{limit}}", s)) || undefined)
  return { total: kit.value("{{res.total}}", s), products: kit.value("{{products}}", s), next: kit.fill("가격비교 상품(mall_count가 있는 줄)은 offer_malls·offer_prices로 판매처별 최저가를 비교해 말해요. 배송비(shipping)를 더한 값으로 '제일 싼 곳'을 정하고, 단품·부품·중고·병행수입은 따로 짚어요. 더 자세한 판매처 목록은 link를 browser_open으로 열어 봐요.", s) }
}

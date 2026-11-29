/**
 * 작품 정보: 로그인 없이 된다. 왓챠 작품 번호로 작품 화면을 열어 이름·개봉일·평균 별점(5점 만점)·평가 수·상영 시간·줄거리·감독·출연과, 구독으로 볼 수 있는지(또는 개별 구매만)를 돌려준다. 번호는 watcha_search·watcha_tag에서.
 * @draft converted from v1 skills/watcha/tools.json "content" (v1 status: 검증됨(2026-11-18, 작품 정보·별점, 화면에 박힌 데이터)); not yet run in v2.
 * @param {object} [args]
 * @param {string} args.content_id 작품 번호 (예: mdKpKpk)
 * returns name: string 작품 이름
 * returns released: string 개봉·공개일
 * returns rating: string 평균 별점 (5점 만점)
 * returns rating_count: string 평가 수
 * returns runtime: string 상영 시간 (영화)
 * returns availability: string 볼 수 있는 방법 (구독·개별 구매)
 * returns synopsis: string 줄거리
 * returns cast: list 출연
 * returns url: string 작품 화면 주소
 */
async function content(args = {}) {
  const s = kit.scope(args, {})
  const read = () => kit.waitFor(page, '', 1)
  let screen
  await page.goto(kit.fill("https://watcha.com/ko/contents/{{content_id}}", s))
  screen = undefined
  screen = await kit.waitFor(page, "평균 별점|감독/출연")
  if (!screen.found) return { ok: false, said: 'The page did not show the expected text', expected: "평균 별점|감독/출연", url: screen.snapshot.url, screen: screen.text.slice(0, 3000) }
  s["ld"] = await kit.embedded(page, undefined, {"css":"script[type=\"application/ld+json\"]"})
  screen = screen || (await read())
  s["more"] = kit.find(screen, {"runtime":"(?:19|20)\\d{2}\\s*((?:\\d{1,2}시간\\s*)?\\d{1,3}분)","availability":"(구독하면 바로 감상할 수 있어요|개별 구매로[^\\n]{0,40}|[^\\n]{0,20}공개 예정[^\\n]{0,20})"})
  s["cast"] = kit.mapRows(kit.pick(s, "ld.actor"), {"name":"name"}, 6)
  return { name: kit.value("{{ld.name}}", s), released: kit.value("{{ld.dateCreated}}", s), rating: kit.value("{{ld.aggregateRating.ratingValue}}", s), rating_count: kit.value("{{ld.aggregateRating.ratingCount}}", s), runtime: kit.value("{{more.runtime}}", s), availability: kit.value("{{more.availability}}", s), synopsis: kit.value("{{ld.description}}", s), cast: kit.value("{{cast}}", s), url: kit.value("https://watcha.com/ko/contents/{{content_id}}", s), next: kit.fill("이름·별점·상영 시간·구독 여부를 한 줄로 말해요. 담아 달라고 하면 브라우저로 작품 화면의 '보고싶어요'를 눌러요(로그인 필요).", s) }
}

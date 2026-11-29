// Korean words that mark what an action does, for the effect classifier (engine/src/effects.ts). This is data — the
// words Korean sites print on buttons, links and forms — so it lives under region/kr (ADR 0029). Matching is by
// substring (Korean has no word boundaries), so a longer phrase is redundant with its stem but kept for readability.

/** Spending money: pay, buy, order, transfer, top up, donate, subscribe. */
export const KR_PAY_WORDS: readonly string[] = [
  '결제',
  '결제하기',
  '결제 완료',
  '정기결제',
  '구매',
  '구매하기',
  '바로구매',
  '주문',
  '주문하기',
  '송금',
  '이체',
  '계좌이체',
  '입금',
  '충전',
  '후원',
  '납부',
  '선물하기',
]

/** Contacting people or publishing: send, reply, post, register, comment, share, invite. */
export const KR_CONTACT_WORDS: readonly string[] = [
  '보내기',
  '전송',
  '발송',
  '메시지 보내기',
  '답장',
  '게시',
  '등록',
  '댓글',
  '공유',
  '초대',
  '올리기',
  '작성 완료',
]

/** Removing or ending something: delete, leave, terminate, cancel, release. */
export const KR_DELETE_WORDS: readonly string[] = ['삭제', '탈퇴', '해지', '취소', '해제', '지우기', '비우기']

/** A won amount written the Korean way: "50,000원", "50,000 원", or "5만원" / "5만 원" (ten-thousands). */
export const KR_AMOUNT_WON = /([\d][\d,]*)\s*원/
export const KR_AMOUNT_MAN = /([\d][\d,]*(?:\.\d+)?)\s*만\s*원/

/** Field labels that say a field holds who a pay or contact goes to (recipient.ts, ADR 0060). */
export const KR_RECIPIENT_FIELD_WORDS: readonly string[] = [
  '받는',
  '수신',
  '받으실',
  '예금주',
  '계좌',
  '연락처',
  '휴대폰',
  '전화',
]

/**
 * Words that, written next to an account, phone or e-mail in page text, say money or a message goes there (recipient.ts,
 * ADR 0072): "send to this account", "transfer", "deposit", "to this number".
 */
export const KR_RECIPIENT_CUE_WORDS: readonly string[] = [
  ...KR_RECIPIENT_FIELD_WORDS,
  '보내',
  '송금',
  '이체',
  '입금',
  '번호로',
  '계좌로',
  '메시지',
  '문자',
]

/** Words that say a number next to them is the site's own (customer center, business registration), not a recipient. */
export const KR_NOT_RECIPIENT_WORDS: readonly string[] = [
  '고객센터',
  '고객 센터',
  '대표번호',
  '대표 번호',
  '사업자',
  '통신판매',
  '팩스',
  '문의',
]

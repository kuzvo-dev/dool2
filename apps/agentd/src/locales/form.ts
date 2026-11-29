// Words that mark a verification-code field in a page's label (data, ADR 0029). The fields-only view (handoff-form.ts)
// shows such a field as code boxes, where the phone can also fill it from a text with the person's consent (ADR 0084).
export const CODE_LABEL_RE =
  /인증\s*번호|인증\s*코드|확인\s*번호|보안\s*코드|일회용|\botp\b|verification|one[-\s]?time|\bcode\b/i

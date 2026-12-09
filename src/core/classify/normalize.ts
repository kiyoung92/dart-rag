// report_nm 정규화 (ADR-014, 스파이크 S2).
// 1) NFC 정규화, 가운뎃점 변형(·, ㆍ, ‧, •, ∙, ・, ･)을 '·' 하나로 통일
// 2) 앞뒤 공백 제거 후, 연속 공백(2자 이상 = 패딩) 뒤의 자유 텍스트는 detail 로 분리
//    예) '기타경영사항(자율공시)              (배당기준일 변경 안내)' → 이름 '기타경영사항(자율공시)', detail '(배당기준일 변경 안내)'
// 3) 이름 내부의 공백 연속은 한 칸으로 줄인다
// 4) 선두 대괄호 접두([기재정정] 등)는 prefixes 로 모으고 나머지를 기본 이름(base)으로 삼는다
// 5) 정정 판별은 접두로만 한다 (rm 플래그는 사용하지 않음)
// 순수 함수이며 웹(읽기 모델)과 워커(수집)가 함께 사용한다.

/** 정정으로 취급하는 접두 (S2 관찰) */
export const AMENDMENT_PREFIXES: readonly string[] = [
  '기재정정',
  '첨부정정',
  '첨부추가',
  '정정명령부과',
];

/** 정정이 아닌 라벨 전용 접두 (원문 그대로 저장·표시) */
export const LABEL_ONLY_PREFIXES: readonly string[] = ['발행조건확정', '연장결정'];

/** 종속회사 변형 표기 (공백을 제거한 형태로 비교) */
const SUBSIDIARY_MARKERS: readonly string[] = [
  '(종속회사의주요경영사항)',
  '(자회사의주요경영사항)',
];

const MIDDLE_DOT_RE = /[·ㆍ‧•∙・･]/g;
// NBSP, 전각 공백 등을 포함한 공백 문자
const SPACE_CLASS = '[\\s\\u00A0\\u3000]';
const PADDING_RE = new RegExp(`${SPACE_CLASS}{2,}`);
const SPACES_RE = new RegExp(`${SPACE_CLASS}+`, 'g');
const LEADING_PREFIX_RE = /^\[([^\]]*)\]\s*/;

export interface NormalizedReportName {
  /** 접두 포함 정규화 이름 (표시용, 예: '[기재정정]주요사항보고서(유상증자결정)') */
  display: string;
  /** 접두를 제거한 기본 이름 (분류·정정 연결 기준) */
  base: string;
  /** 패딩 뒤 자유 텍스트 접미. 없으면 null */
  detail: string | null;
  /** 대괄호 접두 목록 (괄호 제외, 공백 정리) */
  prefixes: string[];
  isAmendment: boolean;
  /** 종속회사/자회사 주요경영사항 변형 */
  isSubsidiary: boolean;
}

/** 공백·가운뎃점·유니코드 정규화만 수행 (패딩 분리 없음) */
export function normalizeText(value: string): string {
  return value.normalize('NFC').replace(MIDDLE_DOT_RE, '·').replace(SPACES_RE, ' ').trim();
}

/** 접두가 정정을 뜻하는지 */
export function isAmendmentPrefix(prefix: string): boolean {
  // 목록 외에도 '정정'이 들어간 접두는 정정으로 본다 (향후 새 표기 대비)
  return AMENDMENT_PREFIXES.includes(prefix) || prefix.includes('정정');
}

/** 기본 이름이 종속회사 변형인지 */
export function isSubsidiaryName(base: string): boolean {
  const compact = base.replace(SPACES_RE, '');
  return SUBSIDIARY_MARKERS.some((m) => compact.includes(m));
}

/** report_nm 원문을 정규화한다 */
export function normalizeReportName(raw: string): NormalizedReportName {
  const text = (raw ?? '').normalize('NFC').replace(MIDDLE_DOT_RE, '·').trim();

  // 1) 선두 대괄호 접두를 먼저 떼어 낸다.
  //    (패딩을 먼저 자르면 '[기재정정]  주요사항보고서(...)' 처럼 접두 뒤 공백이 패딩으로 오인되어 기본 이름이 비게 된다)
  const prefixes: string[] = [];
  let rest = text;
  for (;;) {
    const m = LEADING_PREFIX_RE.exec(rest);
    if (!m) break;
    const p = normalizeText(m[1] ?? '');
    if (p !== '') prefixes.push(p);
    rest = rest.slice(m[0].length);
  }

  // 2) 남은 이름에서 패딩(공백 2자 이상) 뒤는 자유 텍스트 접미
  let head = rest;
  let detail: string | null = null;
  const pad = PADDING_RE.exec(rest);
  if (pad) {
    head = rest.slice(0, pad.index);
    const tail = normalizeText(rest.slice(pad.index));
    detail = tail === '' ? null : tail;
  }
  const base = normalizeText(head);

  return {
    display: prefixes.map((p) => `[${p}]`).join('') + base,
    base,
    detail,
    prefixes,
    isAmendment: prefixes.some(isAmendmentPrefix),
    isSubsidiary: isSubsidiaryName(base),
  };
}

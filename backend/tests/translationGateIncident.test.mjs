// Incident 2026-12-15 project fcd4b766: 342 câu, 4 câu bị quarantine dù bản
// dịch đúng/không có gì để dịch. Fixture lấy từ job thật generation_jobs.result:
//   112 纯野人兄弟 -> "Pure Savage Brothers" (sai ngôn ngữ, >12 ký tự)
//   151 A3         -> missing base (bẫy untranslated copy)
//   196 好補深了    -> câu dịch tự nhiên 51 ký tự bị length implausible
//   328 556        -> missing base (bẫy untranslated copy)
// Gate phải chấp nhận câu không có gì để dịch (số/mã), số viết chữ/phân tách
// nghìn, và câu dịch tự nhiên cho fragment ngắn — nhưng vẫn chặn sai nghĩa.
// Run: node backend/tests/translationGateIncident.test.mjs
import {
  validateTranslation,
  hasHardTranslationError,
  resolveFinalTranslation,
  isProviderWideFailure,
} from '../src/pipeline/stages/dubTranslate.js'

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

// ── RC1: invariant copy — câu gốc là số/mã, bản dịch đúng CHÍNH LÀ nguyên văn ──
for (const frag of ['A3', '556', '2024', '3:30', '50%', 'H2O', 'COVID-19', '2024-01-15']) {
  const v = validateTranslation(frag, frag, 'vi')
  assert(v.ok, `RC1 invariant fragment accepted: "${frag}" (${(v.errors || []).join(';')})`)
}

// Không nới cho câu có nội dung thật: copy nguyên văn vẫn HARD.
const copyLatin = hasHardTranslationError('hello world test case', 'hello world test case', 'vi')
assert(copyLatin.hard === true, 'RC1 natural-language copy still HARD')
// Tên riêng thuần chữ / từ ngắn chưa có số vẫn chặn (chưa nới phase này).
const copyName = hasHardTranslationError('Lisa', 'Lisa', 'vi')
assert(copyName.hard === true, 'RC1 bare proper noun copy still HARD')
// CJK chép nguyên văn vẫn chặn (không được coi là "không có gì để dịch").
const copyCjk = hasHardTranslationError('纯野人兄弟', '纯野人兄弟', 'vi')
assert(copyCjk.hard === true, 'RC1 CJK identity copy still HARD')

// ── RC2: số phân tách nghìn/thập phân và số viết thành chữ ──
const numericOk = [
  ['1,000 dollars', '1000 đô la'],
  ['1.000.000', '1000000'],
  ['1,5 lít', '1.5 lít'],
  ['2024-01-15', '15/01/2024'],
  ['556', 'năm trăm năm mươi sáu'],
  ['twenty-five', '25'],
  ['mười lăm', '15'],
  ['hai nghìn ba trăm', '2300'],
]
for (const [s, t] of numericOk) {
  const v = validateTranslation(s, t, 'vi')
  assert(v.ok, `RC2 numeric equivalence accepted: "${s}" -> "${t}" (${(v.errors || []).join(';')})`)
}

// Sai giá trị số vẫn HARD (không được nới thành soft).
const wrongValue = hasHardTranslationError('I have 2 apples', 'tôi có 3 quả táo', 'vi')
assert(wrongValue.hard === true, 'RC2 wrong digit value still HARD')
const wrongThousand = hasHardTranslationError('1,000 dollars', '2000 đô la', 'vi')
assert(wrongThousand.hard === true, 'RC2 wrong thousand value still HARD')
const wrongSpelled = hasHardTranslationError('5', 'mười', 'vi')
assert(wrongSpelled.hard === true, 'RC2 wrong spelled value still HARD')
// Spelled number không được đổi nghĩa câu dài (chỉ parse khi cả câu là số).
const wrongInSentence = hasHardTranslationError('I have 5 apples today', 'Tôi có mười quả táo ngày hôm nay', 'vi')
assert(wrongInSentence.hard === true, 'RC2 wrong number inside long sentence still HARD')

// ── RC3: độ dài cho fragment ngắn có độ chùng tuyệt đối ──
const seg196 = hasHardTranslationError('好補深了', 'Việc bổ sung những thông tin còn thiếu là điều tốt.', 'vi')
assert(seg196.hard === false, `RC3 short CJK fragment moderate expansion accepted (${(seg196.errors || []).join(';')})`)
const shortLatin = hasHardTranslationError('Hi', 'Xin chào các bạn', 'vi')
assert(shortLatin.hard === false, 'RC3 short latin fragment moderate expansion stays soft')

// Bịa/nở cực đoan vẫn HARD (pin incident cũ).
const cjkExtreme = hasHardTranslationError(
  '再拖下去',
  'Nếu tình trạng vô cùng tồi tệ và nguy hiểm này cứ tiếp tục kéo dài mãi mãi mà không có bất kỳ ai can thiệp vào để giải quyết',
  'vi'
)
assert(cjkExtreme.hard === true, 'RC3 extreme CJK expansion remains HARD')
const padded = hasHardTranslationError(
  'Hi',
  'Xin chào các bạn, rất vui được gặp bạn hôm nay trong buổi tiệc lớn này nhé',
  'vi'
)
assert(padded.hard === true, 'RC3 extreme latin padding remains HARD')
const dropped = hasHardTranslationError('this place is very beautiful', 'nhé', 'vi')
assert(dropped.hard === true, 'RC3 dropped content remains HARD')

// ── RC1+style: resolveFinalTranslation nhận invariant base/styled ──
const pickedIdentity = resolveFinalTranslation({ source: 'A3', base: 'A3', styled: null, targetLanguage: 'vi' })
assert(pickedIdentity?.text === 'A3' && pickedIdentity?.via === 'base', 'RC1 identity base resolves (not null)')
const pickedInvariantStyled = resolveFinalTranslation({ source: '556', base: null, styled: '556', targetLanguage: 'vi' })
assert(pickedInvariantStyled?.text === '556' && pickedInvariantStyled?.via === 'styled', 'RC1 identity styled resolves')

// ── RC3: providerDown chỉ cho lỗi toàn cục, không cho một batch JSON hỏng ──
assert(isProviderWideFailure(new Error('malformed JSON in batch 3')) === false, 'RC3 malformed batch does not disable repair for whole video')
assert(isProviderWideFailure(Object.assign(new Error('Gemini HTTP 503'), { status: 503 })) === false, 'RC3 transient 503 stays retryable (not provider-wide)')
assert(isProviderWideFailure(Object.assign(new Error('quota exceeded for free tier'), { status: 429 })) === true, 'RC3 quota exhaustion is provider-wide')
assert(isProviderWideFailure(Object.assign(new Error('invalid api key'), { status: 401 })) === true, 'RC3 auth failure is provider-wide')

// ── RC3b: aggregate NO_PROVIDER_AVAILABLE từ withProviderFailover ──
// Đây đúng là dạng lỗi đã làm dub.translate chạy tới timeout 900s: quota Gemini
// cạn nhưng aggregate bị phân loại INVALID_RESPONSE nên stage tưởng còn cứu được.
const aggregateError = (aggregate, attempted) => Object.assign(
  new Error(`NO_PROVIDER_AVAILABLE: tất cả provider cho llm đều thất bại (vd gemini: ${attempted[0]?.code || 'UNKNOWN'})`),
  { code: 'NO_PROVIDER_AVAILABLE', errorCode: attempted[0]?.code || null, aggregate, details: { attempted } }
)
assert(
  isProviderWideFailure(aggregateError('ALL_QUOTA', [{ provider: 'gemini', code: 'PROVIDER_QUOTA_EXCEEDED', retryable: false }])) === true,
  'RC3b aggregate ALL_QUOTA is provider-wide'
)
assert(
  isProviderWideFailure(aggregateError('ALL_AUTH', [{ provider: 'gemini', code: 'PROVIDER_AUTH_FAILED', retryable: false }])) === true,
  'RC3b aggregate ALL_AUTH is provider-wide'
)
assert(
  isProviderWideFailure(aggregateError('ALL_TRANSIENT', [{ provider: 'gemini', code: 'PROVIDER_TIMEOUT', retryable: true }])) === false,
  'RC3b aggregate ALL_TRANSIENT stays retryable'
)
assert(
  isProviderWideFailure(aggregateError('MIXED', [
    { provider: 'gemini', code: 'PROVIDER_QUOTA_EXCEEDED', retryable: false },
    { provider: 'edge', code: 'PROVIDER_TIMEOUT', retryable: true },
  ])) === true,
  'RC3b mixed aggregate containing quota is provider-wide'
)
assert(
  isProviderWideFailure(Object.assign(new Error('No provider'), {
    code: 'NO_PROVIDER_AVAILABLE',
    details: { attempted: [{ provider: 'gemini', code: 'PROVIDER_QUOTA_EXCEEDED', retryable: false }] },
  })) === true,
  'RC3b aggregate inferred from details.attempted when aggregate field is absent'
)

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)

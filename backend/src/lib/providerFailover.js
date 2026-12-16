import { classifyProviderError, ERROR_CODES, retryDelayMs } from './providerErrors.js'
import { recordProviderResolution, excludeProviderInScope, isExcludedInScope } from './providerScope.js'
import { reportProviderFailure, isProviderAvailable } from './providerHealth.js'
import { providerKeyOf } from './providerHealth.js'

// Minimal failover: try candidates in order, cooldown/exclude failures,
// continue on next provider. Returns { result, provider } or throws
// NO_PROVIDER_AVAILABLE with structured detail (no secrets).
const FAILOVER_CODES = new Set([
  ERROR_CODES.PROVIDER_RATE_LIMITED,
  ERROR_CODES.PROVIDER_QUOTA_EXCEEDED,
  ERROR_CODES.PROVIDER_UNAVAILABLE,
  ERROR_CODES.PROVIDER_TIMEOUT,
  ERROR_CODES.PROVIDER_NETWORK_ERROR,
  ERROR_CODES.PROVIDER_AUTH_FAILED,
  ERROR_CODES.PROVIDER_PERMISSION_DENIED,
  ERROR_CODES.PROVIDER_MODEL_NOT_FOUND,
])

export function isFailoverError(err) {
  try {
    return FAILOVER_CODES.has(classifyProviderError(err).code)
  } catch (_) {
    return false
  }
}

/**
 * BE-F02 Retry-After aggregate policy (task §4.12 — giữ parseRetryAfter ở runner
 * cho per-stage retry; helper này quyết định "có nên retry sau bao lâu" từ aggregate):
 * - ALL_TRANSIENT → max retry-after các attempt (ms); không hint nào → null (caller
 *   dùng backoff mặc định của nó, không hard-code số không liên quan ở đây).
 * - ALL_QUOTA / ALL_AUTH / ALL_PERMISSION / ALL_CONFIGURATION / MIXED → null
 *   (không retry ngay: quota/auth phải failover provider-specific trước; mixed
 *   không có một khoảng chờ đúng cho mọi lỗi).
 * @param {Array} attempted entries {code, retryable, retryAfterMs}
 * @returns {number|null} ms hoặc null (= không có khoảng chờ khả thi).
 */
export function aggregateRetryAfterMs(attempted) {
  if (classifyAggregateFailover(attempted) !== 'ALL_TRANSIENT') return null
  let max = null
  for (const a of attempted || []) {
    const ms = Number(a?.retryAfterMs)
    if (Number.isFinite(ms) && ms > 0 && (max == null || ms > max)) max = ms
  }
  return max
}

export function classifyAggregateFailover(attempted) {
  const codes = (attempted || []).map((a) => a?.code).filter(Boolean)
  if (!codes.length) return 'MIXED'
  const kinds = new Set()
  for (const a of attempted) {
    if (a?.code === 'PROVIDER_QUOTA_EXCEEDED') kinds.add('QUOTA')
    else if (a?.code === 'PROVIDER_AUTH_FAILED') kinds.add('AUTH')
    else if (a?.code === 'PROVIDER_PERMISSION_DENIED') kinds.add('PERMISSION')
    else if (a?.code === 'PROVIDER_MODEL_NOT_FOUND' || a?.code === 'PROVIDER_INVALID_REQUEST' || a?.code === 'PROVIDER_RESPONSE_MALFORMED') kinds.add('CONFIGURATION')
    else if (a?.retryable === true) kinds.add('TRANSIENT')
    else kinds.add('MIXED')
  }
  if (kinds.size === 1) {
    const only = [...kinds][0]
    if (only === 'TRANSIENT') return 'ALL_TRANSIENT'
    if (only === 'QUOTA') return 'ALL_QUOTA'
    if (only === 'AUTH') return 'ALL_AUTH'
    if (only === 'PERMISSION') return 'ALL_PERMISSION'
    if (only === 'CONFIGURATION') return 'ALL_CONFIGURATION'
  }
  return 'MIXED'
}

// Retry cùng candidate trong stage chỉ cho hint ngắn: hint dài hơn ngưỡng này
// được để tầng runner park tới đúng mốc Retry-After (P0) thay vì ngủ chờ ở đây.
const TRANSIENT_SAME_CANDIDATE_MAX_WAIT_MS = 10_000
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function withProviderFailover({ capability = '', candidates = [], maxAttempts = 4, onAttempt, transientSameCandidateRetries = 0, transientRetryWaitMs = null }, fn) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : []
  if (!list.length) {
    const e = new Error(`NO_PROVIDER_AVAILABLE: không có provider cho ${capability || 'capability'}`)
    e.code = 'NO_PROVIDER_AVAILABLE'
    e.capability = capability
    throw e
  }
  const errors = []
  let attempt = 0
  // Prefer available first, but still try stale keys if nothing available
  // (a stale health flag must never block every job — TransFlow behavior).
  const ordered = [
    ...list.filter((c) => isProviderAvailable(c) && !isExcludedInScope(providerKeyOf(c))),
    ...list.filter((c) => !(isProviderAvailable(c) && !isExcludedInScope(providerKeyOf(c)))),
  ]
  // BE-F01: dedupe trước slice — normalize → providerKey → dedupe → health
  // ordering → maxAttempts. Slice-trước-dedupe có thể bỏ sót candidate duy nhất
  // còn khả dụng (vd A:key1,A:key1,B:key2 + maxAttempts=2 → phải thử A,B).
  const seen = new Set()
  const deduped = []
  for (const cand of ordered) {
    const key = providerKeyOf(cand)
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(cand)
  }
  const tries = deduped.slice(0, Math.max(1, maxAttempts))
  for (let idx = 0; idx < tries.length; idx++) {
    const cand = tries[idx]
    const key = providerKeyOf(cand)
    attempt++
    recordProviderResolution(capability, key)
    if (typeof onAttempt === 'function') {
      try { onAttempt({ attempt, provider: cand.id, apiKeyId: cand.apiKeyId }) } catch (_) {}
    }
    // P1 (opt-in): chỉ candidate cuối mới retry cùng mình khi lỗi transient —
    // còn candidate khác thì failover sang đó nhanh hơn backoff chờ cùng key.
    // Mặc định 0 → hành vi cũ nguyên vẹn cho mọi capability không bật tùy chọn.
    const isLastCandidate = idx === tries.length - 1
    const maxSameCandidateRetries = isLastCandidate
      ? Math.max(0, Math.floor(Number(transientSameCandidateRetries) || 0))
      : 0
    let result
    let succeeded = false
    let lastErr = null
    let lastCls = null
    let sameCandidateRetriesUsed = 0
    for (let retryIdx = 0; retryIdx <= maxSameCandidateRetries; retryIdx++) {
      try {
        result = await fn(cand, { attempt })
        succeeded = true
        break
      } catch (err) {
        lastErr = err
        lastCls = classifyProviderError(err)
        if (!isFailoverError(err)) throw err
        const canRetrySame = retryIdx < maxSameCandidateRetries && lastCls.retryable === true
        if (!canRetrySame) break
        const hintedMs = retryDelayMs(err, 0)
        // Hint dài: không ngủ chờ trong stage — kết thúc bằng NO_PROVIDER
        // (ALL_TRANSIENT) để runner park tới đúng mốc Retry-After.
        if (hintedMs > TRANSIENT_SAME_CANDIDATE_MAX_WAIT_MS) break
        let waitMs
        if (typeof transientRetryWaitMs === 'function') {
          waitMs = Number(transientRetryWaitMs(err, retryIdx))
        } else {
          waitMs = hintedMs > 0 ? hintedMs : Math.min(500 * 2 ** retryIdx, TRANSIENT_SAME_CANDIDATE_MAX_WAIT_MS)
        }
        sameCandidateRetriesUsed++
        if (Number.isFinite(waitMs) && waitMs > 0) await sleepMs(waitMs)
      }
    }
    if (succeeded) return { result, provider: cand, attempt }
    const err = lastErr
    const cls = lastCls
    let retryAfterMs = null
    try {
      const ms = retryDelayMs(err, 0)
      if (Number.isFinite(ms) && ms > 0) retryAfterMs = ms
    } catch (_) {}
    errors.push({ provider: cand.id, apiKeyId: cand.apiKeyId || null, code: cls.code, kind: cls.kind, retryable: cls.retryable === true, attempt, retryAfterMs, sameCandidateRetries: sameCandidateRetriesUsed, message: String(err?.message || '').slice(0, 300) })
    reportProviderFailure(
      { provider: cand.id, apiKeyId: cand.apiKeyId, errorCode: cls.code },
      { capability, attempt, error: err }
    )
    excludeProviderInScope(key)
    // Quota/auth/model: never retry same key (already excluded); try next.
    // Rate/timeout/network: also try next provider first (faster than backoff).
    continue
  }
  const first = errors[0]
  const e = new Error(
    `NO_PROVIDER_AVAILABLE: tất cả provider cho ${capability || 'capability'} đều thất bại` +
    (first ? ` (vd ${first.provider}: ${first.code})` : '')
  )
  e.code = 'NO_PROVIDER_AVAILABLE'
  e.capability = capability
  // e.errorCode = first error — CHỈ là representative cho message 1 dòng và mapping
  // lỗi frontend cũ. Authoritative là e.aggregate + e.details.attempted (BE-F02).
  e.errorCode = first?.code || null
  // BE-F02: aggregate classification — retryable phản ánh tổng, không mù false.
  // all-transient → true (caller được retry/backoff); all-quota/auth/permission/
  // configuration → false; mixed → false + classification chi tiết cho UI.
  const aggregate = classifyAggregateFailover(errors)
  e.details = { attempted: errors, totalCandidates: list.length, aggregate }
  e.aggregate = aggregate
  e.retryable = aggregate === 'ALL_TRANSIENT'
  e.retryAfterMs = aggregateRetryAfterMs(errors)
  throw e
}

export default { withProviderFailover, isFailoverError, classifyAggregateFailover, aggregateRetryAfterMs }

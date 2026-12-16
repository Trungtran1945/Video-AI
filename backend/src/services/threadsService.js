/* global document, window */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { config } from '../config.js'

// shortcut: trích xuất Threads bằng DOM heuristic qua Playwright (chưa đăng nhập),
// khi có link thật sẽ kiểm chứng và tinh chỉnh selector tại chỗ nếu lệch cấu trúc trang.

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.m4v'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'])
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif'])

export function normalizeThreadsUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) throw new Error('Thiếu link Threads')
  let u
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch (_) {
    throw new Error('Link Threads không hợp lệ')
  }
  if (!/(^|\.)threads\.(net|com)$/i.test(u.hostname)) {
    throw new Error('Link phải thuộc threads.net hoặc threads.com')
  }
  return u.href
}

export function isThreadsUrl(raw) {
  try {
    normalizeThreadsUrl(raw)
    return true
  } catch (_) {
    return false
  }
}

// "2,3K" -> 2300, "1.234" -> 1234 (ngàn kiểu VN), "6.457" -> 6457, "897" -> 897
export function parseThreadsCount(raw) {
  if (raw == null) return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.round(raw) : null
  let s = String(raw).replace(/\s+/g, '')
  if (!s) return null
  let mult = 1
  if (/[Kk]$/.test(s)) { mult = 1e3; s = s.slice(0, -1) }
  else if (/[Mm]$/.test(s)) { mult = 1e6; s = s.slice(0, -1) }
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
  else if (/^\d{1,3}(,\d{3})+$/.test(s) && mult === 1) s = s.replace(/,/g, '')
  else s = s.replace(',', '.')
  const n = parseFloat(s)
  return Number.isFinite(n) ? Math.round(n * mult) : null
}

export function splitPostSentences(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const parts = []
  for (const line of lines) {
    // Chỉ cắt câu tại dấu câu theo sau bởi chữ hoa (tránh cắt số thập phân kiểu "5.5").
    const sentences = line.split(/(?<=[.!?…])\s+(?=\p{Lu})/u)
      .map((s) => s.trim()).filter(Boolean)
    if (sentences.length > 1) { parts.push(...sentences); continue }
    if (line.length <= 90) { parts.push(line); continue }
    const words = line.split(/\s+/)
    const mid = Math.ceil(words.length / 2)
    parts.push(words.slice(0, mid).join(' '), words.slice(mid).join(' '))
  }
  if (parts.length <= 3) return parts
  return [...parts.slice(0, 2), parts.slice(2).join(' ')]
}

// Chọn "chuỗi hội thoại nổi bật" như video mẫu: reply cấp 1 nhiều tim nhất,
// rồi reply lồng của nó nhiều tim nhất (nhận diện bằng thứ tự DOM + độ thụt lề avatar).
export function pickHighlightThread(post, replies) {
  const norm = (a) => String(a || '').replace(/^@/, '').toLowerCase()
  const base = Number(post?.contentX) || 0
  const list = (replies || [])
    .filter((r) => r?.text && r?.author && norm(r.author) !== norm(post?.author))
    .map((r, i) => ({
      author: r.author, text: r.text, likes: r.likes ?? null,
      timeText: r.timeText || '', avatarUrl: r.avatarUrl || '',
      _i: Number.isInteger(r.index) ? r.index : i,
      _x: typeof r.contentX === 'number' ? r.contentX : base,
    }))
  const byLikes = (a, b) => ((b.likes ?? -1) - (a.likes ?? -1)) || (a._i - b._i)
  const topLevel = list.filter((r) => r._x <= base + 24)
  const comment = [...(topLevel.length ? topLevel : list)].sort(byLikes)[0] || null
  let reply = null
  let replyIsNested = false
  if (comment) {
    const nested = list.filter((r) => r._i > comment._i && r._x > base + 24).sort(byLikes)
    if (nested[0]) { reply = nested[0]; replyIsNested = true }
    else reply = topLevel.filter((r) => r !== comment).sort(byLikes)[0] || null
  }
  const clean = (r) => (r ? { author: r.author, text: r.text, likes: r.likes, timeText: r.timeText, avatarUrl: r.avatarUrl } : null)
  return { comment: clean(comment), reply: clean(reply), replyIsNested }
}

// Chuẩn hoá riêng cho giọng đọc (text trên thẻ giữ nguyên): "mxh" -> "mạng xã hội" như video mẫu.
export function normalizeTtsText(text) {
  let t = String(text || '').replace(/\s+/g, ' ').trim()
  t = t.replace(/\bmxh\b/gi, 'mạng xã hội')
    .replace(/\bcmt\b/gi, 'comment')
    .replace(/\bk\b/gi, 'không')
  if (t && !/[.!?…]$/.test(t)) t += '.'
  return t
}

// Thứ tự ưu tiên: env > storage/templates/threads > thư mục tải mẫu trong docs/video_test.
export function templateDirCandidates() {
  const list = []
  if (process.env.THREADS_TEMPLATE_DIR) list.push(path.resolve(process.env.THREADS_TEMPLATE_DIR))
  list.push(path.join(config.storageDir, 'templates', 'threads'))
  const here = path.dirname(fileURLToPath(import.meta.url))
  list.push(path.resolve(here, '../../../docs/video_test/AI Media Composer/templates'))
  return list
}

export function resolveTemplateDir() {
  const candidates = templateDirCandidates()
  return candidates.find((p) => fs.existsSync(p)) || candidates[0]
}

function listFiles(dir, exts) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && exts.has(path.extname(e.name).toLowerCase()))
      .map((e) => path.join(dir, e.name))
      .sort()
  } catch (_) {
    return []
  }
}

export function listTemplateLibrary(dir = resolveTemplateDir()) {
  const memesDir = path.join(dir, 'memes')
  let memes = []
  const manifestPath = path.join(memesDir, 'manifest.json')
  if (fs.existsSync(manifestPath)) {
    try {
      const entries = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      if (Array.isArray(entries)) {
        memes = entries
          .map((m) => ({ ...m, imagePath: path.join(memesDir, String(m.image || '')) }))
          .filter((m) => m.imagePath && fs.existsSync(m.imagePath))
      }
    } catch (_) { memes = [] }
  }
  if (!memes.length) {
    memes = listFiles(memesDir, IMAGE_EXTS).map((imagePath) => ({ imagePath, caption: '' }))
  }
  const sfxFiles = listFiles(path.join(dir, 'sfx'), AUDIO_EXTS)
  return {
    dir,
    background: listFiles(path.join(dir, 'background'), VIDEO_EXTS)[0] || null,
    bgm: listFiles(path.join(dir, 'bgm'), AUDIO_EXTS)[0] || null,
    sfx: sfxFiles.find((f) => /pop/i.test(path.basename(f))) || sfxFiles[0] || null,
    memes,
    reactions: listFiles(path.join(dir, 'reactions'), VIDEO_EXTS),
  }
}

export function chooseMeme(memes, seedKey) {
  if (!memes?.length) return null
  const hash = crypto.createHash('sha256').update(String(seedKey || 'threads')).digest('hex')
  return memes[parseInt(hash.slice(0, 8), 16) % memes.length]
}

export async function fetchAvatarDataUri(url) {
  if (!url) return null
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) })
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length || buf.length > 2_000_000) return null
    const type = (res.headers.get('content-type') || 'image/jpeg').split(';')[0]
    return `data:${type};base64,${buf.toString('base64')}`
  } catch (_) {
    return null
  }
}

// ------- Trích xuất bài Threads bằng Playwright (DOM heuristic, chưa đăng nhập) -------

// Threads không dùng thẻ <article>: thu thập link hồ sơ (tác giả + avatar + vị trí x)
// và toàn bộ innerText rồi tách khối bằng mẫu lặp đều trong parseThreadsBlocks().
const COLLECT_FN = () => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim()
  const authors = []
  const pendingAvatar = {}
  for (const a of document.querySelectorAll('a[href]')) {
    const href = (a.getAttribute('href') || '').split('?')[0]
    const m = href.match(/^\/@([^/]+)\/?$/)
    if (!m) continue
    const user = m[1]
    const img = a.querySelector('img')
    const text = clean(a.textContent).replace(/^@/, '')
    if (img && !text) pendingAvatar[user] = img.currentSrc || img.src || ''
    else if (text.toLowerCase() === user.toLowerCase()) {
      authors.push({
        name: text,
        x: Math.round(a.getBoundingClientRect().x || 0),
        avatarUrl: pendingAvatar[user] || '',
      })
    }
  }
  return { authors, bodyText: document.body?.innerText || '' }
}

const TIME_RE = /^(\d+\s*(s|m|h|d|w|giây|phút|giờ|ngày|tuần|năm)|vừa xong|now|\d{1,2}\/\d{1,2}|\d{1,2}-\d{1,2})$/i
const COUNT_RE = /^[\d.,]+[KkMm]?$/

// Mẫu mỗi khối trong innerText: tác giả / thời gian / nội dung... / Translate|Dịch /
// tối đa 4 dòng số đếm (thích, bình luận, đăng lại, chia sẻ).
export function parseThreadsBlocks(bodyText, authors = []) {
  const lines = String(bodyText || '').split('\n').map((l) => l.trim()).filter(Boolean)
  const authorNames = new Set(authors.map((a) => a.name))
  const blocks = []
  let i = 0
  while (i < lines.length) {
    if (!authorNames.has(lines[i])) { i++; continue }
    const author = lines[i]
    const info = authors[blocks.length] || {}
    i++
    while (i < lines.length && lines[i] === '·') i++
    let timeText = ''
    if (i < lines.length && TIME_RE.test(lines[i])) { timeText = lines[i]; i++ }
    while (i < lines.length && (lines[i] === '·' || lines[i] === 'Author')) i++
    const textLines = []
    while (i < lines.length && lines[i] !== 'Translate' && lines[i] !== 'Dịch' && !authorNames.has(lines[i])) {
      textLines.push(lines[i]); i++
    }
    if (i < lines.length && (lines[i] === 'Translate' || lines[i] === 'Dịch')) i++
    const counts = []
    while (counts.length < 4 && i < lines.length && COUNT_RE.test(lines[i]) && !authorNames.has(lines[i])) {
      counts.push(lines[i]); i++
    }
    blocks.push({
      author,
      timeText,
      text: textLines.join(' '),
      avatarUrl: info.avatarUrl || '',
      contentX: info.x || 0,
      index: blocks.length,
      likes: parseThreadsCount(counts[0]),
      commentCount: parseThreadsCount(counts[1]),
      repostCount: parseThreadsCount(counts[2]),
      shareCount: parseThreadsCount(counts[3]),
    })
  }
  return blocks
}

export async function extractThreadsPost(rawUrl, { signal } = {}) {
  const url = normalizeThreadsUrl(rawUrl)
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({
      viewport: { width: 412, height: 915 },
      deviceScaleFactor: 2,
      userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36',
    })
    const page = await context.newPage()
    try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }) }
    catch (err) { if (!/timeout/i.test(String(err.message))) throw err }
    await page.waitForTimeout(2500)
    // Đóng hộp thoại đăng nhập nếu có (không bấm vào luồng đăng nhập).
    await page.evaluate(() => {
      const labels = ['close', 'đóng']
      const texts = ['not now', 'để sau', 'maybe later']
      for (const el of document.querySelectorAll('button, [role="button"]')) {
        const label = (el.getAttribute('aria-label') || '').toLowerCase()
        const txt = (el.textContent || '').trim().toLowerCase()
        if (labels.some((l) => label.includes(l)) || texts.includes(txt)) { el.click(); break }
      }
    }).catch(() => {})
    await page.keyboard.press('Escape').catch(() => {})
    for (let i = 0; i < 4; i++) {
      if (signal?.aborted) throw new Error('Cancelled')
      await page.evaluate(() => window.scrollBy(0, window.innerHeight * 0.8)).catch(() => {})
      await page.waitForTimeout(900)
    }
    const collected = await page.evaluate(COLLECT_FN).catch(() => null)
    const blocks = parseThreadsBlocks(collected?.bodyText || '', collected?.authors || [])
      .filter((b) => b.text)
    if (!blocks.length) {
      throw new Error('Không trích xuất được nội dung bài Threads. Trang có thể yêu cầu đăng nhập, bị chặn tự động hoá, hoặc cấu trúc trang đã thay đổi.')
    }
    const [first, ...rest] = blocks
    const post = { ...first, author: first.author || (url.match(/\/@([^/?]+)/) || [])[1] || '' }
    return { post, replies: rest }
  } finally {
    await browser.close().catch(() => {})
  }
}

// ------- Tổng hợp ảnh thẻ Threads bằng HTML + Chromium screenshot -------

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmtCount = (n) => (n == null || !Number.isFinite(Number(n)) ? '' : Number(n).toLocaleString('vi-VN'))

function avatarHtml(dataUri, name, size) {
  if (dataUri) return `<img class="av" src="${dataUri}" style="width:${size}px;height:${size}px">`
  const initial = esc((String(name || '?').trim().charAt(0) || '?').toUpperCase())
  return `<div class="av av-ph" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px">${initial}</div>`
}

const svgIcon = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`
const ICONS = {
  heart: svgIcon('<path d="M12 21s-7.6-4.7-10.1-9.4C.3 8.5 2.2 5 5.6 5c2 0 3.4 1.1 4.4 2.5h4C15 6.1 16.4 5 18.4 5c3.4 0 5.3 3.5 3.7 6.6C19.6 16.3 12 21 12 21z"/>'),
  comment: svgIcon('<path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2.1-5.7A8.5 8.5 0 1 1 21 11.5z"/>'),
  repost: svgIcon('<path d="M17 2l3.5 3.5L17 9"/><path d="M3.5 13v-1.5a4 4 0 0 1 4-4H20"/><path d="M7 22l-3.5-3.5L7 15"/><path d="M20.5 11v1.5a4 4 0 0 1-4 4H4"/>'),
  share: svgIcon('<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4 20-7z"/>'),
}

const BASE_CSS = `*{margin:0;padding:0;box-sizing:border-box}
body{background:transparent;font-family:"Segoe UI",Arial,sans-serif}
.av{border-radius:50%;object-fit:cover;flex:0 0 auto}
.av-ph{background:#ddd;color:#666;display:flex;align-items:center;justify-content:center;font-weight:700}`

function commentBlock(person, avatarUri, nested) {
  if (!person) return ''
  const inner = `
    <div class="c-head">${avatarHtml(avatarUri, person.author, nested ? 62 : 76)}
      <div class="c-uname">${esc(person.author)}</div></div>
    <div class="c-text">${esc(person.text)}</div>
    <div class="c-meta"><span>${esc(person.timeText || '')}&nbsp;&nbsp;Reply</span>
      <span class="c-like">${ICONS.heart}<span>${fmtCount(person.likes)}</span></span></div>`
  return nested
    ? `<div class="nested">${inner}</div>`
    : `<div class="black">${inner}</div>`
}

export function buildCardStates(post, highlight) {
  const sentences = splitPostSentences(post.text)
  const fullText = sentences.join('\n')
  const states = []
  let acc = []
  sentences.forEach((s, i) => {
    acc = [...acc, s]
    states.push({ postText: acc.join('\n'), sentenceIndex: i })
  })
  const sentenceStateCount = states.length
  const { comment, reply, replyIsNested } = highlight || {}
  if (comment) {
    states.push({ postText: fullText, comment, showFooter: !reply })
  }
  if (comment && reply) {
    states.push(replyIsNested
      ? { postText: fullText, comment, reply, showFooter: true }
      : { postText: fullText, comment, extraComment: reply, showFooter: true })
  }
  return { sentences, states, sentenceStateCount }
}

export function cardHtml(state, post, avatars = {}) {
  const footer = state.showFooter ? `<div class="footer">
      <span>${ICONS.heart}<span>${fmtCount(post.likes)}</span></span>
      <span>${ICONS.comment}<span>${fmtCount(post.commentCount)}</span></span>
      <span>${ICONS.repost}<span>${fmtCount(post.repostCount)}</span></span>
      <span>${ICONS.share}<span>${fmtCount(post.shareCount)}</span></span>
    </div>` : ''
  const nested = state.reply ? commentBlock(state.reply, avatars.reply, true) : ''
  const extra = state.extraComment ? commentBlock(state.extraComment, avatars.extra, false) : ''
  const black = state.comment
    ? `<div class="black-wrap"><div class="black">
        <div class="c-head">${avatarHtml(avatars.comment, state.comment.author, 76)}
          <div class="c-uname">${esc(state.comment.author)}</div></div>
        <div class="c-text">${esc(state.comment.text)}</div>
        <div class="c-meta"><span>${esc(state.comment.timeText || '')}&nbsp;&nbsp;Reply</span>
          <span class="c-like">${ICONS.heart}<span>${fmtCount(state.comment.likes)}</span></span></div>
        ${nested}
      </div>${extra}</div>`
    : ''
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
#card{width:1000px;background:#fff;border-radius:28px;padding:38px 40px}
.head{display:flex;align-items:center;gap:18px}
.uname{font-size:40px;font-weight:700;color:#111}
.time{font-size:34px;color:#888;margin-left:14px}
.dots{margin-left:auto;color:#555;font-size:36px;letter-spacing:4px}
.post{font-size:38px;line-height:1.35;color:#111;margin-top:22px;white-space:pre-wrap}
.black-wrap{margin-top:26px}
.black{background:#000;border-radius:22px;padding:30px 34px}
.c-head{display:flex;align-items:center;gap:16px}
.c-uname{font-size:32px;font-weight:600;color:#9a9a9a}
.c-text{font-size:38px;font-weight:600;line-height:1.35;color:#fff;margin-top:14px;white-space:pre-wrap}
.c-meta{display:flex;justify-content:space-between;color:#777;font-size:30px;margin-top:16px}
.c-like{display:inline-flex;align-items:center;gap:8px}
.c-like svg,.footer svg{width:34px;height:34px}
.nested{margin:24px 0 0 64px}
.footer{display:flex;gap:56px;margin-top:28px;color:#222;font-size:32px;align-items:center}
.footer span{display:inline-flex;align-items:center;gap:10px}
</style></head><body>
<div id="card">
  <div class="head">${avatarHtml(avatars.post, post.author, 84)}
    <span class="uname">${esc(post.author)}</span><span class="time">${esc(post.timeText || '')}</span>
    <span class="dots">···</span></div>
  <div class="post">${esc(state.postText)}</div>
  ${black}${footer}
</div></body></html>`
}

export function sheetHtml(sheet) {
  const header = sheet.commentCount != null ? `${fmtCount(sheet.commentCount)} bình luận` : 'Bình luận'
  return `<!doctype html><html><head><meta charset="utf-8"><style>${BASE_CSS}
#sheet{width:1000px;background:#141414;border-radius:24px;padding:32px 36px}
.h{color:#fff;font-size:34px;font-weight:700;text-align:center;margin-bottom:24px}
.row{display:flex;gap:16px;align-items:flex-start}
.au{color:#e8e8e8;font-size:34px;font-weight:600}
.tx{color:#fff;font-size:38px;font-weight:600;margin-top:8px}
.meta{display:flex;justify-content:space-between;color:#777;font-size:30px;margin-top:14px}
.like{display:inline-flex;align-items:center;gap:8px}
.like svg{width:34px;height:34px}
</style></head><body>
<div id="sheet">
  <div class="h">${esc(header)}</div>
  <div class="row">${avatarHtml(sheet.avatarDataUri, sheet.commentAuthor, 76)}
    <div style="flex:1">
      <div class="au">${esc(sheet.commentAuthor || '')}</div>
      <div class="tx">${esc(sheet.commentText || '')}</div>
      <div class="meta"><span>Reply</span><span class="like">${ICONS.heart}<span>${fmtCount(sheet.commentLikes)}</span></span></div>
    </div></div>
</div></body></html>`
}

async function screenshotHtmlList(htmlList, selector) {
  const { chromium } = await import('playwright')
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 2200 } })
    const out = []
    for (const html of htmlList) {
      await page.setContent(html, { waitUntil: 'load' })
      await page.waitForTimeout(60)
      const el = page.locator(selector)
      out.push(await el.screenshot({ type: 'png' }))
    }
    return out
  } finally {
    await browser.close().catch(() => {})
  }
}

export function renderCardImages(states, post, avatars = {}) {
  return screenshotHtmlList(states.map((s) => cardHtml(s, post, avatars)), '#card')
}

export async function renderSheetImage(sheet) {
  const [buf] = await screenshotHtmlList([sheetHtml(sheet)], '#sheet')
  return buf
}

// Danh sách đơn vị đọc suy từ plan (fetch lưu plan vào params.threadsPlan).
export function buildSpeechUnits(plan) {
  const units = []
  const sentences = plan?.sentences || []
  sentences.forEach((s, i) => units.push({ key: `post-${i}`, kind: 'post', text: s, visual: { type: 'card', stateIndex: i } }))
  if (plan?.comment) units.push({ key: 'comment', kind: 'comment', text: plan.comment.text, visual: { type: 'card', stateIndex: plan.sentenceCount } })
  if (plan?.reply) units.push({ key: 'reply', kind: 'reply', text: plan.reply.text, visual: { type: 'card', stateIndex: plan.sentenceCount + 1 } })
  if (plan?.meme?.caption) units.push({ key: 'meme-caption', kind: 'meme', text: plan.meme.caption, visual: { type: 'meme' } })
  if (plan?.meme?.commentText) units.push({ key: 'meme-comment', kind: 'meme-comment', text: plan.meme.commentText, visual: { type: 'sheet' } })
  return units
}

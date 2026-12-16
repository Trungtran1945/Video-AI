// Repair dịch lại phải có hint theo đúng lỗi gate và được thử tối đa 2 lượt.
// Incident 2026-12-15: seg #112 trả nguyên tiếng Anh ("Pure Savage Brothers"),
// repair generic 1 lần lặp lại y lỗi cũ → unresolved. Test mock LLM:
// lượt 1 trả bản sai như cũ, lượt 2 (có hint) trả bản đúng → stage dùng bản đúng.
// Run: node backend/tests/repairTranslationHints.test.mjs
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vidai-repair-hints-'))
process.env.STORAGE_DIR = path.join(tmpRoot, 'storage')
process.env.SILENCE_PROVIDER_LOGS = 'true'

const { initSchema } = await import('../src/db/schema.js')
const { repairTranslationWithLlm } = await import('../src/pipeline/stages/dubTranslate.js')

await initSchema()

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

let prompts = []
let reply = () => ''
const fakeLlm = {
  id: 'gemini',
  apiKeyId: null,
  provider: {
    model: 'gemini-test',
    complete: async ({ prompt }) => {
      prompts.push(prompt)
      return { text: reply(prompts.length) }
    },
  },
}

async function repair(source, badTranslation) {
  prompts = []
  return repairTranslationWithLlm(fakeLlm, { source, badTranslation, prev: '', next: '', targetLanguage: 'vi', system: 'translate' }, { job: { id: null }, projectId: null, userId: null })
}

// A. Sai ngôn ngữ: lượt 2 có hint "phải bằng tiếng Việt" mới sửa được.
reply = (n) => (n === 1 ? 'Pure Savage Brothers' : 'Anh em hoang dã')
{
  const out = await repair('纯野人兄弟', 'Pure Savage Brothers')
  assert(out === 'Anh em hoang dã', `wrong-language repair uses 2nd attempt (got: ${out})`)
  assert(prompts.length === 2, `wrong-language repair called exactly 2 times (got ${prompts.length})`)
  assert(/LỖI CẦN TRÁNH/.test(prompts[1]) && /tiếng Việt/.test(prompts[1]), '2nd attempt carries wrong-language hint')
}

// B. Sai số: lượt 2 có hint giữ đúng con số.
reply = (n) => (n === 1 ? 'tôi có 9 quả táo' : 'tôi có 2 quả táo')
{
  const out = await repair('I have 2 apples', 'tôi có 9 quả táo')
  assert(out === 'tôi có 2 quả táo', `number repair uses 2nd attempt (got: ${out})`)
  assert(prompts.length === 2, `number repair called exactly 2 times (got ${prompts.length})`)
  assert(/Giữ đúng mọi con số/.test(prompts[1]), '2nd attempt carries number hint')
}

// C. Vẫn sai sau 2 lượt → null (không ghi bản sai, không lặp vô hạn).
reply = () => 'có 7 con mèo'
{
  const out = await repair('There are 4 cats', 'có 7 con mèo')
  assert(out === null, 'still-bad repair returns null')
  assert(prompts.length === 2, `still-bad repair bounded at 2 attempts (got ${prompts.length})`)
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)

// Render-time subtitle style resolution: explicit project style wins, otherwise
// the owner's current "Cài đặt chung" default applies. This is what makes an
// old project pick up a default set after it was created.
// Run: node backend/tests/subtitleStyleResolve.test.mjs
const { resolveProjectSubtitleStyle } = await import('../src/services/subtitleStyleService.js')
const { normalizeSubtitleStyle } = await import('../src/lib/subtitleStyle.js')

let failures = 0
const assert = (c, m) => { if (c) console.log('PASS:', m); else { failures++; console.error('FAIL:', m) } }

const globalStyle = normalizeSubtitleStyle({
  fontFamily: 'DejaVu Sans', fontSize: 30, fontColor: '#FFD400', backgroundColor: '#00FF00',
  box: { x: 0.1, y: 0.7, w: 0.7, h: 0.2 },
})

// 1. Explicit per-project style wins (no DB read needed).
{
  let asked = false
  const style = await resolveProjectSubtitleStyle('p1', {
    subtitleStyle: { fontColor: '#123456', backgroundColor: '#0000FF', box: { x: 0, y: 0.8, w: 1, h: 0.2 } },
  }, { queryOne: async () => { asked = true; return { default_subtitle_style: globalStyle } } })
  assert(!asked, 'explicit style skips the settings lookup')
  assert(style.fontColor === '#123456' && style.backgroundColor === '#0000FF', 'explicit project style wins')
}

// 2. Missing project style falls back to the owner's current default.
{
  const style = await resolveProjectSubtitleStyle('p2', {}, {
    queryOne: async (sql, params) => {
      assert(/settings/.test(sql) && params?.[0] === 'p2', 'settings lookup is scoped to the project owner')
      return { default_subtitle_style: globalStyle }
    },
  })
  assert(style.fontColor === '#FFD400' && style.backgroundColor === '#00FF00', 'old project inherits the current default')
  assert(style.box.h === 0.2, 'inherited box geometry is preserved')
}

// 3. No settings row / invalid style falls back to complete defaults.
{
  const style = await resolveProjectSubtitleStyle('p3', {}, { queryOne: async () => null })
  assert(style.fontFamily === 'Arial' && style.fontColor === '#FFFFFF', 'missing settings row yields usable defaults')
}

console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILURES`)
process.exit(failures === 0 ? 0 : 1)

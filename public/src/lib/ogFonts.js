import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The function runtime has no system fonts: librsvg drew every letter as an
// empty box. og-fonts/ (copied in by `includeFiles` in vercel.json) holds the
// TTFs the templates name, and fontconfig is pointed at them before sharp
// first draws text, which is why a template is imported only after this.
export function useBundledFonts() {
  const dir = join(tmpdir(), 'leszy-fontconfig')
  mkdirSync(dir, { recursive: true })
  const conf = join(dir, 'fonts.conf')
  const fonts = fileURLToPath(new URL('../../og-fonts/', import.meta.url))
  writeFileSync(conf, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><dir>${fonts}</dir><cachedir>${join(dir, 'cache')}</cachedir></fontconfig>
`)
  process.env.FONTCONFIG_FILE = conf
}

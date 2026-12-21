import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { OCCASION_STYLES } from '../../src/lib/giftVoucherArt.js'
import { GIFT_OCCASIONS } from '../../../supabase/functions/_shared/registration/giftVouchers.js'

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url))
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Width and height from the IHDR chunk, which always follows the 8-byte signature.
function pngSize(path) {
  const buf = readFileSync(PUBLIC_DIR + path.replace(/^\//, ''))
  assert.ok(buf.subarray(0, 8).equals(PNG_MAGIC), `${path} is not a PNG`)
  assert.equal(buf.toString('ascii', 12, 16), 'IHDR')
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)]
}

describe('OCCASION_STYLES', () => {
  it('has exactly the gift occasions', () => {
    assert.deepEqual(Object.keys(OCCASION_STYLES).sort(), [...GIFT_OCCASIONS].sort())
  })

  for (const occasion of GIFT_OCCASIONS) {
    it(`${occasion}: the background is a 1190×839 PNG and the stub logo a 300×300 PNG`, () => {
      const s = OCCASION_STYLES[occasion]
      assert.deepEqual(pngSize(s.bg), [1190, 839])
      assert.deepEqual(pngSize(s.stubLogo), [300, 300])
    })
  }
})

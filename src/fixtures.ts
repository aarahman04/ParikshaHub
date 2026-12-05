import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import type { Pool } from './model.js'

export function fixtureId(label: string) {
  const hex = createHash('sha256').update(label).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}
export const demoCandidate = fixtureId('demo/candidate/0')
export const districts = ['NANDIPUR', 'VELAGIRI', 'KAVERI'] as const
export const demoPools: Pool[] = districts.flatMap((district, index) =>
  [0, 1, 2, 3].map(capabilities => ({ id: `${district}-${capabilities}`,
    center: `${district}-CENTRE`, district, shift: index + 1, capabilities, capacity: capabilities ? 12 : 36 })))
export function fixturePhoto(tone: number) {
  const image = new PNG({ width: 96, height: 112 })
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const offset = (y * image.width + x) * 4
      const bust = (x - 48) ** 2 + (y - 39) ** 2 < 18 ** 2 || ((x - 48) / 37) ** 2 + ((y - 100) / 30) ** 2 < 1
      image.data.set(bust ? [tone, 86, 78, 255] : [219, 233, 224, 255], offset)
    }
  }
  return PNG.sync.write(image).toString('base64')
}

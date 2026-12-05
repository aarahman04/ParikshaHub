import { setTimeout as delay } from 'node:timers/promises'
import { createBucket, get, put } from './storage.js'

for (let attempt = 1; ; attempt++) {
  try {
    await createBucket()
    const marker = Buffer.from('pariksha-storage-ready')
    await put('system/ready.txt', marker, 'text/plain')
    if (!(await get('system/ready.txt')).equals(marker)) throw new Error('Object storage read check failed')
    console.log('Object bucket ready')
    break
  } catch (error) {
    if (attempt >= 30) throw error
    await delay(1000)
  }
}

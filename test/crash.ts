// Interrupts an upload at every single request, once before and once after Telegram received it, then continues as a new visit.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { Drive } from '../src/drive.ts'
import type { Source } from '../src/files.ts'
import { memoryLocal } from '../src/local.ts'
import { ROOT } from '../src/tree.ts'
import { Crash, FakeTelegram } from './fake.ts'

const password = 'correct horse battery'
export function crashEverywhere(answerLost: boolean) {
  test(answerLost ? 'request reached Telegram, answer lost' : 'request never sent', async () => {
    const data = randomBytes(11_000_000) // several parts, and Telegram's method for big files
    const want = createHash('sha256').update(data).digest('hex')
    const src = (): Source => ({ name: 'v.bin', mime: 'x/y', size: data.length, mtime: 1, read: async (o, n) => new Uint8Array(data.subarray(o, o + n)) })
    let points = 0
    for (let at = 1; ; at++) {
      const tg = new FakeTelegram(), disk = new Map<string, unknown>()
      ;(await Drive.create(tg.device(), memoryLocal(disk), password, 100_000)).drive.close()
      let n = 0, dead = false
      // Once crashed, this device never does anything again, exactly like a closed tab.
      const broken = tg.device((op, when) => {
        if (dead) throw new Crash()
        if (['part', 'commit', 'note'].includes(op) && when === (answerLost ? 'after' : 'before') && ++n === at) { dead = true; throw new Crash() }
      })
      const d1 = await Drive.open(broken, memoryLocal(disk), { password })
      const crashed = await d1.upload(src()).then(() => false, (e: Error) => { assert.ok(e instanceof Crash, e.message); return true })
      d1.close()
      const d2 = await Drive.open(tg.device(), memoryLocal(disk), { password })
      const r = await d2.upload(src())
      const list = d2.tree.list(ROOT)
      if (!crashed) { assert.equal(list.length, 2); break } // finished before the crash point, so every point has been tried
      points++
      const h = createHash('sha256')
      await d2.download(r.id, (b) => { h.update(b) })
      assert.equal(h.digest('hex'), want, `crash ${at}`)
      assert.equal(list.length, 1, `crash ${at}: exactly one entry`)
      assert.equal(tg.channels.files.length, 1, `crash ${at}: exactly one document`)
      assert.equal((await d2.unfinished()).length, 0)
      assert.deepEqual(tg.broken, [])
    }
    assert.ok(points > 20, `${points} crash points`)
  })
}

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FALLBACK_PRIZES, ago, boundsOf, describeLog, duration, effectivePrizes, fillOpacity, nextPayout, ordinal, pointsAttr, ranked, serverNow } from '../src/lib/territory'

test('bounds cover every polygon plus the margin', () => {
  const b = boundsOf([{ polygon: [[0, 0], [100, 0], [100, 50]] }, { polygon: [[-20, 10], [-20, 90], [0, 90]] }], 10)
  assert.deepEqual(b, { minX: -30, minZ: -10, width: 140, height: 110 })
  assert.equal(boundsOf([]).width, 200)
})

test('points attribute is x,z pairs', () => {
  assert.equal(pointsAttr([[1, 2], [3.5, -4]]), '1,2 3.5,-4')
})

test('duration matches the in-game popups', () => {
  assert.equal(duration(7_500_000), '2h 5m')
  assert.equal(duration((3 * 24 + 4) * 3_600_000), '3d 4h')
  assert.equal(duration(40_000), '40s')
  assert.equal(duration(-5), '0s')
})

test('ordinals', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd'])
})

test('held zones are more opaque than neutral ones, and the clock follows the server', () => {
  assert.ok(fillOpacity('held') > fillOpacity('neutral'))
  assert.equal(serverNow({ server_time: '2026-10-18T00:00:00Z' }, 1000, 3500), Date.parse('2026-10-18T00:00:02.500Z'))
})

test('next payout is the next :00 or :30 mark', () => {
  const t = (iso: string) => Date.parse(iso)
  assert.equal(nextPayout(t('2026-12-05T10:12:00Z')), t('2026-12-05T10:30:00Z'))
  assert.equal(nextPayout(t('2026-12-05T10:30:00Z')), t('2026-12-05T11:00:00Z'))
  assert.equal(nextPayout(t('2026-12-05T23:59:59Z')), t('2026-12-06T00:00:00Z'))
})

test('relative times', () => {
  assert.deepEqual([3_000, 30_000, 120_000, 3 * 3_600_000, 3 * 86_400_000, -5].map(ago), ['just now', '30s ago', '2m ago', '3h ago', '3d ago', 'just now'])
})

test('log lines', () => {
  const base = { at: '2026-12-05T10:00:00Z', color: null, other: null, zone: 'Harbour', guild: 'Bats' }
  assert.equal(describeLog({ ...base, kind: 'capture' }), 'Bats captured Harbour')
  assert.equal(describeLog({ ...base, kind: 'capture', other: 'Owls' }), 'Bats captured Harbour from Owls')
  assert.equal(describeLog({ ...base, kind: 'contest' }), 'Harbour is contested; Bats holds it')
  assert.equal(describeLog({ ...base, kind: 'decay' }), 'Harbour decayed - Bats left it unguarded')
  assert.equal(describeLog({ ...base, kind: 'payout', guild_points: 1500, guild_xp: 2000, zones: 1 }), 'Bats earned 1,500 guild points and 2,000 XP for 1 zone')
  assert.equal(describeLog({ ...base, kind: 'end', other: 'time' }), 'The event ended. Bats won (time)')
})

test('prizes fall back, standings rank with a bar share', () => {
  assert.equal(effectivePrizes([]), FALLBACK_PRIZES)
  assert.equal(effectivePrizes(undefined)[0].guild_points, 7500)
  const custom = [{ place: 1, guild_points: 1, guild_xp: 2 }]
  assert.equal(effectivePrizes(custom), custom)
  const r = ranked([
    { place: 2, guild: 'B', score: 50, color: '#0', zones: 1 },
    { place: 1, guild: 'A', score: 200, color: '#1', zones: 3 },
  ])
  assert.deepEqual(r.map((x) => [x.guild, x.share]), [['A', 1], ['B', 0.25]])
})

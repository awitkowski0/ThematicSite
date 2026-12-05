import { useEffect, useRef, useState } from 'react'

import {
  CONTESTED,
  LIVE_MAP_PATH,
  NEUTRAL,
  boundsOf,
  ago,
  describeLog,
  duration,
  effectivePrizes,
  fillOpacity,
  logKey,
  nextPayout,
  ordinal,
  pointsAttr,
  ranked,
  serverNow,
  useTerritory,
  type Territory,
  type TerritoryLogEntry,
  type TerritoryZone,
} from '../lib/territory'

const muted = 'text-sm text-neutral-500 dark:text-neutral-400'
const box = 'rounded-lg border border-neutral-200 p-4 dark:border-neutral-800'

function useTick() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const i = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(i)
  }, [])
  return now
}

const stateText = (z: TerritoryZone, now: number) => {
  switch (z.state) {
    case 'neutral':
      return 'Unclaimed'
    case 'contested':
      return 'Contested'
    case 'capturing':
      return `${z.holder ? `Held by ${z.holder}` : 'Unclaimed'}, being captured by ${z.capturing} (${Math.round(z.progress * 100)}%)`
    default:
      return `Held by ${z.holder}${z.held_since ? ` for ${duration(now - Date.parse(z.held_since))}` : ''}`
  }
}

export function ZoneMap({ zones, hover, onHover }: { zones: TerritoryZone[]; hover: string | null; onHover: (id: string | null) => void }) {
  const b = boundsOf(zones)
  const font = Math.max(b.width, b.height) / 70
  return (
    <svg
      viewBox={`${b.minX} ${b.minZ} ${b.width} ${b.height}`}
      className="w-full rounded-lg border border-neutral-200 bg-neutral-100 dark:border-neutral-800 dark:bg-neutral-900"
      role="img"
      aria-label="Map of the territory zones, coloured by the guild that holds each"
    >
      <defs>
        <pattern id="contested" width={font * 0.5} height={font * 0.5} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width={font * 0.25} height={font * 0.5} fill={CONTESTED} />
        </pattern>
      </defs>
      {zones.map((z) => {
        const stroke = z.state === 'capturing' && z.capturing_color ? z.capturing_color : z.state === 'contested' ? CONTESTED : z.color
        const active = hover === z.id
        return (
          <g key={z.id} onMouseEnter={() => onHover(z.id)} onMouseLeave={() => onHover(null)}>
            <polygon
              points={pointsAttr(z.polygon)}
              fill={z.state === 'neutral' ? NEUTRAL : z.color}
              fillOpacity={fillOpacity(z.state)}
              stroke={stroke}
              strokeWidth={(z.state === 'capturing' || z.state === 'contested' ? 2.2 : 1.2) * (active ? 1.6 : 1) * (font / 8)}
              strokeDasharray={z.state === 'capturing' ? `${font / 2} ${font / 3}` : undefined}
              strokeLinejoin="round"
            />
            {z.state === 'contested' && <polygon points={pointsAttr(z.polygon)} fill="url(#contested)" fillOpacity={0.5} pointerEvents="none" />}
            <text
              x={z.centre[0]}
              y={z.centre[1]}
              textAnchor="middle"
              fontSize={font}
              fontWeight={600}
              className="pointer-events-none fill-neutral-900 dark:fill-neutral-100"
              style={{ paintOrder: 'stroke', stroke: 'rgba(128,128,128,0.35)', strokeWidth: font / 6 }}
            >
              {z.name}
            </text>
            <text x={z.centre[0]} y={z.centre[1] + font * 1.15} textAnchor="middle" fontSize={font * 0.8} className="pointer-events-none fill-neutral-700 dark:fill-neutral-300">
              {z.state === 'contested' ? 'contested' : (z.holder ?? '')}
            </text>
            <title>{`${z.name}: ${z.holder ?? 'unclaimed'}`}</title>
          </g>
        )
      })}
    </svg>
  )
}

const ROW_H = 64
const ROW_GAP = 8
const clock2 = (n: number) => (n >= 0 ? duration(n) : '0s')

const KIND_ICON: Record<TerritoryLogEntry['kind'], string> = { capture: '⚔️', contest: '🔥', decay: '💤', payout: '💰', start: '🚩', end: '🏆' }

const css = `
@keyframes tl-in { from { opacity: 0; transform: translateY(-8px) scale(.98); background-color: rgba(250,204,21,.25) } to { opacity: 1; transform: none } }
.tl-new { animation: tl-in .7s ease-out }
@keyframes tl-pulse { 0%,100% { opacity: 1 } 50% { opacity: .35 } }
.tl-live { animation: tl-pulse 1.6s ease-in-out infinite }
@keyframes tl-cap { to { stroke-dashoffset: -40 } }
@media (prefers-reduced-motion: reduce) { .tl-new, .tl-live { animation: none } .tl-row { transition: none !important } }
`

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className={`${box} py-3`}>
      <div className="text-xs uppercase tracking-wide text-neutral-500 dark:text-neutral-400">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {sub && <div className={muted}>{sub}</div>}
    </div>
  )
}

function Header({ data, now, age, stale }: { data: Territory; now: number; age: number; stale: boolean }) {
  const running = data.status === 'running'
  const end = Date.parse(data.ends_at)
  const payout = nextPayout(now)
  const badge = running ? (
    <span className="inline-flex items-center gap-2 rounded-full bg-emerald-500/15 px-3 py-1 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
      <span className={`h-2 w-2 rounded-full ${stale ? 'bg-amber-500' : 'bg-emerald-500 tl-live'}`} />
      {stale ? 'STALE' : 'LIVE'}
    </span>
  ) : (
    <span className="inline-flex items-center rounded-full bg-neutral-500/15 px-3 py-1 text-sm font-semibold text-neutral-500">
      {data.status === 'ended' ? 'ENDED' : data.status === 'offline' ? 'OFFLINE' : 'NO EVENT'}
    </span>
  )
  const updated = <span className={muted}>Updated {age < 3000 ? 'just now' : `${ago(age)}`}</span>
  if (running) {
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          {badge}
          {updated}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Stat label="Next payout" value={clock2(payout - now)} sub="Zones held at :00 and :30 score" />
          <Stat label="Season ends" value={end > now ? duration(end - now) : 'Ending now'} sub="The final ranking wins the prizes" />
        </div>
        <p className={muted}>Zones decay to neutral after 30 minutes unguarded, so keep someone on what you hold.</p>
      </div>
    )
  }
  const start = Date.parse(data.starts_at)
  const text =
    data.status === 'ended'
      ? "This week's event has ended. Final standings below; the next one starts on Sunday."
      : data.status === 'offline'
        ? 'The event server is not reporting right now. This page keeps retrying.'
        : start > now
          ? `The next event starts in ${duration(start - now)}.`
          : 'No event is running right now.'
  return (
    <div className="flex flex-wrap items-center gap-3">
      {badge}
      <span className={muted}>{text}</span>
      {updated}
    </div>
  )
}

function Leaderboard({ data }: { data: Territory }) {
  const rows = ranked(data.standings)
  const prizes = effectivePrizes(data.prizes)
  if (rows.length === 0) return <p className={`mt-2 ${muted}`}>No guild has scored yet. Hold a zone at a payout to score.</p>
  const held = (g: string) => data.zones.filter((z) => z.holder === g)
  return (
    <ol className="relative mt-3" style={{ height: rows.length * (ROW_H + ROW_GAP) - ROW_GAP }}>
      {rows.map((s, i) => {
        const prize = prizes.find((p) => p.place === s.place)
        const zs = held(s.guild)
        return (
          <li
            key={s.guild}
            className={`tl-row ${box} absolute inset-x-0 flex items-center gap-3 overflow-hidden py-0 transition-transform duration-700 ease-in-out`}
            style={{ height: ROW_H, transform: `translateY(${i * (ROW_H + ROW_GAP)}px)`, borderLeft: `4px solid ${s.color}` }}
          >
            <span className="w-7 shrink-0 text-center text-lg font-bold tabular-nums">{s.place <= 3 ? ['🥇', '🥈', '🥉'][s.place - 1] : s.place}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate font-medium">{s.guild}</span>
                <span className="shrink-0 text-sm tabular-nums">
                  <b>{s.score.toLocaleString('en-US')}</b> <span className="text-neutral-500">pts</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.max(2, s.share * 100)}%`, background: s.color }} />
              </div>
              <div className="mt-1 flex items-center gap-1 text-xs text-neutral-500 dark:text-neutral-400">
                {zs.slice(0, 8).map((z) => (
                  <span key={z.id} title={z.name} className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />
                ))}
                <span className="ml-1 truncate">
                  {s.zones} {s.zones === 1 ? 'zone' : 'zones'}
                  {prize ? ` · wins ${prize.guild_points.toLocaleString('en-US')} GP + ${prize.guild_xp.toLocaleString('en-US')} XP` : ''}
                </span>
              </div>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

function ZoneCards({ zones, hover, onHover, now }: { zones: TerritoryZone[]; hover: string | null; onHover: (id: string | null) => void; now: number }) {
  return (
    <ul className="mt-3 grid gap-2 sm:grid-cols-2">
      {zones.map((z) => {
        const colour = z.state === 'neutral' ? NEUTRAL : z.color
        return (
          <li
            key={z.id}
            className={`${box} py-2 ${hover === z.id ? 'ring-2 ring-neutral-400 dark:ring-neutral-600' : ''}`}
            style={{ borderTop: `3px solid ${z.state === 'contested' ? CONTESTED : colour}` }}
            onMouseEnter={() => onHover(z.id)}
            onMouseLeave={() => onHover(null)}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium">{z.name}</span>
              {z.state === 'contested' && <span className="shrink-0 rounded bg-red-500/15 px-1.5 text-xs font-semibold text-red-500">CONTESTED</span>}
            </div>
            <p className="text-sm text-neutral-500 dark:text-neutral-400">{stateText(z, now)}</p>
            {z.state === 'capturing' && (
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.round(z.progress * 100)}%`, background: z.capturing_color ?? colour }} />
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

function EventLog({ log, now }: { log: TerritoryLogEntry[] | undefined; now: number }) {
  const seen = useRef<Set<string> | null>(null)
  const entries = log ?? []
  // The first render shows everything quietly; anything that appears afterwards animates in.
  const fresh = new Set<string>()
  if (seen.current) for (const e of entries) if (!seen.current.has(logKey(e))) fresh.add(logKey(e))
  useEffect(() => {
    seen.current = new Set(entries.map(logKey))
  })
  return (
    <section>
      <h2 className="text-xl font-semibold">Event log</h2>
      {entries.length === 0 ? (
        <p className={`mt-2 ${muted}`}>{log ? 'Nothing has happened yet. Captures, contests and payouts will show up here as they happen.' : 'The event log is not available yet.'}</p>
      ) : (
        <ul className="mt-3 max-h-[32rem] space-y-1.5 overflow-y-auto pr-1">
          {entries.map((e) => (
            <li
              key={logKey(e)}
              className={`${fresh.has(logKey(e)) ? 'tl-new ' : ''}flex items-start gap-2 rounded-md border border-neutral-200 py-1.5 pl-2 pr-3 text-sm dark:border-neutral-800`}
              style={{ borderLeft: `4px solid ${e.color ?? NEUTRAL}` }}
            >
              <span aria-hidden className="w-5 shrink-0 text-center">
                {KIND_ICON[e.kind] ?? '•'}
              </span>
              <span className="min-w-0 flex-1 break-words">{describeLog(e)}</span>
              <span className="shrink-0 text-xs tabular-nums text-neutral-500 dark:text-neutral-400" title={new Date(e.at).toLocaleString()}>
                {ago(now - Date.parse(e.at))}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function Territories() {
  const { data, error, loading, fetchedAt } = useTerritory()
  const now = useTick()
  const [hover, setHover] = useState<string | null>(null)
  const [embed, setEmbed] = useState(false)

  if (!data) {
    if (loading) return <p className={muted}>Loading…</p>
    return <p className={`${box} ${muted}`}>The territory event is not reachable right now. This page retries every few seconds.</p>
  }
  const clock = serverNow(data, fetchedAt, now)
  const age = now - fetchedAt
  const stale = !!error || age > 45_000

  return (
    <div className="space-y-8">
      <style>{css}</style>
      {error && <p className={muted}>Could not refresh just now. Showing the last update.</p>}
      <Header data={data} now={clock} age={age} stale={stale} />

      <div className="grid gap-8 lg:grid-cols-2">
        <section>
          <h2 className="text-xl font-semibold">Leaderboard</h2>
          <Leaderboard data={data} />
        </section>
        <EventLog log={data.log} now={clock} />
      </div>

      <section>
        <ZoneMap zones={data.zones} hover={hover} onHover={setHover} />
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <a href={LIVE_MAP_PATH} target="_blank" rel="noreferrer" className="tb-button px-3 py-1.5 text-sm">
            Open the live 3D map
          </a>
          <button type="button" onClick={() => setEmbed((e) => !e)} className="text-sm text-blue-600 hover:underline dark:text-blue-400">
            {embed ? 'Hide the 3D map' : 'Show the 3D map here'}
          </button>
          <span className={muted}>Turn on "Territories" in the map's marker list.</span>
        </div>
        {embed && <iframe title="Live 3D map of Gotham" src={LIVE_MAP_PATH} className="mt-3 h-[34rem] w-full rounded-lg border border-neutral-200 dark:border-neutral-800" loading="lazy" />}
      </section>

      <section>
        <h2 className="text-xl font-semibold">Zones</h2>
        <ZoneCards zones={data.zones} hover={hover} onHover={setHover} now={clock} />
      </section>

      <section>
        <h2 className="text-xl font-semibold">Prizes</h2>
        <ul className="mt-3 space-y-1 text-sm">
          {effectivePrizes(data.prizes).map((p) => (
            <li key={p.place}>
              <b>{ordinal(p.place)}</b>: {p.guild_points.toLocaleString('en-US')} guild points and {p.guild_xp.toLocaleString('en-US')} XP
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

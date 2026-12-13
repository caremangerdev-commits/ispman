'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

import { pictureFor, type RouterPicture } from '@/lib/network/router-pictures'

import type { RouterPort } from '@/lib/routeros/api'

/**
 * A MikroTik router drawn as its front panel, every port lit by what is
 * plugged into it right now — the router's answer to the OLT drawing.
 *
 * THE LAYOUT IS THE REAL BOX'S. Each model ISPMan's tenants run has its own
 * layout below, taken from MikroTik's product pages: the RB5009 is a USB port,
 * eight RJ45s (the first one 2.5G) and an SFP+ cage; the RB4011 is two banks
 * of five and an SFP+; the CCR1036-8G-2S+ is its LCD, eight RJ45s and two
 * SFP+ cages. A model with no layout here is drawn from the ports it reports,
 * in the order it reports them, so a new box still shows something true.
 *
 * Green is link up, unlit is nothing plugged in (or the far end is off), "off"
 * is a port switched off in RouterOS. The port the router reaches the internet
 * through is marked, because that is the first one anyone asks about.
 */

type Item =
  | { kind: 'rj45' | 'sfp'; port: string; note?: string }
  | { kind: 'usb' | 'lcd' | 'console' }

type Layout = { name: string; finish: 'alu' | 'black' | 'steel'; groups: Item[][] }

const ether = (from: number, to: number, notes: Record<number, string> = {}): Item[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ kind: 'rj45' as const, port: 'ether' + (from + i), note: notes[from + i] }))

const LAYOUTS: { match: RegExp; layout: Layout }[] = [
  {
    match: /^RB5009/i,
    layout: {
      name: 'RB5009',
      finish: 'alu',
      groups: [[{ kind: 'usb' }], ether(1, 8, { 1: '2.5G' }), [{ kind: 'sfp', port: 'sfp-sfpplus1', note: 'SFP+' }]],
    },
  },
  {
    match: /^RB4011/i,
    layout: {
      name: 'RB4011',
      finish: 'black',
      groups: [ether(1, 5), ether(6, 10, { 10: 'PoE out' }), [{ kind: 'sfp', port: 'sfp-sfpplus1', note: 'SFP+' }]],
    },
  },
  {
    match: /^CCR1036-8G-2S\+/i,
    layout: {
      name: 'CCR1036',
      finish: 'steel',
      groups: [
        [{ kind: 'lcd' }],
        ether(1, 4),
        ether(5, 8),
        [
          { kind: 'sfp', port: 'sfp-sfpplus1', note: 'SFP+' },
          { kind: 'sfp', port: 'sfp-sfpplus2', note: 'SFP+' },
        ],
        [{ kind: 'console' }, { kind: 'usb' }],
      ],
    },
  },
]

/** A model ISPMan has no layout for: its own ports, copper then fibre. */
function fromPorts(board: string | null, ports: RouterPort[]): Layout {
  const copper = ports.filter((p) => !/^(sfp|qsfp)/i.test(p.defaultName))
  const fibre = ports.filter((p) => /^(sfp|qsfp)/i.test(p.defaultName))
  return {
    name: board ?? 'Router',
    finish: 'black',
    groups: [
      copper.map((p) => ({ kind: 'rj45' as const, port: p.defaultName })),
      fibre.map((p) => ({ kind: 'sfp' as const, port: p.defaultName })),
    ].filter((g) => g.length > 0),
  }
}

export function layoutFor(board: string | null, ports: RouterPort[]): { layout: Layout; known: boolean } {
  const hit = board ? LAYOUTS.find((l) => l.match.test(board)) : undefined
  if (!hit) return { layout: fromPorts(board, ports), known: false }
  // A port the router has that the drawing does not (a combo port, an add-on
  // card) is added at the end rather than left off.
  const drawn = new Set(hit.layout.groups.flat().flatMap((i) => ('port' in i ? [i.port] : [])))
  const extra = ports.filter((p) => !drawn.has(p.defaultName))
  const groups = extra.length
    ? [...hit.layout.groups, extra.map((p) => ({ kind: (/^sfp/i.test(p.defaultName) ? 'sfp' : 'rj45') as 'sfp' | 'rj45', port: p.defaultName }))]
    : hit.layout.groups
  return { layout: { ...hit.layout, groups }, known: true }
}

const FINISH: Record<Layout['finish'], string> = {
  alu: 'bg-[linear-gradient(180deg,#5b6068_0%,#464b52_50%,#373b41_100%)]',
  black: 'bg-[linear-gradient(180deg,#2c2f34_0%,#202327_55%,#191b1e_100%)]',
  steel: 'bg-[linear-gradient(180deg,#9ea4ac_0%,#868c94_50%,#71777f_100%)]',
}

type State = 'up' | 'down' | 'off' | 'missing'

function stateOf(p: RouterPort | undefined): State {
  if (!p) return 'missing'
  if (p.disabled) return 'off'
  return p.running ? 'up' : 'down'
}

const shortLabel = (defaultName: string) => {
  const sfp = /^sfp-?sfpplus(\d+)$/i.exec(defaultName) ?? /^sfp(\d+)$/i.exec(defaultName)
  if (sfp) return 'SFP' + sfp[1]
  const e = /^ether(\d+)$/i.exec(defaultName)
  return e ? e[1] : defaultName
}

function describe(p: RouterPort | undefined, item: { port: string; note?: string }, uplink: boolean): string {
  const s = stateOf(p)
  const what =
    s === 'up' ? 'link up' : s === 'down' ? 'no link' : s === 'off' ? 'switched off' : 'not reported by the router'
  const named = p && p.name !== p.defaultName ? ' "' + p.name + '"' : ''
  return (
    item.port + named + (item.note ? ' (' + item.note + ')' : '') + ': ' + what +
    (uplink ? ', internet connection' : '') + (p?.comment ? ' — ' + p.comment : '')
  )
}

function Jack({
  item, port, uplink, selected, onPick,
}: {
  item: { kind: 'rj45' | 'sfp'; port: string; note?: string }
  port: RouterPort | undefined
  uplink: boolean
  selected: boolean
  onPick: () => void
}) {
  const s = stateOf(port)
  const said = describe(port, item, uplink)
  const link =
    s === 'up' ? 'bg-[#34d058] shadow-[0_0_5px_rgba(52,208,88,0.9)]' : s === 'off' ? 'bg-[#5b4a2e]' : 'bg-[#33373d]'
  return (
    <button
      type="button"
      onClick={onPick}
      title={said}
      aria-label={said}
      aria-pressed={selected}
      className={
        'flex w-9 flex-col items-center gap-1 rounded-md px-0.5 pb-1 pt-1.5 outline-none transition ' +
        'focus-visible:ring-2 focus-visible:ring-[#60a5fa] ' +
        (selected ? 'bg-[#3b82f6]/25 ring-1 ring-[#60a5fa]' : 'hover:bg-white/5')
      }
    >
      <span className={'h-3 text-[7px] font-bold leading-3 tracking-wide ' + (uplink ? 'text-[#93c5fd]' : 'text-transparent')}>
        WAN
      </span>
      {item.kind === 'rj45' ? (
        <span aria-hidden="true" className="relative flex h-[22px] w-7 items-end justify-center rounded-[2px] bg-[#0b0d10] ring-1 ring-[#6b727c]">
          <span className={'absolute left-[2px] top-[2px] block h-[4px] w-[6px] rounded-[1px] ' + link} />
          <span className="absolute right-[2px] top-[2px] block h-[4px] w-[6px] rounded-[1px] bg-[#33373d]" />
          <span className="mb-[3px] block h-[7px] w-3.5 rounded-[1px] bg-[#1e2227] shadow-[inset_0_1px_1px_rgba(0,0,0,0.9)]" />
        </span>
      ) : (
        <span className="flex flex-col items-center gap-1">
          <span aria-hidden="true" className={'block h-1.5 w-1.5 rounded-full ' + link} />
          <span
            aria-hidden="true"
            className="flex h-[15px] w-7 items-center justify-center rounded-[3px] bg-gradient-to-b from-[#c9ced5] to-[#7f868f] p-[2px]"
          >
            <span className="h-full w-full rounded-[2px] bg-[#0b0d10] shadow-[inset_0_2px_3px_rgba(0,0,0,0.9)]" />
          </span>
        </span>
      )}
      <span className="text-[9px] font-semibold leading-none text-[#e3e6ea]">{shortLabel(item.port)}</span>
      <span className={'h-2.5 text-[7px] leading-none ' + (s === 'off' ? 'text-[#f5b83d]' : 'text-[#9aa1ab]')}>
        {s === 'off' ? 'off' : item.note ?? ''}
      </span>
    </button>
  )
}

function Fixed({ kind }: { kind: 'usb' | 'lcd' | 'console' }): ReactNode {
  if (kind === 'lcd') {
    return (
      <span title="Touchscreen LCD" className="mx-1 flex h-[46px] w-[58px] items-center justify-center rounded-[3px] bg-[#0d1a26] ring-1 ring-black/60 shadow-[inset_0_0_6px_rgba(0,0,0,0.9)]">
        <span className="text-[7px] font-semibold tracking-wide text-[#3f6f99]">LCD</span>
      </span>
    )
  }
  if (kind === 'usb') {
    return (
      <span title="USB" className="flex w-9 flex-col items-center gap-1 pt-[18px]">
        <span aria-hidden="true" className="flex h-[9px] w-6 items-start justify-center rounded-[1px] bg-[#0b0d10] ring-1 ring-[#8d949e]">
          <span className="mt-[2px] block h-[3px] w-4 bg-[#2563eb]" />
        </span>
        <span className="text-[8px] font-semibold leading-none text-[#9aa1ab]">USB</span>
      </span>
    )
  }
  return (
    <span title="Serial console" className="flex w-9 flex-col items-center gap-1 pt-[18px]">
      <span aria-hidden="true" className="flex h-[22px] w-7 items-end justify-center rounded-[2px] bg-[#0b0d10] ring-1 ring-[#5d636c]">
        <span className="mb-[3px] block h-[7px] w-3.5 rounded-[1px] bg-[#1e2227]" />
      </span>
      <span className="text-[8px] font-semibold leading-none text-[#9aa1ab]">CON</span>
    </span>
  )
}

/** Drawn from the router's own ports, for a model with no picture. */
function DrawnPanel({
  board, ports, uplinks,
}: {
  board: string | null
  ports: RouterPort[]
  uplinks: string[]
}) {
  const [picked, setPicked] = useState<string | null>(null)
  // The whole faceplate is shrunk to the card's width instead of scrolling,
  // like a photo would be: a router is read at a glance or not at all.
  const box = useRef<HTMLDivElement>(null)
  const plate = useRef<HTMLDivElement>(null)
  const [fit, setFit] = useState({ scale: 1, height: 0 })
  useLayoutEffect(() => {
    const outer = box.current
    const inner = plate.current
    if (!outer || !inner) return
    const measure = () => {
      const scale = Math.min(1, outer.clientWidth / Math.max(1, inner.scrollWidth))
      setFit({ scale, height: inner.offsetHeight * scale })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(outer)
    return () => ro.disconnect()
  }, [ports.length, board])
  if (!ports.length) return null
  const { layout, known } = layoutFor(board, ports)
  const byDefault = new Map(ports.map((p) => [p.defaultName, p]))
  const isUplink = (p: RouterPort | undefined) => Boolean(p && (uplinks.includes(p.name) || uplinks.includes(p.defaultName)))
  const up = ports.filter((p) => p.running && !p.disabled).length
  const pickedPort = picked ? byDefault.get(picked) : undefined
  const pickedItem = picked
    ? (layout.groups.flat().find((i) => 'port' in i && i.port === picked) as { port: string; note?: string } | undefined)
    : undefined

  return (
    <div>
      <div ref={box} className="w-full overflow-hidden" style={{ height: fit.height || undefined }}>
        <div
          ref={plate}
          style={{ transform: 'scale(' + fit.scale + ')', transformOrigin: 'top left', width: 'max-content' }}
          className={
            'inline-flex items-center gap-3 rounded-md border border-black/70 px-3 py-2 ' +
            'shadow-[inset_0_1px_0_rgba(255,255,255,0.15),0_2px_6px_rgba(0,0,0,0.35)] ' + FINISH[layout.finish]
          }
        >
          <span className="flex shrink-0 flex-col gap-1 pr-1">
            <span className="text-[10px] font-bold text-[#f1f3f5]">{board ?? layout.name}</span>
            <span className="flex items-center gap-1 text-[7px] text-[#c3c8ce]">
              <span aria-hidden="true" className="block h-1.5 w-1.5 rounded-full bg-[#3b82f6] shadow-[0_0_4px_rgba(59,130,246,0.9)]" />
              PWR
            </span>
          </span>
          {layout.groups.map((group, gi) => (
            <span key={gi} className="flex items-end rounded-[3px] bg-black/15 px-0.5">
              {group.map((item, ii) =>
                item.kind === 'rj45' || item.kind === 'sfp' ? (
                  <Jack
                    key={item.port}
                    item={item}
                    port={byDefault.get(item.port)}
                    uplink={isUplink(byDefault.get(item.port))}
                    selected={picked === item.port}
                    onPick={() => setPicked(picked === item.port ? null : item.port)}
                  />
                ) : (
                  <Fixed key={item.kind + ii} kind={item.kind} />
                )
              )}
            </span>
          ))}
        </div>
      </div>
      <p className="mt-1 text-[11px] text-gray-400">
        {pickedItem
          ? describe(pickedPort, pickedItem, isUplink(pickedPort))
          : up + ' of ' + ports.length + ' ports connected. Tap a port for its name and state.'}
        {known ? '' : ' Drawn from the ports this router reports.'}
      </p>
    </div>
  )
}

/**
 * The picture's own ids (its gradients) made unique to this copy, so two
 * routers on one page do not borrow each other's colours; its fixed size taken
 * off so it fills the card's width; and two looks added: the internet port and
 * the port that was tapped.
 */
function preparePicture(svg: string, prefix: string): string {
  let out = svg
  const ids = [...new Set([...svg.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).filter((id) => !id.startsWith('port-')))]
  for (const id of ids) {
    out = out.split('id="' + id + '"').join('id="' + prefix + id + '"').split('url(#' + id + ')').join('url(#' + prefix + id + ')')
  }
  out = out.replace(/<svg([^>]*?)\swidth="[^"]*"/, '<svg$1').replace(/<svg([^>]*?)\sheight="[^"]*"/, '<svg$1')
  return out.replace(
    '</style>',
    '.network-port[data-uplink="1"] .port-outline{stroke:#60a5fa;stroke-width:3}' +
      '.network-port[data-picked="1"] .port-outline{stroke:#38a8ff;stroke-width:4}</style>'
  )
}

function PicturePanel({
  picture, ports, uplinks, onMissing,
}: {
  picture: RouterPicture
  ports: RouterPort[]
  uplinks: string[]
  onMissing: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const prefix = 'rp' + useId().replace(/[^a-zA-Z0-9]/g, '') + '-'
  const [svg, setSvg] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    fetch('/routers/' + picture.id + '.svg')
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((text) => {
        if (live) setSvg(preparePicture(text, prefix))
      })
      .catch(() => {
        if (live) onMissing()
      })
    return () => {
      live = false
    }
  }, [picture.id, prefix, onMissing])

  const byDefault = new Map(ports.map((p) => [p.defaultName, p]))
  const isUplink = (p: RouterPort | undefined) => Boolean(p && (uplinks.includes(p.name) || uplinks.includes(p.defaultName)))

  // Light each port from what the router said, after the picture is in.
  useEffect(() => {
    const root = box.current
    if (!root || !svg) return
    for (const node of root.querySelectorAll<SVGGElement>('[data-interface]')) {
      const name = node.dataset.interface ?? ''
      const port = byDefault.get(name)
      const s = stateOf(port)
      node.dataset.state = s === 'up' ? 'up' : s === 'down' ? 'down' : s === 'off' ? 'disabled' : 'unknown'
      node.dataset.uplink = isUplink(port) ? '1' : '0'
      node.dataset.picked = picked === name ? '1' : '0'
      node.setAttribute('tabindex', '0')
      node.setAttribute('role', 'button')
      node.setAttribute('aria-label', describe(port, { port: name }, isUplink(port)))
    }
  })

  const pick = (target: EventTarget | null) => {
    const node = (target as Element | null)?.closest?.('[data-interface]') as SVGGElement | null
    const name = node?.dataset.interface
    if (name) setPicked(picked === name ? null : name)
  }

  const drawn = new Set(picture.ports)
  const extra = ports.filter((p) => !drawn.has(p.defaultName) && !/^(bridge|vlan|wg|lo)/i.test(p.defaultName))
  const up = ports.filter((p) => p.running && !p.disabled).length
  const pickedPort = picked ? byDefault.get(picked) : undefined
  const internet = ports.filter((p) => isUplink(p)).map((p) => p.defaultName + (p.name !== p.defaultName ? ' "' + p.name + '"' : ''))

  return (
    <div>
      <div
        ref={box}
        className="w-full [&>svg]:block [&>svg]:h-auto [&>svg]:w-full"
        style={{ minHeight: svg ? undefined : 60 }}
        onClick={(e) => pick(e.target)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            pick(e.target)
          }
        }}
        dangerouslySetInnerHTML={svg ? { __html: svg } : undefined}
      />
      <p className="mt-1 text-[11px] text-gray-400">
        {picked
          ? describe(pickedPort, { port: picked }, isUplink(pickedPort))
          : up + ' of ' + ports.length + ' ports connected. Tap a port for its name and state.' +
            (internet.length ? ' Internet comes in on ' + internet.join(', ') + ' (blue outline).' : '')}
        {extra.length ? ' Not on the picture: ' + extra.map((p) => p.defaultName + (p.running ? ' (up)' : '')).join(', ') + '.' : ''}
      </p>
    </div>
  )
}

/**
 * The router's front panel: its picture when ISPMan has one for the model,
 * otherwise drawn from the ports it reports.
 */
export function RouterFrontPanel({
  board, ports, uplinks,
}: {
  board: string | null
  ports: RouterPort[]
  uplinks: string[]
}) {
  const picture = pictureFor(board)
  const [missing, setMissing] = useState(false)
  const onMissing = useCallback(() => setMissing(true), [])
  if (!ports.length) return null
  if (picture && !missing) {
    return <PicturePanel picture={picture} ports={ports} uplinks={uplinks} onMissing={onMissing} />
  }
  return <DrawnPanel board={board} ports={ports} uplinks={uplinks} />
}

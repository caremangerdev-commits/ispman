'use client'

import '@xyflow/react/dist/style.css'

import {
  Background, BackgroundVariant, ControlButton, Controls, Handle, MiniMap, Position, ReactFlow, ReactFlowProvider,
  useNodesState, useReactFlow, useViewportStore,
  type Connection, type Edge, type Node, type NodeProps,
} from '@xyflow/react'
import ELK from 'elkjs/lib/elk.bundled.js'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react'

import {
  confirmConnection, connectEquipment, disconnectLink, keepConnection, resetMapPositions, saveMapPositions,
  type DiscoveryResult,
} from '@/app/actions/discovery'
import { EquipmentPanel } from '@/components/network/EquipmentPanel'
import type { MapEdge, MapNode, NetworkMapData } from '@/lib/network/map-data'

/**
 * THE OVERVIEW MAP (network upgrade phase 4, revised to ChatGPT's review of
 * 23 Dec 2026). A tool to see and correct how the network is connected — not
 * to configure it.
 *
 * The equipment is the focus: large nodes with the hardware picture, three
 * levels of detail by zoom (semantic zoom). Lines only where a connection is
 * on record — rounded right-angle lines, no arrowheads: solid confirmed,
 * dashed possible, amber needs review, dotted blue for how ISPMan reaches
 * equipment. Line colour never follows equipment health. Moving equipment or
 * drawing connections only in Edit map, so looking never changes anything.
 */

const NODE_W = 216
const NODE_H = 150
const elk = new ELK()

const STATUS: Record<MapNode['status'], { label: string; dot: string; text: string }> = {
  online: { label: 'Online', dot: 'bg-emerald-400', text: 'text-emerald-300' },
  offline: { label: 'Offline', dot: 'bg-red-400', text: 'text-red-300' },
  unchecked: { label: 'Not checked', dot: 'bg-gray-400', text: 'text-gray-300' },
  setup: { label: 'Setup required', dot: 'bg-amber-400', text: 'text-amber-300' },
}

const KIND_LABEL: Record<string, string> = {
  router: 'Router', olt: 'OLT', switch: 'Switch', ap: 'Access point', cpe: 'Customer radio', backhaul: 'Backhaul',
  onu: 'ONU', other: 'Equipment', server: 'Server',
}
/** Equipment drawn as a wide front panel rather than a square picture. */
const WIDE = new Set(['router', 'olt', 'switch', 'server'])

const TASK_LABEL: Record<string, string> = {
  unreachable: 'Equipment not answering', review_connection: 'Connection changes', duplicate: 'Possible duplicates',
  connect_router: 'Routers to connect', add_login: 'Add login details', confirm_connection: 'Confirm connections',
  identify: 'Identify equipment', assign_site: 'Assign sites',
}
const TASK_ORDER = ['unreachable', 'review_connection', 'duplicate', 'connect_router', 'add_login', 'confirm_connection', 'identify', 'assign_site']

/** 0 far (name and status only), 1 normal, 2 close (address, site, port names). */
const zoomLevel = (z: number) => (z < 0.5 ? 0 : z < 1.3 ? 1 : 2)

type EquipData = MapNode & { dim: boolean; canConnect: boolean }

function EquipNode({ data, selected }: NodeProps<Node<EquipData>>) {
  const level = useViewportStore((s) => zoomLevel(s.transform[2]))
  const st = STATUS[data.status]
  const handle = '!h-2.5 !w-2.5 !border-2 !border-gray-900 !bg-blue-400 ' + (data.canConnect ? '' : '!opacity-0')
  if (data.type === 'group') {
    return (
      <div className={'rounded-full border border-dashed border-gray-600 bg-gray-900 px-3.5 py-2 text-xs text-gray-300 ' + (data.dim ? 'opacity-25' : '') + (selected ? ' ring-2 ring-blue-500' : '')}>
        <Handle type="target" position={Position.Top} isConnectable={false} className="!h-1 !w-1 !border-0 !bg-gray-500" />
        {data.name}
      </div>
    )
  }
  const border = selected ? 'border-2 border-blue-500' : data.status === 'offline' ? 'border border-red-500/60' : 'border border-gray-700'
  const wide = WIDE.has(data.type === 'device' ? data.kind : data.type)
  const pic = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={data.picture} alt="" className="max-h-full max-w-full object-contain" draggable={false} />
  )
  return (
    <div className={'rounded-[10px] bg-gray-900 shadow-sm transition-opacity ' + border + (data.dim ? ' opacity-25' : '')} style={{ width: NODE_W, minHeight: level === 0 ? 0 : NODE_H - 12 }}>
      <Handle type="target" position={Position.Top} isConnectable={data.canConnect} className={handle} />
      {level === 0 ? (
        // Far away: only what can still be read.
        <div className="flex items-center gap-2.5 px-3 py-3">
          <span className={'h-3.5 w-3.5 shrink-0 rounded-full ' + st.dot} />
          <span title={data.name} className="truncate text-lg font-semibold text-gray-100">{data.name}</span>
        </div>
      ) : (
        <div className="p-2.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-gray-500">{KIND_LABEL[data.type === 'device' ? data.kind : data.type] ?? 'Equipment'}</span>
            <span className={'flex items-center gap-1 ' + st.text}><span className={'h-1.5 w-1.5 rounded-full ' + st.dot} />{st.label}</span>
          </div>
          {wide ? (
            <>
              <span className="mt-1.5 flex h-12 items-center justify-center rounded-md bg-white/90 p-1">{pic}</span>
              <span title={data.name} className="mt-1.5 line-clamp-2 text-sm font-semibold leading-tight text-gray-100">{data.name}</span>
              <span title={data.model ?? undefined} className="block truncate text-xs text-gray-400">{data.model ?? 'Model not identified'}</span>
            </>
          ) : (
            <div className="mt-1.5 flex items-center gap-2.5">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-md bg-white/90 p-1">{pic}</span>
              <span className="min-w-0">
                <span title={data.name} className="line-clamp-2 text-sm font-semibold leading-tight text-gray-100">{data.name}</span>
                <span title={data.model ?? undefined} className="block truncate text-xs text-gray-400">{data.model ?? 'Model not identified'}</span>
              </span>
            </div>
          )}
          {data.metric ? <span className="mt-1 block truncate text-xs font-medium text-gray-200">{data.metric}</span> : null}
          {level === 2 && (data.ip || data.where) ? (
            <span className="mt-1 block truncate text-xs text-gray-500">{[data.ip, data.where].filter(Boolean).join(', ')}</span>
          ) : null}
        </div>
      )}
      <Handle type="source" position={Position.Bottom} isConnectable={data.canConnect} className={handle} />
    </div>
  )
}

function LabelNode({ data }: NodeProps<Node<{ text: string; sub?: string }>>) {
  return (
    <div className="pointer-events-none select-none">
      <p className="text-sm font-semibold text-gray-300">{data.text}</p>
      {data.sub ? <p className="text-xs text-gray-500">{data.sub}</p> : null}
    </div>
  )
}

function SiteNode({ data }: NodeProps<Node<{ text: string; online: number; total: number }>>) {
  return (
    <div className="h-full w-full rounded-2xl border border-gray-700 bg-gray-800/30">
      <p className="px-3 pt-2 text-xs font-semibold text-gray-300">{data.text} <span className="font-normal text-gray-500">({data.online} of {data.total} online)</span></p>
    </div>
  )
}

/**
 * EQUIPMENT KNOWN ONLY AS "SOMEWHERE BEHIND THIS PORT" (owner's map review,
 * 23 Dec). Discovery sees its address behind a router port but not what it
 * plugs into, so it is one card per port, not a long row of guesses. Opens
 * to the list; in Edit map the members come out to be connected one by one.
 */
type BundleData = { key: string; title: string; sub: string; members: MapNode[]; dim: boolean }
const BUNDLE_W = 250
const BUNDLE_ROWS = 6
const bundleH = (n: number) => 84 + Math.min(n, BUNDLE_ROWS) * 20 + (n > BUNDLE_ROWS ? 18 : 0)

function BundleNode({ data, selected }: NodeProps<Node<BundleData>>) {
  const level = useViewportStore((s) => zoomLevel(s.transform[2]))
  const off = data.members.filter((m) => m.status === 'offline').length
  const on = data.members.filter((m) => m.status === 'online').length
  const unk = data.members.length - off - on
  const border = selected ? 'border-blue-500' : off ? 'border-red-500/70' : 'border-gray-500'
  return (
    <div className={'rounded-[10px] border border-dashed bg-gray-800/50 p-2.5 ' + border + (data.dim ? ' opacity-25' : '')} style={{ width: BUNDLE_W }}>
      <Handle type="target" position={Position.Top} isConnectable={false} className="!h-1.5 !w-1.5 !border-0 !bg-gray-500" />
      {level === 0 ? (
        <p className="text-lg font-semibold text-gray-100">{data.members.length} behind {data.title}{off ? <span className="text-red-300">, {off} offline</span> : null}</p>
      ) : (
        <>
          <div className="flex items-start gap-2">
            {/* A stack: more than one piece of equipment, place not known. */}
            <svg viewBox="0 0 24 24" width="22" height="22" className="mt-0.5 shrink-0 text-gray-400" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <rect x="4" y="3" width="16" height="5" rx="1.2" /><rect x="4" y="10" width="16" height="5" rx="1.2" /><rect x="4" y="17" width="16" height="4" rx="1.2" />
            </svg>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-gray-100">{data.members.length} pieces of equipment</p>
              <p className="text-xs text-gray-400">{data.sub}</p>
            </div>
          </div>
          <p className="mt-1.5 flex gap-3 text-xs">
            <span className="text-emerald-300">{on} online</span>
            {off ? <span className="text-red-300">{off} offline</span> : null}
            {unk ? <span className="text-gray-400">{unk} not checked</span> : null}
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {data.members.slice(0, BUNDLE_ROWS).map((m) => (
              <li key={m.key} className="flex items-center gap-1.5 text-xs text-gray-200">
                <span className={'h-1.5 w-1.5 shrink-0 rounded-full ' + STATUS[m.status].dot} />
                <span className="truncate">{m.name}</span>
              </li>
            ))}
          </ul>
          {data.members.length > BUNDLE_ROWS ? <p className="mt-0.5 text-xs text-blue-400">and {data.members.length - BUNDLE_ROWS} more</p> : null}
        </>
      )}
    </div>
  )
}

const nodeTypes = { equip: EquipNode, label: LabelNode, site: SiteNode, bundle: BundleNode, net: NetLabelNode }

const LINE = { confirmed: '#94a3b8', possible: '#94a3b8', unknown: '#94a3b8', review: '#f59e0b', access: '#60a5fa' }

function edgeStyle(e: MapEdge, selected: boolean, level: number): Partial<Edge> {
  const color = selected ? '#3b82f6' : LINE[e.state]
  const ports = [e.sourcePort, e.targetPort].filter(Boolean).join(' to ')
  const label =
    e.state === 'review' ? '⚠ Needs review'
    : (selected || level === 2) && ports ? ports + (e.medium === 'wireless' ? ' (wireless)' : '')
    : e.medium === 'wireless' && e.state !== 'access' ? '((·))'
    : undefined
  return {
    type: 'smoothstep',
    pathOptions: { borderRadius: 12, offset: 18 },
    interactionWidth: 18,
    style: {
      stroke: color,
      strokeWidth: selected ? 3 : e.state === 'access' ? 1.5 : 2,
      strokeDasharray: e.state === 'possible' || e.state === 'unknown' ? '7 5' : e.state === 'access' ? '2 4' : undefined,
    },
    label,
    labelStyle: { fill: e.state === 'review' ? '#fbbf24' : '#cbd5e1', fontSize: 11, fontWeight: 600 },
    labelBgStyle: { fill: '#030712', fillOpacity: 0.85 },
    labelBgPadding: [4, 2] as [number, number],
    labelBgBorderRadius: 4,
  } as Partial<Edge>
}

/** One separately laid-out network: its equipment, a heading, and where it sits. */
export type NetPart = { id: string; keys: string[]; x: number; y: number; w: number; h: number }

/**
 * Each separate network (equipment joined to nothing else that ISPMan knows
 * of) is laid out on its own and the networks are set side by side, wrapping
 * onto a new row when wide (ChatGPT, 23 Dec). A heading above each is drawn
 * by the canvas.
 */
async function layoutTopology(
  nodes: MapNode[],
  edges: { id: string; source: string; target: string }[],
  extra: { key: string; w: number; h: number }[] = []
): Promise<{ pos: Record<string, { x: number; y: number }>; parts: NetPart[] }> {
  const connected = nodes.filter((n) => n.connected)
  const size = new Map<string, { w: number; h: number }>([
    ...connected.map((n) => [n.key, { w: n.type === 'group' ? 140 : NODE_W, h: n.type === 'group' ? 34 : NODE_H }] as const),
    ...extra.map((b) => [b.key, { w: b.w, h: b.h }] as const),
  ])
  const ids = new Set(size.keys())
  const es = edges.filter((e) => ids.has(e.source) && ids.has(e.target))

  // Split into separate networks.
  const parent = new Map<string, string>()
  const find = (k: string): string => { const p = parent.get(k) ?? k; if (p === k) return k; const r = find(p); parent.set(k, r); return r }
  for (const k of ids) parent.set(k, k)
  for (const e of es) parent.set(find(e.source), find(e.target))
  const comps = new Map<string, string[]>()
  for (const k of ids) comps.set(find(k), [...(comps.get(find(k)) ?? []), k])

  const out: Record<string, { x: number; y: number }> = {}
  const parts: NetPart[] = []
  const laid = await Promise.all([...comps.values()].map(async (keys) => {
    const inside = new Set(keys)
    const g = await elk.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.layered.spacing.nodeNodeBetweenLayers': '80',
        'elk.spacing.nodeNode': '36',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
      },
      children: keys.map((k) => ({ id: k, width: size.get(k)!.w, height: size.get(k)!.h })),
      edges: es.filter((e) => inside.has(e.source) && inside.has(e.target)).map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    })
    const pos = new Map((g.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }]))
    let w = 0
    let h = 0
    for (const k of keys) {
      const p = pos.get(k)!
      w = Math.max(w, p.x + size.get(k)!.w)
      h = Math.max(h, p.y + size.get(k)!.h)
    }
    return { keys, pos, w, h }
  }))
  // Biggest network first, side by side, wrapping past a comfortable width.
  laid.sort((a, b) => b.keys.length - a.keys.length)
  const HEAD = 56
  const GAP = 140
  const maxRow = Math.max(5200, ...laid.map((l) => l.w * 1.6))
  let x = 0
  let y = 0
  let rowH = 0
  let bottom = 0
  for (const l of laid) {
    if (x > 0 && x + l.w > maxRow) { x = 0; y += rowH + GAP; rowH = 0 }
    for (const k of l.keys) out[k] = { x: x + l.pos.get(k)!.x, y: y + HEAD + l.pos.get(k)!.y }
    parts.push({ id: 'net-' + parts.length, keys: l.keys, x, y, w: l.w, h: l.h + HEAD })
    x += l.w + GAP
    rowH = Math.max(rowH, l.h + HEAD)
    bottom = Math.max(bottom, y + rowH)
  }

  // Not yet connected: a grid underneath, never wired by guesswork.
  const loose = nodes.filter((n) => !n.connected)
  const cols = Math.max(4, Math.ceil(Math.sqrt(loose.length * 2)))
  const top = bottom + (ids.size ? 150 : 40)
  loose.forEach((n, i) => {
    out[n.key] = { x: (i % cols) * (NODE_W + 28), y: top + Math.floor(i / cols) * (NODE_H + 28) }
  })
  out.__unmapped = { x: 0, y: top - 50 }
  return { pos: out, parts }
}

/** A network is called after its top router, else its first router. */
function netName(part: NetPart, data: NetworkMapData): string {
  const inside = new Set(part.keys)
  const fed = new Set(data.edges.filter((e) => inside.has(e.target)).map((e) => e.target))
  const byKey = new Map(data.nodes.map((n) => [n.key, n]))
  const routers = part.keys.map((k) => byKey.get(k)).filter((n): n is MapNode => !!n && n.type === 'router')
  const top = routers.find((n) => !fed.has(n.key)) ?? routers[0]
  return top ? top.name + ' network' : 'Network'
}

/** The heading over one network: its name, size and health. */
function NetLabelNode({ data }: NodeProps<Node<{ name: string; count: number; offline: number; unchecked: number }>>) {
  const far = useViewportStore((s) => zoomLevel(s.transform[2]) === 0)
  return (
    <div className="pointer-events-none select-none">
      <p className={(far ? 'text-3xl' : 'text-base') + ' font-semibold text-gray-100'}>{data.name}</p>
      <p className={(far ? 'text-xl' : 'text-xs') + ' text-gray-400'}>
        {data.count} pieces of equipment
        {data.offline ? <span className="text-red-300">, {data.offline} offline</span> : null}
        {data.unchecked ? ', ' + data.unchecked + ' not checked' : ''}
      </p>
    </div>
  )
}

const read = (k: string) => { try { return window.localStorage.getItem(k) } catch { return null } }
const write = (k: string, v: string) => { try { window.localStorage.setItem(k, v) } catch { /* private mode */ } }

function Canvas({ data, canManage }: { data: NetworkMapData; canManage: boolean }) {
  const router = useRouter()
  const flow = useReactFlow()
  const level = useViewportStore((s) => zoomLevel(s.transform[2]))
  const wrap = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<'topology' | 'site' | 'list'>('topology')
  const [offlineOnly, setOfflineOnly] = useState(false)
  const [showCustomers, setShowCustomers] = useState(false)
  const [showAccess, setShowAccess] = useState(false)
  const [editing, setEditing] = useState(false)
  const [search, setSearch] = useState('')
  const [highlight, setHighlight] = useState<{ problem: string; keys: Set<string> } | null>(null)
  const [layout, setLayout] = useState<Record<string, { x: number; y: number }> | null>(null)
  const [open, setOpen] = useState<MapNode | null>(null)
  const [edge, setEdge] = useState<MapEdge | null>(null)
  const [connecting, setConnecting] = useState<Connection | null>(null)
  const [confirmArrange, setConfirmArrange] = useState(false)
  const [more, setMore] = useState(false)
  const [railOpen, setRailOpen] = useState(true)
  const [helpSheet, setHelpSheet] = useState(false)
  const [legendOpen, setLegendOpen] = useState(true)
  const [msg, setMsg] = useState<DiscoveryResult | null>(null)
  const [pending, start] = useTransition()
  const [nodesState, setNodesState, onNodesChange] = useNodesState<Node>([])
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const moved = useRef(new Map<string, { x: number; y: number }>())
  const fitted = useRef<string | null>(null)
  const userMoved = useRef(false)
  // The map takes the rest of the window, whatever sits above it (banners).
  const [mapH, setMapH] = useState(640)
  useEffect(() => {
    const size = () => {
      const rect = wrap.current?.getBoundingClientRect()
      const top = rect ? rect.top + window.scrollY : 200
      setMapH(Math.max(480, Math.round(window.innerHeight - top - 20)))
    }
    const t = setTimeout(size, 0)
    window.addEventListener('resize', size)
    return () => { clearTimeout(t); window.removeEventListener('resize', size) }
  }, [view, railOpen])

  // Remembered per browser: the rail folded away; the legend after a first visit.
  useEffect(() => {
    const t = setTimeout(() => {
      if (read('ispman-map-rail') === 'closed') setRailOpen(false)
      if (read('ispman-map-legend-seen')) setLegendOpen(false)
      write('ispman-map-legend-seen', '1')
    }, 0)
    return () => clearTimeout(t)
  }, [])

  // Equipment with no known connection sits in a drawer under the map, so it
  // does not shrink the map's first view; in Edit map it joins the canvas to
  // be connected (ChatGPT, 23 Dec).
  const visible = useMemo(
    () => data.nodes.filter((n) => (showCustomers || n.type !== 'group') && (n.connected || editing || view === 'site')),
    [data.nodes, showCustomers, editing, view]
  )
  const loose = useMemo(() => data.nodes.filter((n) => !n.connected && n.type !== 'group'), [data.nodes])
  const [drawer, setDrawer] = useState(false)
  const [parts, setParts] = useState<NetPart[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [confirmedOnly, setConfirmedOnly] = useState(false)
  const [focusKey, setFocusKey] = useState<string | null>(null)

  // Possible connections to equipment with nothing below it, three or more
  // behind the same port: one card per port (not in Edit map or By site).
  const bundles = useMemo(() => {
    const out: { key: string; source: string; port: string | null; members: MapNode[] }[] = []
    if (view !== 'topology') return { out, hidden: new Set<string>() }
    const hasChild = new Set(data.edges.map((e) => e.source))
    const byKey = new Map(data.nodes.map((n) => [n.key, n]))
    const groups = new Map<string, { source: string; port: string | null; members: MapNode[] }>()
    for (const e of data.edges) {
      const t = byKey.get(e.target)
      if (e.state !== 'possible' || !t || t.type !== 'device' || hasChild.has(e.target)) continue
      const k = e.source + '|' + (e.sourcePort ?? '')
      const g = groups.get(k) ?? { source: e.source, port: e.sourcePort, members: [] }
      g.members.push(t)
      groups.set(k, g)
    }
    const hidden = new Set<string>()
    for (const [k, g] of groups) {
      if (g.members.length < 3 || expanded.has('bundle-' + k)) continue
      g.members.sort((a, b) => (a.status === 'offline' ? -1 : 0) - (b.status === 'offline' ? -1 : 0) || a.name.localeCompare(b.name))
      g.members.forEach((m) => hidden.add(m.key))
      out.push({ key: 'bundle-' + k, ...g })
    }
    return { out, hidden }
  }, [data.edges, data.nodes, view, expanded])
  const shown = useMemo(() => visible.filter((n) => !bundles.hidden.has(n.key)), [visible, bundles])
  const bundleEdges: MapEdge[] = useMemo(
    () => bundles.out.map((b) => ({
      id: b.key, linkId: null, source: b.source, target: b.key, sourcePort: b.port, targetPort: null,
      state: 'possible' as const, medium: 'wired', evidence: [], lastChecked: null, conflictNote: null,
    })),
    [bundles]
  )
  const [layoutId, setLayoutId] = useState(0)
  const [bundleOpen, setBundleOpen] = useState<{ key?: string; title: string; members: MapNode[] } | null>(null)

  // Automatic layout, then the places people chose on top.
  useEffect(() => {
    let live = true
    const layoutEdges = [...data.edges.filter((e) => !bundles.hidden.has(e.target)), ...bundleEdges]
    layoutTopology(shown, layoutEdges, bundles.out.map((b) => ({ key: b.key, w: BUNDLE_W, h: bundleH(b.members.length) }))).then((auto) => {
      if (live) {
        setLayout({ ...auto.pos, ...data.positions })
        setParts(auto.parts)
        setLayoutId((n) => n + 1)
      }
    })
    return () => { live = false }
  }, [shown, data.edges, data.positions, bundles, bundleEdges])

  const nodeName = useMemo(() => new Map(data.nodes.map((n) => [n.key, n.name])), [data.nodes])

  useEffect(() => {
    if (!layout) return
    const q = search.trim().toLowerCase()
    const sure = new Set(data.edges.filter((e) => e.state === 'confirmed' || e.state === 'review').flatMap((e) => [e.source, e.target]))
    const near = focusKey ? new Set([focusKey, ...data.edges.filter((e) => e.source === focusKey || e.target === focusKey).flatMap((e) => [e.source, e.target])]) : null
    const dim = (n: MapNode) =>
      (offlineOnly && n.status !== 'offline') ||
      (q !== '' && !n.name.toLowerCase().includes(q) && !(n.ip ?? '').includes(q)) ||
      (highlight != null && !highlight.keys.has(n.key)) ||
      (confirmedOnly && !sure.has(n.key)) ||
      (near != null && !near.has(n.key))
    let next: Node[] = []
    if (view === 'site') {
      // One box per site, equipment in a grid inside it; lines stay.
      const groups = new Map<string, MapNode[]>()
      for (const n of visible) {
        if (n.type === 'group') continue
        const k = n.siteId != null ? String(n.siteId) : 'none'
        groups.set(k, [...(groups.get(k) ?? []), n])
      }
      let x = 0
      for (const [k, list] of groups) {
        const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(list.length))))
        const rows = Math.ceil(list.length / cols)
        const w = cols * (NODE_W + 16) + 24
        const h = rows * (NODE_H + 16) + 44
        const name = k === 'none' ? 'Not at a site' : data.sites.find((s) => String(s.id) === k)?.name ?? 'Site'
        next.push({ id: 'site-' + k, type: 'site', position: { x, y: 0 }, data: { text: name, online: list.filter((n) => n.status === 'online').length, total: list.length }, style: { width: w, height: h }, draggable: false, selectable: false })
        list.forEach((n, i) => {
          next.push({
            id: n.key, type: 'equip', parentId: 'site-' + k, extent: 'parent' as const,
            position: { x: 12 + (i % cols) * (NODE_W + 16), y: 34 + Math.floor(i / cols) * (NODE_H + 16) },
            data: { ...n, dim: dim(n), canConnect: false }, draggable: false,
          })
        })
        x += w + 40
      }
    } else {
      next = shown.map((n) => ({
        id: n.key, type: 'equip', position: layout[n.key] ?? { x: 0, y: 0 },
        data: { ...n, dim: dim(n), canConnect: editing && n.type !== 'group' },
        draggable: editing,
      }))
      for (const b of bundles.out) {
        if (confirmedOnly) continue
        const title = b.port ?? 'this equipment'
        next.push({
          id: b.key, type: 'bundle', position: layout[b.key] ?? { x: 0, y: 0 }, draggable: false,
          data: { key: b.key, title, sub: 'Seen behind ' + (nodeName.get(b.source) ?? 'a router') + (b.port ? ' ' + b.port : '') + ', exact connection not known', members: b.members, dim: b.members.every(dim) },
        })
      }
      if (parts.length > 1) {
        const byKey = new Map(data.nodes.map((n) => [n.key, n]))
        for (const part of parts) {
          const members = part.keys.map((k) => byKey.get(k)).filter((n): n is MapNode => !!n)
          for (const b of bundles.out) if (part.keys.includes(b.key)) members.push(...b.members)
          next.push({
            id: part.id, type: 'net', position: { x: part.x, y: part.y }, draggable: false, selectable: false,
            data: {
              name: netName(part, data),
              count: members.filter((m) => m.type !== 'group').length,
              offline: members.filter((m) => m.status === 'offline').length,
              unchecked: members.filter((m) => m.status === 'unchecked' || m.status === 'setup').length,
            },
          })
        }
      }
      if (visible.some((n) => !n.connected) && layout.__unmapped) {
        next.push({
          id: '__unmapped', type: 'label', position: layout.__unmapped, draggable: false, selectable: false,
          data: { text: 'Not yet connected on the map', sub: 'Drag from one piece of equipment to another to connect them.' },
        })
      }
    }
    // The canvas owns positions while someone drags; this runs when the
    // inputs change, not on every drag.
    const t = setTimeout(() => {
      setNodesState(next)
    }, 0)
    return () => clearTimeout(t)
  }, [layout, parts, view, visible, shown, bundles, nodeName, offlineOnly, search, highlight, confirmedOnly, focusKey, editing, data, setNodesState, flow])

  // Fit once the equipment is drawn and measured, and again on a view change.
  // Fit when a new layout is drawn (and on a view or size change): at once,
  // and twice more as pictures load and sizes settle, unless the person has
  // started moving the map themselves.
  const fitTimers = useRef<ReturnType<typeof setTimeout>[]>([])
  const hasNodes = nodesState.length > 0
  useEffect(() => {
    const key = view + ':' + mapH + ':' + layoutId
    if (!hasNodes || fitted.current === key) return
    fitted.current = key
    userMoved.current = false
    fitTimers.current.forEach(clearTimeout)
    fitTimers.current = [150, 600, 1500].map((ms) =>
      setTimeout(() => { if (!userMoved.current && fitted.current === key) void flow.fitView({ padding: 0.05, duration: 0 }) }, ms)
    )
  }, [view, mapH, layoutId, hasNodes, flow])
  useEffect(() => () => fitTimers.current.forEach(clearTimeout), [])

  const edges: Edge[] = useMemo(() => {
    const list = [...data.edges, ...bundleEdges, ...(showAccess ? data.access : [])]
      .filter((e) => (showCustomers || !e.target.startsWith('group-')) && !bundles.hidden.has(e.target))
      .filter((e) => !confirmedOnly || e.state === 'confirmed' || e.state === 'review' || e.state === 'access')
    return list.map((e) => {
      const base = edgeStyle(e, edge?.id === e.id, level)
      const faded = focusKey != null && e.source !== focusKey && e.target !== focusKey
      return { id: e.id, source: e.source, target: e.target, ...base, style: { ...base.style, opacity: faded ? 0.2 : 1 }, data: e }
    })
  }, [data.edges, data.access, bundleEdges, bundles, showAccess, showCustomers, confirmedOnly, focusKey, edge, level])

  const onDragStop = useCallback((_: unknown, node: Node, dragged: Node[]) => {
    if (!canManage || !editing) return
    for (const n of dragged?.length ? dragged : [node]) if (n.type === 'equip') moved.current.set(n.id, n.position)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      const list = [...moved.current.entries()].map(([key, p]) => ({ key, x: p.x, y: p.y }))
      moved.current.clear()
      if (list.length) void saveMapPositions(list)
    }, 600)
  }, [canManage, editing])

  /** Centre on the first match and open its details. */
  const focus = () => {
    const q = search.trim().toLowerCase()
    if (!q) return
    const hit = (m: MapNode) => m.name.toLowerCase().includes(q) || (m.ip ?? '').includes(q)
    const n = nodesState.find((x) => x.type === 'equip' && hit(x.data as EquipData))
    if (!n) {
      const b = nodesState.find((x) => x.type === 'bundle' && (x.data as BundleData).members.some(hit))
      if (!b) return
      flow.setCenter(b.position.x + BUNDLE_W / 2, b.position.y + 80, { zoom: 1.2, duration: 500 })
      const m = (b.data as BundleData).members.find(hit)
      if (m) setOpen(m)
      return
    }
    flow.setCenter(n.position.x + NODE_W / 2, n.position.y + NODE_H / 2, { zoom: 1.2, duration: 500 })
    if ((n.data as EquipData).type !== 'group') setOpen(n.data as EquipData)
  }

  /** A problem in the rail: fade everything else and bring its equipment into view. */
  const showProblem = (problem: string, keys: string[]) => {
    setHelpSheet(false)
    if (highlight?.problem === problem || keys.length === 0) { setHighlight(null); return }
    setHighlight({ problem, keys: new Set(keys) })
    if (view === 'list') setView('topology')
    // Equipment inside a "behind this port" card is shown by its card.
    const cardOf = new Map(bundles.out.flatMap((b) => b.members.map((m) => [m.key, b.key] as const)))
    const ids = [...new Set(keys.map((k) => cardOf.get(k) ?? k))]
    setTimeout(() => flow.fitView({ nodes: ids.map((id) => ({ id })), duration: 500, padding: 0.4, maxZoom: 1.2 }), 60)
  }

  const fullScreen = () => {
    const el = wrap.current
    if (!el) return
    if (document.fullscreenElement) void document.exitFullscreen()
    else void el.requestFullscreen?.()
  }

  const run = (fn: () => Promise<DiscoveryResult>, after?: () => void) =>
    start(async () => {
      const r = await fn()
      setMsg(r)
      if (r.ok) {
        after?.()
        router.refresh()
      }
    })

  const infra = data.nodes.filter((n) => n.type !== 'group')
  const health = {
    online: infra.filter((n) => n.status === 'online').length,
    offline: infra.filter((n) => n.status === 'offline').length,
    unchecked: infra.filter((n) => n.status === 'unchecked' || n.status === 'setup').length,
  }
  const tasks = TASK_ORDER.map((p) => {
    const t = data.tasks.find((x) => x.problem === p)
    return { p, n: t?.count ?? 0, keys: t?.keys ?? [] }
  }).filter((t) => t.n)
  const helpTotal = tasks.reduce((a, t) => a + t.n, 0)
  const coverage = data.counts.equipment ? Math.round((data.counts.infraConfirmed / data.counts.equipment) * 100) : 0
  const manualPlaces = Object.keys(data.positions).length > 0

  const railBody = (
    <>
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
        <h2 className="text-sm font-semibold text-white">Network health</h2>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          {[
            { n: health.online, l: 'Online', c: 'text-emerald-300' },
            { n: health.offline, l: 'Offline', c: health.offline ? 'text-red-300' : 'text-gray-300' },
            { n: health.unchecked, l: 'Not checked', c: 'text-gray-300' },
          ].map((x) => (
            <button key={x.l} type="button" onClick={() => x.l === 'Offline' && setOfflineOnly((v) => !v)} className={'rounded-lg bg-gray-950/60 py-2 ' + (x.l === 'Offline' ? 'hover:bg-gray-800' : 'cursor-default')}>
              <span className={'block text-xl font-semibold tabular-nums ' + x.c}>{x.n}</span>
              <span className="text-[11px] text-gray-400">{x.l}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-[11px] text-gray-500">
          Mapped: {data.counts.infraConfirmed} of {data.counts.equipment} confirmed ({coverage}%)
          {data.counts.infraLinked > data.counts.infraConfirmed ? ', ' + (data.counts.infraLinked - data.counts.infraConfirmed) + ' more possible' : ''}.
        </p>
      </div>
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
        <h2 className="text-sm font-semibold text-white">Needs your help</h2>
        {tasks.length === 0 ? <p className="mt-1 text-xs text-gray-500">Nothing needs you right now.</p> : (
          <ul className="mt-2 space-y-1">
            {tasks.map((t) => (
              <li key={t.p}>
                <button
                  type="button"
                  onClick={() => showProblem(t.p, t.keys)}
                  aria-pressed={highlight?.problem === t.p}
                  className={'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs ' + (highlight?.problem === t.p ? 'bg-blue-500/15 text-white' : 'text-gray-300 hover:bg-gray-800')}
                >
                  <span>{TASK_LABEL[t.p]}</span>
                  <span className={'rounded-full px-2 py-0.5 tabular-nums ' + (t.p === 'unreachable' || t.p === 'review_connection' ? 'bg-amber-500/20 text-amber-300' : 'bg-gray-800 text-gray-300')}>{t.n}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {highlight ? <button type="button" onClick={() => setHighlight(null)} className="mt-2 text-xs text-gray-400 hover:text-gray-200">Show all equipment</button> : null}
        <Link href="/dashboard/network/devices?tab=help" className="mt-2 block text-xs text-blue-400 hover:underline">Review all tasks</Link>
      </div>
      <details open={legendOpen} onToggle={(e) => setLegendOpen((e.target as HTMLDetailsElement).open)} className="rounded-xl border border-gray-800 bg-gray-900 p-4 text-xs text-gray-400">
        <summary className="cursor-pointer select-none font-semibold text-gray-200">Reading the map</summary>
        <ul className="mt-2 space-y-1.5">
          <li><span className="mr-2 inline-block w-7 border-t-2 border-slate-400 align-middle" />Confirmed connection</li>
          <li><span className="mr-2 inline-block w-7 border-t-2 border-dashed border-slate-400 align-middle" />Possible connection</li>
          <li><span className="mr-2 inline-block w-7 border-t-2 border-amber-500 align-middle" />Needs review</li>
          <li><span className="mr-2 inline-block w-7 border-t-2 border-dotted border-blue-400 align-middle" />How ISPMan reaches equipment</li>
          <li><span className="mr-2 font-semibold text-slate-400">((·))</span>Wireless link</li>
          <li>No line: connection not yet known</li>
          <li>Line colour shows how sure ISPMan is of the connection, not whether equipment is online.</li>
        </ul>
        {data.counts.customerOff ? <p className="mt-2">{data.counts.customerOff} pieces of customer equipment are not drawn because ISPMan does not know yet what they connect to.</p> : null}
      </details>
    </>
  )

  const toggle = 'flex items-center gap-1.5 text-gray-300'

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-white">Network Overview</h1>
          <div className={'flex flex-wrap items-center gap-1.5 text-xs ' + (railOpen ? 'lg:hidden' : '')} aria-label="Network health">
            <span className="flex items-center gap-1.5 rounded-full bg-gray-900 px-2.5 py-1 text-gray-200"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{health.online} online</span>
            <button type="button" onClick={() => setOfflineOnly((v) => !v)} aria-pressed={offlineOnly} className={'flex items-center gap-1.5 rounded-full px-2.5 py-1 ' + (offlineOnly ? 'bg-red-500/20 text-red-200' : 'bg-gray-900 text-gray-200 hover:bg-gray-800')}><span className="h-1.5 w-1.5 rounded-full bg-red-400" />{health.offline} offline</button>
            <span className="flex items-center gap-1.5 rounded-full bg-gray-900 px-2.5 py-1 text-gray-200"><span className="h-1.5 w-1.5 rounded-full bg-gray-400" />{health.unchecked} not checked</span>
            <span className="rounded-full bg-gray-900 px-2.5 py-1 text-gray-200">{data.counts.connections} connections</span>
            {data.counts.routersToConnect ? <Link href="/dashboard/network/devices?tab=help" className="rounded-full bg-amber-500/15 px-2.5 py-1 text-amber-200 hover:bg-amber-500/25">{data.counts.routersToConnect} routers to connect</Link> : null}
            <span suppressHydrationWarning className="px-1 text-gray-500">Last discovery {data.lastScan ? new Date(data.lastScan).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never'}</span>
          </div>
        </div>
        <Link href="/dashboard/network/devices" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500">Discover devices</Link>
      </header>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
        <div className="flex rounded-lg border border-gray-700 p-0.5" role="group" aria-label="View">
          {(['topology', 'site', 'list'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v} className={'rounded-md px-3 py-1 ' + (view === v ? 'bg-gray-700 text-white' : 'text-gray-400')}>
              {v === 'topology' ? 'Topology' : v === 'site' ? 'By site' : 'List'}
            </button>
          ))}
        </div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && focus()} placeholder="Find equipment by name or address" className="min-w-56 rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-gray-100" aria-label="Find equipment" />
        <label className={toggle}><input type="checkbox" checked={showCustomers} onChange={(e) => setShowCustomers(e.target.checked)} />Customer equipment</label>
        <label className={toggle}><input type="checkbox" checked={showAccess} onChange={(e) => setShowAccess(e.target.checked)} />How ISPMan reaches equipment</label>
        <label className={toggle} title="Hide connections ISPMan has not confirmed"><input type="checkbox" checked={confirmedOnly} onChange={(e) => setConfirmedOnly(e.target.checked)} />Confirmed connections only</label>
        {view === 'topology' && parts.length > 1 ? (
          <select
            aria-label="Show network"
            className="rounded-lg border border-gray-700 bg-gray-950 px-2 py-1.5 text-gray-100"
            defaultValue=""
            onChange={(e) => {
              const part = parts.find((p) => p.id === e.target.value)
              const cardOf = new Map(bundles.out.map((b) => [b.key, b.key]))
              void flow.fitView({ nodes: (part ? part.keys : parts.flatMap((p) => p.keys)).map((id) => ({ id: cardOf.get(id) ?? id })), duration: 400, padding: 0.08 })
            }}
          >
            <option value="">All networks ({parts.length})</option>
            {parts.map((p) => <option key={p.id} value={p.id}>{netName(p, data)}</option>)}
          </select>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => setHelpSheet(true)} className="rounded-lg bg-amber-500/15 px-3 py-1.5 font-semibold text-amber-200 lg:hidden">Needs help ({helpTotal})</button>
          {canManage && view === 'topology' ? (
            <button type="button" onClick={() => setEditing((v) => !v)} aria-pressed={editing} className={'rounded-lg px-3 py-1.5 font-semibold ' + (editing ? 'bg-blue-600 text-white hover:bg-blue-500' : 'bg-gray-800 text-gray-200 hover:bg-gray-700')}>
              {editing ? 'Done editing' : 'Edit map'}
            </button>
          ) : null}
          {canManage && view === 'topology' ? (
            <div className="relative">
              <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} aria-label="More map options" className="rounded-lg bg-gray-800 px-2.5 py-1.5 font-semibold text-gray-200 hover:bg-gray-700">More</button>
              {more ? (
                <div className="absolute right-0 z-20 mt-1 w-56 rounded-lg border border-gray-700 bg-gray-900 p-1 shadow-xl">
                  <button type="button" className="w-full rounded-md px-3 py-2 text-left text-gray-200 hover:bg-gray-800" onClick={() => { setMore(false); if (manualPlaces) setConfirmArrange(true); else run(resetMapPositions) }}>
                    Arrange automatically
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
          <button type="button" onClick={() => { const v = !railOpen; setRailOpen(v); write('ispman-map-rail', v ? 'open' : 'closed') }} className="hidden rounded-lg bg-gray-800 px-3 py-1.5 font-semibold text-gray-200 hover:bg-gray-700 lg:block">
            {railOpen ? 'Hide side panel' : 'Show side panel'}
          </button>
        </div>
      </div>
      {editing ? <p className="text-xs text-blue-300">Editing: drag equipment to move it, or drag from the dot under one piece of equipment to another to connect them. Places are saved as you go.</p> : null}
      {msg ? <p className={'text-xs ' + (msg.ok ? 'text-emerald-400' : 'text-red-400')}>{msg.ok ? msg.message : msg.error}</p> : null}

      <div className={'grid gap-4 ' + (railOpen ? 'lg:grid-cols-[minmax(0,1fr)_18rem]' : '')}>
        {view === 'list' ? (
          <ListView data={data} onOpen={setOpen} />
        ) : (
          <div ref={wrap} style={{ height: mapH }} onPointerDown={() => { userMoved.current = true }} onWheel={() => { userMoved.current = true }} className={'overflow-hidden rounded-xl border bg-gray-950 ' + (editing ? 'border-blue-600/60' : 'border-gray-800')}>
            <style>{'.react-flow__edge:hover path.react-flow__edge-path{stroke-width:3px}'}</style>
            <ReactFlow
              nodes={nodesState}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onNodeDragStop={onDragStop}
              nodesDraggable={editing}
              nodesConnectable={editing}
              onNodeClick={(_, n) => {
                if (n.type === 'bundle') setBundleOpen({ key: n.id, title: (n.data as BundleData).sub, members: (n.data as BundleData).members })
                else if (n.type === 'equip' && (n.data as EquipData).type !== 'group') {
                  setOpen(n.data as EquipData)
                  setFocusKey(n.id)
                }
              }}
              onPaneClick={() => setFocusKey(null)}
              onEdgeClick={(_, e) => { const d = e.data as MapEdge | undefined; if (d?.linkId) setEdge(d) }}
              onConnect={(c) => { if (canManage && editing) setConnecting(c) }}

              fitView
              minZoom={0.1}
              proOptions={{ hideAttribution: true }}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="#1f2937" />
              <Controls showInteractive={false} position="bottom-left">
                <ControlButton onClick={fullScreen} title="Full screen" aria-label="Full screen">
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /></svg>
                </ControlButton>
              </Controls>
              {visible.length > 60 ? <MiniMap pannable zoomable className="!hidden sm:!block" /> : null}
            </ReactFlow>
          </div>
        )}

        {railOpen ? <aside className="hidden space-y-3 lg:block">{railBody}</aside> : null}
      </div>

      {view === 'topology' && !editing && loose.length ? (
        <section className="rounded-xl border border-gray-800 bg-gray-900">
          <button type="button" onClick={() => setDrawer((v) => !v)} aria-expanded={drawer} className="flex w-full items-center justify-between px-4 py-2.5 text-left text-sm">
            <span className="font-semibold text-gray-200">Not yet connected on the map ({loose.length})</span>
            <span className="text-xs text-gray-400">{drawer ? 'Hide' : 'Show'}</span>
          </button>
          {drawer ? (
            <div className="border-t border-gray-800 px-4 py-3">
              <p className="mb-2 text-xs text-gray-500">ISPMan has not confirmed how these are connected.{canManage ? ' Use Edit map to connect them.' : ''}</p>
              <ul className="flex flex-wrap gap-2">
                {loose.map((n) => (
                  <li key={n.key}>
                    <button type="button" onClick={() => setOpen(n)} className="flex items-center gap-2 rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-xs text-gray-200 hover:border-gray-500">
                      <span className={'h-1.5 w-1.5 rounded-full ' + STATUS[n.status].dot} />
                      {n.name}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {helpSheet ? (
        <div className="fixed inset-0 z-50 flex items-end bg-black/50 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setHelpSheet(false)}>
          <div role="dialog" aria-modal="true" aria-label="Needs your help" className="max-h-[80vh] w-full space-y-3 overflow-y-auto rounded-t-2xl border-t border-gray-700 bg-gray-950 p-4">
            <div className="flex justify-end"><button type="button" onClick={() => setHelpSheet(false)} className="text-sm text-gray-400">Close</button></div>
            {railBody}
          </div>
        </div>
      ) : null}

      {confirmArrange ? (
        <Sheet title="Arrange automatically?" onClose={() => setConfirmArrange(false)}>
          <p className="text-gray-300">Equipment you moved by hand goes back to where ISPMan places it. Connections are not changed.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmArrange(false)} className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-200">Cancel</button>
            <button type="button" disabled={pending} onClick={() => run(resetMapPositions, () => setConfirmArrange(false))} className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white">Arrange automatically</button>
          </div>
        </Sheet>
      ) : null}

      {bundleOpen ? (
        <Sheet title={bundleOpen.members.length + ' pieces of equipment'} onClose={() => setBundleOpen(null)}>
          <p className="text-xs text-gray-400">{bundleOpen.title}.</p>
          {canManage && bundleOpen.key ? (
            <button
              type="button"
              onClick={() => { setExpanded((x) => new Set(x).add(bundleOpen.key!)); setEditing(true); setView('topology'); setBundleOpen(null) }}
              className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
            >
              Arrange this equipment
            </button>
          ) : null}
          <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto">
            {bundleOpen.members.map((m) => (
              <li key={m.key}>
                <button type="button" onClick={() => { setBundleOpen(null); setOpen(m) }} className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-gray-800">
                  <span className={'h-2 w-2 shrink-0 rounded-full ' + STATUS[m.status].dot} />
                  <span className="min-w-0 flex-1 truncate text-gray-100">{m.name}</span>
                  <span className="shrink-0 text-xs text-gray-500">{m.ip ?? m.model ?? ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      ) : null}

      {edge ? (
        <EdgeSheet
          edge={edge} from={nodeName.get(edge.source) ?? 'Equipment'} to={nodeName.get(edge.target) ?? 'Equipment'}
          canManage={canManage} pending={pending} onClose={() => setEdge(null)}
          onConfirm={() => run(() => confirmConnection(edge.linkId!), () => setEdge(null))}
          onKeep={() => run(() => keepConnection(edge.linkId!), () => setEdge(null))}
          onRemove={() => run(() => disconnectLink(edge.linkId!), () => setEdge(null))}
        />
      ) : null}

      {connecting ? (
        <ConnectSheet
          from={nodeName.get(connecting.source ?? '') ?? 'Equipment'} to={nodeName.get(connecting.target ?? '') ?? 'Equipment'}
          pending={pending} onClose={() => setConnecting(null)}
          onSave={(medium) => run(() => connectEquipment(connecting.source!, connecting.target!, medium), () => setConnecting(null))}
        />
      ) : null}

      <EquipmentPanel target={open && open.type !== 'group' ? { type: open.type, id: open.id } : null} status={open ? (open.status === 'setup' ? 'unchecked' : open.status) : undefined} onClose={() => { setOpen(null); setFocusKey(null) }} />
    </div>
  )
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" className="w-full max-w-md rounded-xl border border-gray-700 bg-gray-900 p-4 text-sm shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <h2 className="font-semibold text-white">{title}</h2>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-100" aria-label="Close">✕</button>
        </div>
        <div className="mt-3 space-y-3 text-xs text-gray-300">{children}</div>
      </div>
    </div>
  )
}

function EdgeSheet({ edge, from, to, canManage, pending, onClose, onConfirm, onKeep, onRemove }: {
  edge: MapEdge; from: string; to: string; canManage: boolean; pending: boolean
  onClose: () => void; onConfirm: () => void; onKeep: () => void; onRemove: () => void
}) {
  const [sure, setSure] = useState(false)
  const stateLabel = edge.state === 'review' ? 'Connection needs review' : edge.state === 'confirmed' ? 'Confirmed connection' : edge.state === 'possible' ? 'Possible connection' : 'Connection not yet known'
  return (
    <Sheet title={from + ' → ' + to} onClose={onClose}>
      <p><span className="font-semibold text-gray-100">{stateLabel}</span> · {edge.medium === 'wireless' ? 'Wireless link' : edge.medium === 'fiber' ? 'Fibre' : 'Cable'}</p>
      {edge.sourcePort || edge.targetPort ? <p>Ports: {edge.sourcePort ?? '?'} → {edge.targetPort ?? '?'}</p> : null}
      {edge.conflictNote ? <p className="text-amber-300">{edge.conflictNote}. Your existing connection has not been changed.</p> : null}
      <ul className="space-y-0.5 text-gray-400">{edge.evidence.map((e, i) => <li key={i}>{e.label}</li>)}</ul>
      <p className="text-gray-500">Last checked {edge.lastChecked ? new Date(edge.lastChecked).toLocaleString() : 'never'}</p>
      {canManage ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {edge.state === 'review' ? <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white" disabled={pending} onClick={onKeep}>Keep existing connection</button> : null}
          {edge.state === 'possible' ? <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white" disabled={pending} onClick={onConfirm}>Confirm connection</button> : null}
          {sure ? (
            <>
              <span className="text-amber-300">Remove this connection from the map?</span>
              <button type="button" className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white" disabled={pending} onClick={onRemove}>Yes, remove</button>
            </>
          ) : (
            <button type="button" className="rounded-lg bg-gray-800 px-3 py-1.5 font-semibold text-gray-200" onClick={() => setSure(true)}>Remove from map</button>
          )}
        </div>
      ) : null}
    </Sheet>
  )
}

function ConnectSheet({ from, to, pending, onClose, onSave }: { from: string; to: string; pending: boolean; onClose: () => void; onSave: (m: 'wired' | 'fiber' | 'wireless') => void }) {
  const [medium, setMedium] = useState<'wired' | 'fiber' | 'wireless'>('wired')
  return (
    <Sheet title="Add a connection" onClose={onClose}>
      <p><b>{from}</b> feeds <b>{to}</b>.</p>
      <div className="flex gap-3">
        {(['wired', 'fiber', 'wireless'] as const).map((m) => (
          <label key={m} className="flex items-center gap-1.5"><input type="radio" checked={medium === m} onChange={() => setMedium(m)} />{m === 'wired' ? 'Cable' : m === 'fiber' ? 'Fibre' : 'Wireless'}</label>
        ))}
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="rounded-lg bg-gray-800 px-3 py-1.5 font-semibold text-gray-200" onClick={onClose}>Cancel</button>
        <button type="button" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white" disabled={pending} onClick={() => onSave(medium)}>Add connection</button>
      </div>
    </Sheet>
  )
}

function ListView({ data, onOpen }: { data: NetworkMapData; onOpen: (n: MapNode) => void }) {
  const groups = new Map<string, MapNode[]>()
  for (const n of data.nodes) {
    if (n.type === 'group') continue
    const k = n.siteId != null ? String(n.siteId) : 'none'
    groups.set(k, [...(groups.get(k) ?? []), n])
  }
  return (
    <div className="space-y-3">
      {[...groups.entries()].map(([k, list]) => (
        <section key={k} className="rounded-xl border border-gray-800 bg-gray-900">
          <h3 className="border-b border-gray-800 px-4 py-2 text-sm font-semibold text-gray-200">
            {k === 'none' ? 'Not at a site' : data.sites.find((s) => String(s.id) === k)?.name ?? 'Site'}
            <span className="ml-2 text-xs font-normal text-gray-500">{list.filter((n) => n.status === 'online').length}/{list.length} online</span>
          </h3>
          <ul className="divide-y divide-gray-800">
            {list.map((n) => (
              <li key={n.key}>
                <button type="button" onClick={() => onOpen(n)} className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left hover:bg-gray-800/40">
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-gray-100">{n.name}</span>
                    <span className="block truncate text-xs text-gray-500">{n.model ?? 'Model not identified'}{n.connected ? '' : ' · not yet connected on the map'}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-gray-300"><span className={'h-2 w-2 rounded-full ' + STATUS[n.status].dot} />{STATUS[n.status].label}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

export function NetworkCanvas(props: { data: NetworkMapData; canManage: boolean }) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  )
}

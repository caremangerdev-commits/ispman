'use client'

import '@xyflow/react/dist/style.css'

import {
  Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, useReactFlow,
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
 * THE OVERVIEW MAP (network upgrade phase 4; ChatGPT's spec). A tool to see
 * and correct how the network is connected — not to configure it.
 *
 * Lines only where a connection is on record: solid confirmed, dashed
 * possible, amber needs review, a wireless mark on wireless hops; nothing
 * where it is not known. Equipment with no known connection sits apart under
 * "Not yet connected on the map". Dragging keeps a node where it is put.
 */

const NODE_W = 210
const NODE_H = 72
const elk = new ELK()

const STATUS: Record<MapNode['status'], { label: string; dot: string }> = {
  online: { label: 'Online', dot: 'bg-emerald-400' },
  offline: { label: 'Offline', dot: 'bg-red-400' },
  unchecked: { label: 'Not checked', dot: 'bg-gray-400' },
  setup: { label: 'Setup required', dot: 'bg-amber-400' },
}

const TASK_LABEL: Record<string, string> = {
  unreachable: 'Equipment not answering', review_connection: 'Connection changes', duplicate: 'Possible duplicates',
  connect_router: 'Routers to connect', add_login: 'Add login details', confirm_connection: 'Confirm connections',
  identify: 'Identify equipment', assign_site: 'Assign sites',
}
const TASK_ORDER = ['unreachable', 'review_connection', 'duplicate', 'connect_router', 'add_login', 'confirm_connection', 'identify', 'assign_site']

type EquipData = MapNode & { dim: boolean; canConnect: boolean }

function EquipNode({ data }: NodeProps<Node<EquipData>>) {
  const st = STATUS[data.status]
  if (data.type === 'group') {
    return (
      <div className={'rounded-full border border-dashed border-gray-600 bg-gray-900 px-3 py-1.5 text-xs text-gray-300 ' + (data.dim ? 'opacity-30' : '')}>
        <Handle type="target" position={Position.Top} className="!h-1 !w-1 !border-0 !bg-gray-500" />
        {data.name}
      </div>
    )
  }
  return (
    <div
      className={'flex items-center gap-2.5 rounded-xl border bg-gray-900 px-2.5 py-2 shadow-sm ' + (data.status === 'offline' ? 'border-red-500/60' : 'border-gray-700') + (data.dim ? ' opacity-30' : '')}
      style={{ width: NODE_W }}
    >
      <Handle type="target" position={Position.Top} isConnectable={data.canConnect} className="!h-2 !w-2 !bg-gray-500" />
      <span className="flex h-11 w-12 shrink-0 items-center justify-center rounded-md bg-white/90 p-1">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={data.picture} alt="" className="max-h-full max-w-full object-contain" draggable={false} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-xs font-semibold text-gray-100">{data.name}</span>
        <span className="block truncate text-[10px] text-gray-400">{data.model ?? 'Model not identified'}</span>
        <span className="mt-0.5 flex items-center gap-1 text-[10px] text-gray-300">
          <span className={'h-1.5 w-1.5 rounded-full ' + st.dot} />
          {st.label}{data.metric ? ' · ' + data.metric : ''}
        </span>
      </span>
      <Handle type="source" position={Position.Bottom} isConnectable={data.canConnect} className="!h-2 !w-2 !bg-gray-500" />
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
      <p className="px-3 pt-2 text-xs font-semibold text-gray-300">{data.text} <span className="font-normal text-gray-500">· {data.online}/{data.total} online</span></p>
    </div>
  )
}

const nodeTypes = { equip: EquipNode, label: LabelNode, site: SiteNode }

function edgeStyle(e: MapEdge): Partial<Edge> {
  const base = e.state === 'review' ? '#f59e0b' : e.state === 'possible' ? '#3b82f6' : e.state === 'access' ? '#a855f7' : '#64748b'
  return {
    style: {
      stroke: base,
      strokeWidth: e.state === 'review' ? 2.5 : 1.75,
      strokeDasharray: e.state === 'possible' ? '6 5' : e.state === 'access' ? '2 4' : undefined,
    },
    markerEnd: e.state === 'access' ? undefined : { type: MarkerType.ArrowClosed, color: base, width: 14, height: 14 },
    label: e.medium === 'wireless' ? '((·))' : e.state === 'review' ? 'Needs review' : undefined,
    labelStyle: { fill: base, fontSize: 10, fontWeight: 600 },
    labelBgStyle: { fill: 'transparent' },
  }
}

async function layoutTopology(nodes: MapNode[], edges: MapEdge[]): Promise<Record<string, { x: number; y: number }>> {
  const connected = nodes.filter((n) => n.connected)
  const ids = new Set(connected.map((n) => n.key))
  const out: Record<string, { x: number; y: number }> = {}
  let bottom = 0
  if (connected.length) {
    const g = await elk.layout({
      id: 'root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': 'DOWN',
        'elk.layered.spacing.nodeNodeBetweenLayers': '70',
        'elk.spacing.nodeNode': '28',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      },
      children: connected.map((n) => ({ id: n.key, width: n.type === 'group' ? 130 : NODE_W, height: n.type === 'group' ? 30 : NODE_H })),
      edges: edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    })
    for (const c of g.children ?? []) {
      out[c.id] = { x: c.x ?? 0, y: c.y ?? 0 }
      bottom = Math.max(bottom, (c.y ?? 0) + (c.height ?? NODE_H))
    }
  }
  // Not yet connected: a grid underneath, never wired by guesswork.
  const loose = nodes.filter((n) => !n.connected)
  const cols = Math.max(4, Math.ceil(Math.sqrt(loose.length * 2)))
  const top = bottom + (connected.length ? 140 : 40)
  loose.forEach((n, i) => {
    out[n.key] = { x: (i % cols) * (NODE_W + 24), y: top + Math.floor(i / cols) * (NODE_H + 24) }
  })
  out.__unmapped = { x: 0, y: top - 46 }
  return out
}

function Canvas({ data, canManage }: { data: NetworkMapData; canManage: boolean }) {
  const router = useRouter()
  const flow = useReactFlow()
  const [view, setView] = useState<'topology' | 'site' | 'list'>('topology')
  const [offlineOnly, setOfflineOnly] = useState(false)
  const [showCustomers, setShowCustomers] = useState(true)
  const [showAccess, setShowAccess] = useState(false)
  const [search, setSearch] = useState('')
  const [layout, setLayout] = useState<Record<string, { x: number; y: number }> | null>(null)
  const [open, setOpen] = useState<MapNode | null>(null)
  const [edge, setEdge] = useState<MapEdge | null>(null)
  const [connecting, setConnecting] = useState<Connection | null>(null)
  const [msg, setMsg] = useState<DiscoveryResult | null>(null)
  const [pending, start] = useTransition()
  const [nodesState, setNodesState] = useState<Node[]>([])
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const moved = useRef(new Map<string, { x: number; y: number }>())

  const visible = useMemo(() => data.nodes.filter((n) => showCustomers || n.type !== 'group'), [data.nodes, showCustomers])

  // Automatic layout, then the places people chose on top.
  useEffect(() => {
    let live = true
    layoutTopology(visible, data.edges).then((auto) => {
      if (live) setLayout({ ...auto, ...data.positions })
    })
    return () => { live = false }
  }, [visible, data.edges, data.positions])

  const nodeName = useMemo(() => new Map(data.nodes.map((n) => [n.key, n.name])), [data.nodes])

  useEffect(() => {
    if (!layout) return
    const dim = (n: MapNode) => (offlineOnly && n.status !== 'offline') || (search !== '' && !n.name.toLowerCase().includes(search.toLowerCase()))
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
            data: { ...n, dim: dim(n), canConnect: canManage }, draggable: false,
          })
        })
        x += w + 40
      }
    } else {
      next = visible.map((n) => ({
        id: n.key, type: 'equip', position: layout[n.key] ?? { x: 0, y: 0 },
        data: { ...n, dim: dim(n), canConnect: canManage && n.type !== 'group' },
        draggable: canManage,
      }))
      if (visible.some((n) => !n.connected) && layout.__unmapped) {
        next.push({ id: '__unmapped', type: 'label', position: layout.__unmapped, data: { text: 'Not yet connected on the map', sub: 'ISPMan has not confirmed how these are connected. Drag from one to another to connect them.' }, draggable: false, selectable: false })
      }
    }
    // The canvas owns positions while someone drags; this runs when the
    // inputs change, not on every drag.
    const t = setTimeout(() => setNodesState(next), 0)
    return () => clearTimeout(t)
  }, [layout, view, visible, offlineOnly, search, canManage, data.sites])

  const edges: Edge[] = useMemo(() => {
    const list = [...data.edges, ...(showAccess ? data.access : [])].filter((e) => showCustomers || !e.target.startsWith('group-'))
    return list.map((e) => ({ id: e.id, source: e.source, target: e.target, ...edgeStyle(e), data: e }))
  }, [data.edges, data.access, showAccess, showCustomers])

  const onNodesChange = useCallback((changes: { type: string; id: string; position?: { x: number; y: number }; dragging?: boolean }[]) => {
    setNodesState((ns) =>
      ns.map((n) => {
        const c = changes.find((x) => x.id === n.id && x.type === 'position' && x.position)
        return c?.position ? { ...n, position: c.position } : n
      })
    )
    for (const c of changes) {
      if (c.type === 'position' && c.position && c.dragging === false) moved.current.set(c.id, c.position)
      if (c.type === 'position' && c.position) moved.current.set(c.id, c.position)
    }
  }, [])

  const onDragStop = useCallback(() => {
    if (!canManage) return
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => {
      const list = [...moved.current.entries()].map(([key, p]) => ({ key, x: p.x, y: p.y }))
      moved.current.clear()
      if (list.length) void saveMapPositions(list)
    }, 600)
  }, [canManage])

  const focus = () => {
    const n = nodesState.find((x) => x.type === 'equip' && String((x.data as EquipData).name).toLowerCase().includes(search.toLowerCase()))
    if (n) flow.setCenter(n.position.x + NODE_W / 2, n.position.y + NODE_H / 2, { zoom: 1.2, duration: 500 })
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

  const tasks = TASK_ORDER.map((p) => ({ p, n: data.tasks.find((t) => t.problem === p)?.count ?? 0 })).filter((t) => t.n)

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">Network Overview</h1>
          <p className="text-sm text-gray-400">How your equipment is connected, as far as ISPMan knows.</p>
        </div>
        <Link href="/dashboard/network/devices" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500">Discover devices</Link>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { n: String(data.counts.equipment), l: 'Equipment' },
          { n: String(data.counts.connections), l: 'Known connections' },
          { n: String(data.counts.routersToConnect), l: 'Routers to connect', c: data.counts.routersToConnect ? 'text-amber-300' : '' },
          { n: data.lastScan ? new Date(data.lastScan).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Never', l: 'Last discovery' },
        ].map((x) => (
          <div key={x.l} className="rounded-xl border border-gray-800 bg-gray-900 px-4 py-3">
            <div className={'truncate text-xl font-semibold tabular-nums text-white ' + (x.c ?? '')}>{x.n}</div>
            <div className="text-xs text-gray-400">{x.l}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="flex rounded-lg border border-gray-700 p-0.5" role="group" aria-label="View">
          {(['topology', 'site', 'list'] as const).map((v) => (
            <button key={v} type="button" onClick={() => setView(v)} className={'rounded-md px-3 py-1 ' + (view === v ? 'bg-gray-700 text-white' : 'text-gray-400')}>
              {v === 'topology' ? 'Topology' : v === 'site' ? 'By site' : 'List'}
            </button>
          ))}
        </div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && focus()} placeholder="Find equipment" className="min-w-48 rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-gray-100" aria-label="Find equipment" />
        <label className="flex items-center gap-1.5 text-gray-300"><input type="checkbox" checked={offlineOnly} onChange={(e) => setOfflineOnly(e.target.checked)} />Offline only</label>
        <label className="flex items-center gap-1.5 text-gray-300"><input type="checkbox" checked={showCustomers} onChange={(e) => setShowCustomers(e.target.checked)} />Customer equipment</label>
        <label className="flex items-center gap-1.5 text-gray-300"><input type="checkbox" checked={showAccess} onChange={(e) => setShowAccess(e.target.checked)} />How ISPMan reaches equipment</label>
        {canManage && view === 'topology' ? (
          <button type="button" className="ml-auto rounded-lg bg-gray-800 px-3 py-1.5 font-semibold text-gray-200 hover:bg-gray-700" disabled={pending} onClick={() => run(resetMapPositions)}>Re-arrange</button>
        ) : null}
      </div>
      {msg ? <p className={'text-xs ' + (msg.ok ? 'text-emerald-400' : 'text-red-400')}>{msg.ok ? msg.message : msg.error}</p> : null}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        {view === 'list' ? (
          <ListView data={data} onOpen={setOpen} />
        ) : (
          <div className="h-[68vh] min-h-[420px] overflow-hidden rounded-xl border border-gray-800 bg-gray-950">
            <ReactFlow
              nodes={nodesState}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange as never}
              onNodeDragStop={onDragStop}
              onNodeClick={(_, n) => { if (n.type === 'equip' && (n.data as EquipData).type !== 'group') setOpen(n.data as EquipData) }}
              onEdgeClick={(_, e) => { const d = e.data as MapEdge | undefined; if (d?.linkId) setEdge(d) }}
              onConnect={(c) => { if (canManage) setConnecting(c) }}
              fitView
              minZoom={0.1}
              proOptions={{ hideAttribution: true }}
            >
              <Background gap={24} size={1} />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable className="!hidden sm:!block" />
            </ReactFlow>
          </div>
        )}

        <aside className="space-y-3">
          <div className="rounded-xl border border-gray-800 bg-gray-900 p-4">
            <h2 className="text-sm font-semibold text-white">Needs your help</h2>
            {tasks.length === 0 ? <p className="mt-1 text-xs text-gray-500">Nothing needs you right now.</p> : (
              <ul className="mt-2 space-y-1.5 text-xs">
                {tasks.slice(0, 5).map((t) => (
                  <li key={t.p} className="flex items-center justify-between gap-2">
                    <span className="text-gray-300">{TASK_LABEL[t.p]}</span>
                    <span className={'rounded-full px-2 py-0.5 tabular-nums ' + (t.p === 'unreachable' || t.p === 'review_connection' ? 'bg-amber-500/20 text-amber-300' : 'bg-gray-800 text-gray-300')}>{t.n}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href="/dashboard/network/devices?tab=help" className="mt-3 inline-block text-xs text-blue-400 hover:underline">Review tasks</Link>
          </div>
          <div className="rounded-xl border border-gray-800 bg-gray-900 p-4 text-xs text-gray-400">
            <p className="font-semibold text-gray-200">Reading the map</p>
            <ul className="mt-2 space-y-1">
              <li><span className="mr-2 inline-block w-6 border-t-2 border-slate-500 align-middle" />Confirmed connection</li>
              <li><span className="mr-2 inline-block w-6 border-t-2 border-dashed border-blue-500 align-middle" />Possible connection</li>
              <li><span className="mr-2 inline-block w-6 border-t-2 border-amber-500 align-middle" />Needs review</li>
              <li><span className="mr-2 font-semibold text-slate-400">((·))</span>Wireless link</li>
              <li>No line: connection not yet known</li>
            </ul>
            {data.counts.customerOff ? <p className="mt-2">{data.counts.customerOff} pieces of customer equipment are not drawn because ISPMan does not know yet what they connect to.</p> : null}
          </div>
        </aside>
      </div>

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

      <EquipmentPanel target={open && open.type !== 'group' ? { type: open.type, id: open.id } : null} status={open ? (open.status === 'setup' ? 'unchecked' : open.status) : undefined} onClose={() => setOpen(null)} />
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

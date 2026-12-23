/**
 * THE HARDWARE CATALOGUE (network upgrade, phase 1; docs/network-upgrade.md).
 *
 * One list of the equipment ISPMan knows by model, for every company: maker,
 * model, other names it reports, what kind of thing it is, its picture, its
 * ports when known, and what ISPMan can do with it. Pages ask the catalogue
 * "what is this?" instead of each keeping its own list.
 *
 * Built from what exists: the ONU, radio and OLT pictures
 * (lib/equipment/pictures.ts) and the router front panels
 * (lib/network/router-pictures.ts). A model ISPMan has no picture of shows a
 * plain outline of its kind (public/equipment/generic), never a lookalike.
 */

import { ONUS, OLTS, RADIOS, type Entry } from '@/lib/equipment/pictures'
import { ROUTER_PICTURES } from '@/lib/network/router-pictures'

export type EquipmentKind = 'router' | 'switch' | 'ap' | 'cpe' | 'backhaul' | 'olt' | 'onu' | 'other'

export type Capability =
  | 'front_panel'      // ISPMan draws its ports
  | 'live_ports'       // port status read live
  | 'olt_cards'        // chassis with cards
  | 'radio_ssh'        // ISPMan can log in to read signal and clients
  | 'onu_wifi'         // Wi-Fi name/password can be set through the OLT

export type CatalogueModel = {
  key: string
  maker: string
  model: string
  kind: EquipmentKind
  aliases: string[]
  picture: { src: string; small: string } | null
  /** Router front panel id (public/routers), when drawn. */
  panel?: string
  ports?: string[]
  capabilities: Capability[]
}

const makerOf = (label: string) => label.split(' ')[0]

const fromEntry = (e: Entry, kind: EquipmentKind, capabilities: Capability[], maker?: string): CatalogueModel => ({
  key: e.key,
  maker: maker ?? makerOf(e.label),
  model: maker ? e.label : e.label.split(' ').slice(1).join(' ') || e.label,
  kind,
  aliases: e.aliases ?? [],
  picture: { src: '/equipment/' + e.file + '.webp', small: '/equipment/' + e.file + '-sm.webp' },
  capabilities,
})

const RADIO_MAKER = (e: Entry) => (/^Mimosa/.test(e.label) ? 'Mimosa' : 'Ubiquiti')
const RADIO_KIND = (e: Entry): EquipmentKind => (/Rocket|B5c/i.test(e.label) ? (/B5c/i.test(e.label) ? 'backhaul' : 'ap') : 'cpe')

export const CATALOGUE: CatalogueModel[] = [
  ...ROUTER_PICTURES.filter((p) => !p.id.endsWith('-legacy')).map<CatalogueModel>((p) => ({
    key: p.model.toUpperCase().replace(/[^A-Z0-9+]/g, ''),
    maker: 'MikroTik',
    model: p.model,
    kind: 'router',
    aliases: [],
    picture: null,
    panel: p.id,
    ports: p.ports,
    capabilities: ['front_panel', 'live_ports'],
  })),
  ...OLTS.map((e) => fromEntry(e, 'olt', /C320|MA5800/.test(e.key) ? ['olt_cards'] : [])),
  ...ONUS.map((e) => fromEntry(e, 'onu', /^(F6|HG8|EG8)/.test(e.key) ? ['onu_wifi'] : [])),
  ...RADIOS.map((e) => ({ ...fromEntry(e, RADIO_KIND(e), ['radio_ssh'], RADIO_MAKER(e)), model: e.label })),
]

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9+]/g, '')

/** The catalogue entry for a reported model: longest matching start, or an alias. */
export function lookupModel(model: string | null | undefined, kind?: EquipmentKind): CatalogueModel | null {
  const m = norm(model ?? '')
  if (!m || m === 'GENERIC') return null
  let best: CatalogueModel | null = null
  for (const c of CATALOGUE) {
    if (kind && c.kind !== kind && !(kind === 'cpe' && (c.kind === 'ap' || c.kind === 'backhaul'))) continue
    if (c.aliases.some((a) => m === a || m.startsWith(a))) return c
    if (m.startsWith(c.key) && (!best || c.key.length > best.key.length)) best = c
  }
  return best
}

/** The plain outline for a kind, when the model is unknown. */
export function silhouette(kind: string | null | undefined): string {
  const k = (kind ?? 'other') as EquipmentKind
  const known: EquipmentKind[] = ['router', 'switch', 'ap', 'cpe', 'backhaul', 'olt', 'onu']
  return '/equipment/generic/' + (known.includes(k) ? k : 'other') + '.svg'
}

/** Picture to show for any device: its model's, else the outline of its kind. */
export function devicePicture(d: { kind: string; model?: string | null }, size: 'small' | 'full' = 'small'): { src: string; known: boolean } {
  const hit = lookupModel(d.model, d.kind as EquipmentKind)
  if (hit?.picture) return { src: size === 'full' ? hit.picture.src : hit.picture.small, known: true }
  if (hit?.panel) return { src: '/routers/' + hit.panel + '.svg', known: true }
  return { src: silhouette(d.kind), known: false }
}

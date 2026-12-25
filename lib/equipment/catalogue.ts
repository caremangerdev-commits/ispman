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
import { ROUTER_PICTURES, pictureFor } from '@/lib/network/router-pictures'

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
const RADIO_KIND = (e: Entry): EquipmentKind => (/Rocket|LiteAP|B5c/i.test(e.label) ? (/B5c/i.test(e.label) ? 'backhaul' : 'ap') : 'cpe')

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
/** Maker names some equipment puts in front of its model ("Mimosa C5x", "ZTE-F663"). */
const MAKERS = /^(MIKROTIK|UBIQUITI|UBNT|MIMOSA|ZTE|ZXHN|HUAWEI|CDATA|VSOL|CAMBIUM)/

/** Kinds that share pictures: a radio is a radio whatever job it does; likewise routers and switches. */
const FAMILY: Record<string, string> = { ap: 'radio', cpe: 'radio', backhaul: 'radio', router: 'wired', switch: 'wired' }
const sameFamily = (a: string, b: string) => a === b || (FAMILY[a] != null && FAMILY[a] === FAMILY[b])

/**
 * The catalogue entry for a reported model: an alias, else the longest key the
 * model starts with, else (for a model reported short, like "RB5009UG+S+"
 * for the RB5009UG+S+IN) the shortest key that starts with the model.
 */
export function lookupModel(model: string | null | undefined, kind?: EquipmentKind): CatalogueModel | null {
  const raw = norm(model ?? '')
  const m = raw.replace(MAKERS, '') || raw
  if (!m || m === 'GENERIC') return null
  let best: CatalogueModel | null = null
  let shorter: CatalogueModel | null = null
  let family: CatalogueModel | null = null
  for (const c of CATALOGUE) {
    if (kind && !sameFamily(c.kind, kind)) continue
    if (c.aliases.includes(m)) return c
    // A family alias ("ROCKET") only stands in when no model of its own matches (a Rocket 5AC Lite is not a Rocket Prism).
    if (!family && c.aliases.some((a) => m.startsWith(a))) family = c
    if (m.startsWith(c.key) && (!best || c.key.length > best.key.length)) best = c
    // Only a short tail may be missing ("RB5009UG+S+" for RB5009UG+S+IN); a NanoStation 5AC is not the NanoStation 5AC loco.
    if (!best && m.length >= 6 && c.key.startsWith(m) && c.key.length - m.length <= 2 && (!shorter || c.key.length < shorter.key.length)) shorter = c
  }
  return best ?? family ?? shorter
}

/** The plain outline for a kind, when the model is unknown. */
export function silhouette(kind: string | null | undefined): string {
  const k = (kind ?? 'other') as EquipmentKind
  const known: EquipmentKind[] = ['router', 'switch', 'ap', 'cpe', 'backhaul', 'olt', 'onu']
  return '/equipment/generic/' + (known.includes(k) ? k : 'other') + '.svg'
}

/**
 * A TYPICAL PICTURE WHEN THE MODEL IS NOT KNOWN (owner, 25 Dec 2026: use the
 * pictures we made everywhere, never the flat outlines). Picked by kind and,
 * where it tells, by maker; `known` stays false so screens can say it is a
 * typical one. Only "other" equipment, which has no picture of its own kind,
 * keeps the outline.
 */
function typicalPicture(kind: string, brand: string, serial: string): string | null {
  const b = brand.toLowerCase()
  const mimosa = /mimosa/.test(b)
  const eq = (file: string) => '/equipment/' + file
  switch (kind) {
    case 'ap':
      return eq(mimosa ? 'mimosa-c5x' : 'ubiquiti-rp-5ac-gen2')
    case 'backhaul':
      return eq(mimosa ? 'mimosa-b5c' : 'ubiquiti-pbe-5ac-gen2')
    case 'cpe':
      return eq(mimosa ? 'mimosa-c5x' : 'ubiquiti-lbe-5ac-gen2')
    case 'olt':
      // OLTs use the makers' own photos (owner, 25 Dec 2026).
      return eq(
        /huawei/.test(b) ? 'huawei-olt-ma5800-x7'
        : /c-?data/.test(b) ? 'cdata-olt-fd1608s'
        : /v-?sol/.test(b) ? 'vsol-olt-v1600g2-b'
        : 'zte-c320'
      )
    case 'onu':
    case 'ont': {
      const maker =
        /^HWTC/i.test(serial) || /huawei/.test(b) ? 'huawei-onu-hg8546m'
        : /^ZTEG/i.test(serial) || /zte/.test(b) ? 'zte-onu-f663'
        : /^(VSOL|GPON)/i.test(serial) || /v-?sol/.test(b) ? 'vsol-onu-v2801sg'
        : /^(CDTC|CDAT|HSGQ)/i.test(serial) || /c-?data|hsgq/.test(b) ? 'cdata-onu-fd511g-fa10'
        : 'zte-onu-f660'
      return eq(maker)
    }
    case 'router':
      return '/routers/rb5009ug-s-in.svg'
    case 'switch':
      return '/routers/rb1100ahx4.svg'
    default:
      return null
  }
}

/** Picture to show for any device: its model's, else a typical one we made for its kind and maker. */
export function devicePicture(
  d: { kind: string; model?: string | null; brand?: string | null; serial?: string | null },
  size: 'small' | 'full' = 'small'
): { src: string; known: boolean } {
  const hit = lookupModel(d.model, d.kind as EquipmentKind)
  if (hit?.picture) return { src: size === 'full' ? hit.picture.src : hit.picture.small, known: true }
  if (hit?.panel) return { src: '/routers/' + hit.panel + '.svg', known: true }
  // Routers report variants of one box ("RB5009UPr+S+" is the RB5009); the panel list knows those name starts.
  if (d.kind === 'router' || d.kind === 'switch') {
    const panel = pictureFor(d.model)
    if (panel) return { src: '/routers/' + panel.id + '.svg', known: true }
  }
  const typical = typicalPicture(d.kind, d.brand ?? '', d.serial ?? '')
  if (typical) return { src: typical.endsWith('.svg') ? typical : typical + (size === 'full' ? '.webp' : '-sm.webp'), known: false }
  return { src: silhouette(d.kind), known: false }
}

/**
 * Rack equipment (routers, switches, OLTs) is drawn as a long front panel. In
 * a small square it would shrink to a thin line, so small boxes show it
 * filled and cropped from the left, where the ports are.
 */
export function isPanelPicture(src: string): boolean {
  return src.startsWith('/routers/') || /olt|c320|ma5800|v1600/i.test(src)
}

/**
 * Which picture shows a piece of equipment (public/equipment).
 *
 * THE MODEL DECIDES, NEVER THE KIND ALONE. An ONU whose model ISPMan does not
 * have a picture of gets no picture, not the nearest lookalike: an F673 is not
 * shown as an F670L just because the names are close. Aliases
 * are only for names that really are the same box (the OLT's "HG8145X6-12" is
 * the EG8145X6; "F660V8.0" is an F660).
 *
 * RADIO AND ONU PICTURES ARE ILLUSTRATIONS we made, one per real model; OLT
 * pictures are the makers' own photos (owner, 25 Dec 2026). Ports in a picture
 * are not a verified map of the device. They are shown beside the device's real
 * readings, never in place of them, and nothing is clickable on them.
 *
 * Radio pictures are cropped to the radio itself: the mounting bracket and
 * pole are cut off (owner, 13 Dec 2026).
 */

export type EquipmentPicture = {
  /** Larger image, for the Network tab. */
  src: string
  /** Small image, for lists and the Overview card. */
  small: string
  /** What it is, for the alt text and a caption. */
  label: string
}

export type Entry = { key: string; file: string; label: string; aliases?: string[] }

const norm = (s: string) => s.toUpperCase().replace(/^(ZTE|HUAWEI|HW|VSOL|V-SOL|CDATA|C-DATA)[-_ ]+/, '').replace(/[^A-Z0-9]/g, '')

export const ONUS: Entry[] = [
  // Huawei
  { key: 'HG8010H', file: 'huawei-onu-hg8010h', label: 'Huawei HG8010H' },
  { key: 'HG8040H', file: 'huawei-onu-hg8040h', label: 'Huawei HG8040H' },
  { key: 'HG8245H5', file: 'huawei-onu-hg8245h5', label: 'Huawei HG8245H5' },
  { key: 'HG8245H', file: 'huawei-onu-hg8245h', label: 'Huawei HG8245H', aliases: ['HG8245A', 'HG8245Q'] },
  { key: 'HG8245W5', file: 'huawei-onu-hg8245w5', label: 'Huawei HG8245W5' },
  { key: 'HG8546M', file: 'huawei-onu-hg8546m', label: 'Huawei HG8546M' },
  { key: 'EG8010HV6', file: 'huawei-onu-eg8010hv6-10', label: 'Huawei EG8010Hv6' },
  { key: 'EG8145V5', file: 'huawei-onu-eg8145v5', label: 'Huawei EG8145V5' },
  { key: 'EG8145X6', file: 'huawei-onu-eg8145x6', label: 'Huawei EG8145X6', aliases: ['HG8145X6'] },
  { key: 'EG8145X7', file: 'huawei-onu-eg8145x7-10', label: 'Huawei EG8145X7' },
  // ZTE
  { key: 'F601', file: 'zte-onu-f601', label: 'ZTE F601' },
  { key: 'F622', file: 'zte-onu-f622', label: 'ZTE F622' },
  { key: 'F663', file: 'zte-onu-f663', label: 'ZTE F663' },
  { key: 'F6600P', file: 'zte-onu-f6600p', label: 'ZTE F6600P' },
  { key: 'F660', file: 'zte-onu-f660', label: 'ZTE F660' },
  { key: 'F670L', file: 'zte-onu-f670l', label: 'ZTE F670L' },
  { key: 'F679L', file: 'zte-onu-f679l', label: 'ZTE F679L' },
  { key: 'F680', file: 'zte-onu-f680', label: 'ZTE F680' },
  // V-SOL
  { key: 'V2801SG', file: 'vsol-onu-v2801sg', label: 'V-SOL V2801SG' },
  { key: 'V2801RD', file: 'vsol-onu-v2801rd', label: 'V-SOL V2801RD' },
  { key: 'V2802RH', file: 'vsol-onu-v2802rh', label: 'V-SOL V2802RH' },
  { key: 'V2802DAC', file: 'vsol-onu-v2802dac', label: 'V-SOL V2802DAC' },
  { key: 'V2804DAC', file: 'vsol-onu-v2804dac', label: 'V-SOL V2804DAC' },
  { key: 'V2804ACZ', file: 'vsol-onu-v2804ac-z', label: 'V-SOL V2804AC-Z' },
  { key: 'V2804ACT', file: 'vsol-onu-v2804act', label: 'V-SOL V2804ACT' },
  { key: 'HG323RGW', file: 'vsol-onu-hg323rgw', label: 'V-SOL HG323RGW' },
  { key: 'HG325ACT', file: 'vsol-onu-hg325act', label: 'V-SOL HG325ACT' },
  { key: 'V2902A', file: 'vsol-onu-v2902a', label: 'V-SOL V2902A' },
  // HSGQ (reported as "HSGQ-X410DW")
  { key: 'HSGQX410DW', file: 'hsgq-onu-x410dw', label: 'HSGQ X410DW', aliases: ['X410DW'] },
  { key: 'HSGQX210DW', file: 'hsgq-onu-x210dw', label: 'HSGQ X210DW', aliases: ['X210DW'] },
  { key: 'HSGQX110W', file: 'hsgq-onu-x110w', label: 'HSGQ X110W', aliases: ['X110W'] },
  // TP-Link
  { key: 'XN020G3', file: 'tplink-onu-xn020-g3', label: 'TP-Link XN020-G3' },
  // C-Data
  { key: 'FD511GFA10', file: 'cdata-onu-fd511g-fa10', label: 'C-Data FD511G-FA10' },
  { key: 'FD511GF660', file: 'cdata-onu-fd511g-f660', label: 'C-Data FD511G-F660' },
  { key: 'FD511GXF670', file: 'cdata-onu-fd511g-x-f670', label: 'C-Data FD511G-X-F670' },
  { key: 'FD511GXF690', file: 'cdata-onu-fd511g-x-f690', label: 'C-Data FD511G-X-F690' },
  { key: 'FD512XWR360', file: 'cdata-onu-fd512xw-r360', label: 'C-Data FD512XW-R360' },
  { key: 'FD512GDR470', file: 'cdata-onu-fd512gd-r470', label: 'C-Data FD512GD-R470' },
  { key: 'FD512GDR550', file: 'cdata-onu-fd512gd-r550', label: 'C-Data FD512GD-R550' },
  { key: 'FD604GXR710', file: 'cdata-onu-fd604g-x-r710', label: 'C-Data FD604G-X-R710' },
  { key: 'FD604GWDXR710', file: 'cdata-onu-fd604gw-dx-r710', label: 'C-Data FD604GW-DX-R710' },
  { key: 'FD704GWDAXR711', file: 'cdata-onu-fd704gw-dax-r711', label: 'C-Data FD704GW-DAX-R711' },
]

export const RADIOS: Entry[] = [
  // Each family's picture also stands in for its other generations (a PowerBeam
  // M5 looks like a PowerBeam 5AC from the street); the card names the real model.
  // Exact models first: an alias below ("ROCKET", "LITEBEAM") would otherwise claim them.
  { key: 'LITEAPAC', file: 'ubiquiti-liteap-ac', label: 'LiteAP AC', aliases: ['LAP120'] },
  // Same housing as the LiteAP AC (361 x 130 x 71 mm); its GPS is built in, nothing shows outside.
  { key: 'LITEAPGPS', file: 'ubiquiti-liteap-ac', label: 'LiteAP GPS', aliases: ['LAPGPS'] },
  { key: 'ROCKET5ACLITE', file: 'ubiquiti-rocket-5ac-lite', label: 'Rocket 5AC Lite', aliases: ['R5ACLITE'] },
  // The dish sizes keep the classic feed arm; "PowerBeam 5AC" alone (neighbour lists, newer units) stays Gen2.
  { key: 'POWERBEAM5AC500', file: 'ubiquiti-pbe-5ac-500', label: 'PowerBeam 5AC 500', aliases: ['POWERBEAM5AC620', 'POWERBEAM5AC400', 'POWERBEAM5AC300', 'PBE5AC500', 'PBE5AC620', 'PBE5AC400', 'PBE5AC300', 'POWERBEAMM', 'PBEM5'] },
  // "LiteBeam 5AC" alone is what neighbour lists show for newer units, so it keeps the Gen2 picture.
  { key: 'LITEBEAM5AC23', file: 'ubiquiti-lbe-5ac-23', label: 'LiteBeam 5AC 23', aliases: ['LBE5AC23', 'LITEBEAMM5', 'LBEM5'] },
  { key: 'NANOSTATION5ACLOCO', file: 'ubiquiti-loco5ac', label: 'NanoStation 5AC loco', aliases: ['LOCO5AC', 'NS5ACL'] },
  { key: 'LBE5ACGEN2', file: 'ubiquiti-lbe-5ac-gen2', label: 'LiteBeam 5AC Gen2', aliases: ['LITEBEAM5ACGEN2', 'LITEBEAM5ACLR', 'LITEBEAM', 'LBE'] },
  { key: 'NBE5ACGEN2', file: 'ubiquiti-nbe-5ac-gen2', label: 'NanoBeam 5AC Gen2', aliases: ['NANOBEAM', 'NBE'] },
  { key: 'PBE5ACGEN2', file: 'ubiquiti-pbe-5ac-gen2', label: 'PowerBeam 5AC Gen2', aliases: ['POWERBEAM5ACGEN2', 'POWERBEAM', 'PBE'] },
  { key: 'RP5ACGEN2', file: 'ubiquiti-rp-5ac-gen2', label: 'Rocket Prism 5AC Gen2', aliases: ['ROCKETPRISM', 'ROCKET'] },
  { key: 'B5C', file: 'mimosa-b5c', label: 'Mimosa B5c' },
  { key: 'C5X', file: 'mimosa-c5x', label: 'Mimosa C5x' },
]

export const OLTS: Entry[] = [
  { key: 'C320', file: 'zte-c320', label: 'ZTE C320' },
  { key: 'FD1608S', file: 'cdata-olt-fd1608s', label: 'C-Data FD1608S' },
  { key: 'V1600G2B', file: 'vsol-olt-v1600g2-b', label: 'V-SOL V1600G2-B' },
  { key: 'UFOLT4', file: 'ubiquiti-olt-uf-olt-4', label: 'UFiber OLT' },
  { key: 'MA5800X7', file: 'huawei-olt-ma5800-x7', label: 'Huawei MA5800-X7' },
  { key: 'MA5800X2', file: 'huawei-olt-ma5800-x2', label: 'Huawei MA5800-X2' },
]

/** The longest key the model starts with, or an exact alias. */
function find(list: Entry[], model: string): Entry | null {
  const m = norm(model)
  if (!m) return null
  let best: Entry | null = null
  let family: Entry | null = null
  for (const e of list) {
    if (e.aliases?.includes(m)) return e
    if (!family && e.aliases?.some((a) => m.startsWith(a))) family = e
    if (m.startsWith(e.key) && (!best || e.key.length > best.key.length)) best = e
  }
  best = best ?? family
  return best
}

const pic = (e: Entry): EquipmentPicture => ({
  src: '/equipment/' + e.file + '.webp',
  small: '/equipment/' + e.file + '-sm.webp',
  label: e.label,
})

/**
 * WHEN THE MODEL IS NOT KNOWN, THE MAKE IS (owner, 14 Dec 2026: every device
 * gets one of the supplied pictures). An OLT that registers an ONU under a
 * generic profile reports its model as "GENERIC", but the serial number still
 * names the maker: HWTC is Huawei, ZTEG is ZTE. Such a device is shown with
 * its maker's most common model, labelled with the maker only ("Huawei ONU"),
 * so the picture never claims a model nobody read.
 */
const SERIAL_MAKER: [RegExp, string][] = [
  [/^HWTC/i, 'huawei'],
  [/^ZTEG/i, 'zte'],
  [/^(VSOL|GPON)/i, 'vsol'],
  [/^(CDTC|CDAT|HSGQ)/i, 'cdata'],
]

const MAKER_ONU: Record<string, { file: string; label: string }> = {
  huawei: { file: 'huawei-onu-hg8546m', label: 'Huawei ONU' },
  zte: { file: 'zte-onu-f663', label: 'ZTE ONU' },
  vsol: { file: 'vsol-onu-v2801sg', label: 'V-SOL ONU' },
  cdata: { file: 'cdata-onu-fd511g-fa10', label: 'C-Data ONU' },
  any: { file: 'zte-onu-f622', label: 'ONU' },
}

const MAKER_RADIO: Record<string, { file: string; label: string }> = {
  ubiquiti: { file: 'ubiquiti-lbe-5ac-gen2', label: 'Ubiquiti radio' },
  mimosa: { file: 'mimosa-c5x', label: 'Mimosa radio' },
  any: { file: 'ubiquiti-lbe-5ac-gen2', label: 'Customer radio' },
}

const asPic = (x: { file: string; label: string }): EquipmentPicture => ({
  src: '/equipment/' + x.file + '.webp',
  small: '/equipment/' + x.file + '-sm.webp',
  label: x.label,
})

/** The picture for a device: its model's, else its maker's. */
/** The models ISPMan has a picture of, for picking one by hand. */
export function knownModels(kind: string): string[] {
  const list = kind === 'onu' ? ONUS : kind === 'olt' ? OLTS : RADIOS
  return list.map((e) => e.label)
}

export function equipmentPicture(d: {
  kind: string
  brand?: string | null
  model?: string | null
  serial?: string | null
}): EquipmentPicture | null {
  const model = (d.model ?? '').trim()
  const onu = d.kind === 'onu' || d.kind === 'ont'
  const list = onu ? ONUS : d.kind === 'olt' ? OLTS : RADIOS
  const e = model && model.toUpperCase() !== 'GENERIC' ? find(list, model) : null
  if (e) return pic(e)
  if (d.kind === 'olt') return null
  const brand = (d.brand ?? '').toLowerCase()
  if (onu) {
    const maker =
      SERIAL_MAKER.find(([re]) => re.test(d.serial ?? ''))?.[1] ??
      (/huawei/.test(brand) ? 'huawei' : /zte/.test(brand) ? 'zte' : /v-?sol/.test(brand) ? 'vsol' : /c-?data/.test(brand) ? 'cdata' : 'any')
    return asPic(MAKER_ONU[maker])
  }
  const maker = /mimosa/.test(brand) ? 'mimosa' : /ubiquiti|ubnt/.test(brand) ? 'ubiquiti' : 'any'
  return asPic(MAKER_RADIO[maker])
}

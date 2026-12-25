/**
 * The router front-panel pictures in public/routers, one per model, and the
 * ports each one draws.
 *
 * WHICH PICTURE A ROUTER GETS comes from the model it reports. Routers report
 * slightly different names for the same box (an RB5009UPr+S+ is drawn as the
 * RB5009, an "EM" model as its plain model), so a model is matched on the
 * start of its name, longest name first, so "RB1100AHx4" is not taken for
 * "RB1100AH".
 *
 * THE CCR1036-12G-4S CAME IN TWO REVISIONS with the SFP cages in different
 * places. The newer one (stacked cages) is used.
 */

export type RouterPicture = { id: string; model: string; revision: string; ports: string[] }

export const ROUTER_PICTURES: RouterPicture[] = [
  { id: "rb5009ug-s-in", model: "RB5009UG+S+IN", revision: "standard", ports: ["sfp-sfpplus1", "ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8"] },
  { id: "rb4011igs-rm", model: "RB4011iGS+RM", revision: "standard", ports: ["sfp-sfpplus1", "ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10"] },
  { id: "rb1100ah", model: "RB1100AH", revision: "standard", ports: ["ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12", "ether13"] },
  { id: "rb1100ahx2", model: "RB1100AHx2", revision: "standard", ports: ["ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12", "ether13"] },
  { id: "rb1100ahx4", model: "RB1100AHx4", revision: "standard", ports: ["ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12", "ether13"] },
  { id: "ccr1036-12g-4s", model: "CCR1036-12G-4S", revision: "r2 (stacked SFP cages)", ports: ["sfp1", "sfp2", "sfp3", "sfp4", "ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12"] },
  { id: "ccr1036-12g-4s-legacy", model: "CCR1036-12G-4S", revision: "legacy (four SFP cages in a row)", ports: ["sfp1", "sfp2", "sfp3", "sfp4", "ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12"] },
  { id: "ccr1036-8g-2s-plus", model: "CCR1036-8G-2S+", revision: "r2 (full-size USB)", ports: ["sfp-sfpplus1", "sfp-sfpplus2", "ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8"] },
  { id: "rb960pgs-pb", model: "RB960PGS-PB", revision: "PowerBox Pro", ports: ["ether1", "ether2", "ether3", "ether4", "ether5", "sfp1"] },
  { id: "rb750pr2", model: "RB750Pr2", revision: "hEX PoE lite", ports: ["ether1", "ether2", "ether3", "ether4", "ether5"] },
  { id: "crs318-16p-2s-plus", model: "CRS318-16P-2S+", revision: "standard", ports: ["ether1", "ether2", "ether3", "ether4", "ether5", "ether6", "ether7", "ether8", "ether9", "ether10", "ether11", "ether12", "ether13", "ether14", "ether15", "ether16", "sfp-sfpplus1", "sfp-sfpplus2"] },
  { id: "ccr1072-1g-8s-plus", model: "CCR1072-1G-8S+", revision: "standard", ports: ["sfp-sfpplus1", "sfp-sfpplus2", "sfp-sfpplus3", "sfp-sfpplus4", "sfp-sfpplus5", "sfp-sfpplus6", "sfp-sfpplus7", "sfp-sfpplus8", "ether1"] },
]

/** Name starts that pick each picture, longest first. */
const STARTS: [string, string][] = [
  ['RB1100AHX4', 'rb1100ahx4'],
  ['RB1100AHX2', 'rb1100ahx2'],
  ['RB1100AH', 'rb1100ah'],
  ['RB5009', 'rb5009ug-s-in'],
  ['RB4011', 'rb4011igs-rm'],
  ['CCR1036-12G-4S', 'ccr1036-12g-4s'],
  ['CCR1036-8G-2S+', 'ccr1036-8g-2s-plus'],
  ['CCR1072', 'ccr1072-1g-8s-plus'],
  ['RB960PGS', 'rb960pgs-pb'],
  ['RB750PR2', 'rb750pr2'],
  ['CRS318-16P', 'crs318-16p-2s-plus'],
]

export function pictureFor(board: string | null | undefined): RouterPicture | null {
  const name = (board ?? '').trim().toUpperCase()
  if (!name) return null
  const start = STARTS.find(([s]) => name.startsWith(s))
  return start ? ROUTER_PICTURES.find((p) => p.id === start[1]) ?? null : null
}

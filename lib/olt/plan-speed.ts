/**
 * Plan speeds on OLTs: how each make of OLT limits one customer's speed, and
 * the names ISPMan gives the speed profiles it creates for plans.
 *
 * THE SAME TWO KNOBS ON EVERY GPON OLT. Upload is limited by the DBA profile on
 * the ONU's T-CONT (the OLT grants the ONU only so much upstream time). Download
 * is limited by a traffic profile on the ONU's GEM port or service port. What
 * differs between makes is where those are attached:
 *
 *   ZTE (C300/C320/C600): per ONU. `tcont N profile <up>` and
 *     `gemport N traffic-limit downstream <down>` inside `interface gpon-onu_…`.
 *     Run on real units; ISPMan does this today.
 *   Huawei (MA56xx): upload through the ONT line profile's DBA profile (shared
 *     by every ONT on that line profile, so one line profile per plan), download
 *     through `service-port <n> inbound/outbound traffic-table`. Profile
 *     creation is built; per-ONT assignment is not, until it is tried on a unit.
 *   C-Data (FD16xx): upload through DBA profiles bound in the ONU's line
 *     profile; download has no per-ONU profile in the configuration ISPMan has
 *     read. Profile creation is built, untried.
 *   V-SOL, G-Com: read-only in ISPMan for now.
 *
 * A brand whose per-ONU commands have not been run on a real unit never has
 * them sent: the router plan speed (lib/radius/speeds.ts) limits those
 * customers instead, and it works whatever OLT is behind the router, because
 * every customer's traffic passes through the MikroTik.
 */

export type OnuSpeedSupport = {
  /** ISPMan can put one ONU on an upload and download profile. */
  perOnu: boolean
  /** What to tell the person when it cannot. */
  note: string
}

export function onuSpeedSupport(brand: string): OnuSpeedSupport {
  switch (brand) {
    case 'zte':
      return { perOnu: true, note: '' }
    case 'huawei':
      return {
        perOnu: false,
        note:
          'Huawei limits upload through the ONT line profile and download through each service port. ISPMan can create ' +
          'the speed profiles, but has not yet put an ONT on one on a real Huawei unit.',
      }
    case 'cdata':
      return {
        perOnu: false,
        note: 'C-Data limits upload through the DBA profile in the ONU line profile. ISPMan can create the profiles, but has not yet changed an ONU on a real unit.',
      }
    default:
      return { perOnu: false, note: 'ISPMan only reads this make of OLT for now.' }
  }
}

const amount = (mbps: number) => (Number.isInteger(mbps) ? String(mbps) : String(Math.round(mbps * 10) / 10))

/** The OLT profiles ISPMan creates for a plan speed: "ISPMAN-U5M", "ISPMAN-D20M". */
export function planProfileNames(downMbps: number, upMbps: number): { up: string; down: string } {
  return { up: 'ISPMAN-U' + amount(upMbps) + 'M', down: 'ISPMAN-D' + amount(downMbps) + 'M' }
}

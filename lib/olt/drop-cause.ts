/**
 * Why an ONU went down, in plain words, and what that usually means.
 *
 * Shared by the background watch (which records each drop) and the customer
 * page (which explains them), so both say the same thing. No server code here:
 * the customer page uses it in the browser too.
 */

/** The OLT's word for why an ONU went down, in plain words. */
export function dropCause(phase: string | null | undefined): string {
  const p = (phase ?? '').toLowerCase()
  if (/dying|power ?off|dgi/.test(p)) return 'Lost power'
  if (/losi|lofi|los\b|^los|sf|lob|fibre|fiber/.test(p)) return 'Lost fibre signal'
  if (/deactiv|disable/.test(p)) return 'Turned off on the OLT'
  if (/reboot|reset/.test(p)) return 'Restarted'
  return p ? 'Went offline (' + phase + ')' : 'Went offline'
}

/** What a run of drops with this cause most likely means, for the person on the phone with the customer. */
export function dropMeaning(cause: string, withOthers: boolean): string {
  if (withOthers) return 'Other ONUs on the same port dropped at the same time, so look at the fibre or the splitter, not the customer.'
  if (cause === 'Lost power') return 'The ONU lost power at the customer’s home: check the power adapter, the socket or power strip, and whether their power is going off.'
  if (cause === 'Lost fibre signal') return 'The light to this ONU was cut: check the fibre cable and connectors at the customer’s home and the drop to their house.'
  if (cause === 'Restarted') return 'The ONU restarted itself or was restarted.'
  if (cause === 'Turned off on the OLT') return 'Someone switched this ONU off on the OLT.'
  return 'The OLT did not say why.'
}

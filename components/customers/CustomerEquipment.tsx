import Link from 'next/link'

import { TabLink } from '@/components/customers/CustomerTabs'
import { DeviceAvatar } from '@/components/equipment/DeviceAvatar'
import type { CustomerDevice } from '@/lib/data/customer-devices'
import { equipmentPicture } from '@/lib/equipment/pictures'
import { timeAgo } from '@/lib/format'

/**
 * What is installed at the customer's premises, with its picture.
 *
 * STATUS IS THE DEVICE'S OWN, READ, NOT THE ACCOUNT'S. An ONU's comes from the
 * OLT's last reading; anything else has no reading of its own here and says
 * so, rather than borrowing the customer's RADIUS state.
 *
 * `compact` is the Overview card: picture, model, status and a link to the
 * Network tab. The full version is the Network tab's: every reading ISPMan
 * has for the device, and nothing it does not have.
 */

const KIND: Record<string, string> = { onu: 'ONU', cpe: 'Customer radio', ap: 'Access point', router: 'Router', other: 'Device' }

function Status({ d }: { d: CustomerDevice }) {
  if (!d.live) return <span className="text-xs text-gray-500">No live reading</span>
  return (
    <span className="inline-flex items-center gap-1.5 text-xs">
      <span aria-hidden className={'h-2 w-2 rounded-full ' + (d.live.online ? 'bg-green-500' : 'bg-red-500')} />
      <span className={d.live.online ? 'font-medium text-green-400' : 'font-medium text-red-400'}>
        {d.live.online ? 'Online' : 'Offline'}
      </span>
      <span className="text-gray-500">· read {timeAgo(d.live.readAt)}</span>
    </span>
  )
}

/** ONU light level, coloured by the usual GPON receive range. */
function Rx({ dbm }: { dbm: number | null }) {
  if (dbm === null) return <>—</>
  const tone = dbm < -27 || dbm > -8 ? 'text-red-400' : dbm < -25 ? 'text-amber-300' : 'text-green-400'
  return <span className={'font-semibold tabular-nums ' + tone}>{dbm.toFixed(1)} dBm</span>
}

export function CustomerEquipment({
  devices, compact, oltNames,
}: {
  devices: CustomerDevice[] | null
  compact?: boolean
  oltNames?: Record<number, string>
}) {
  const list = devices ?? []
  return (
    <section className="rounded-xl border border-gray-800 bg-gray-900">
      <header className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-2.5">
        <h2 className="text-sm font-semibold text-white">{compact ? 'Connected equipment' : 'Equipment at the premises'}</h2>
        {compact && list.length ? <TabLink tab="network">Network details</TabLink> : null}
      </header>
      {list.length === 0 ? (
        <p className="px-4 py-4 text-sm text-gray-500">
          No equipment linked to this customer yet. Link their ONU or radio under Network Status.
        </p>
      ) : (
        <ul className="divide-y divide-gray-800">
          {list.map((d) => {
            const p = equipmentPicture(d)
            return (
              <li key={d.id} className={'flex gap-4 px-4 ' + (compact ? 'items-center py-3' : 'flex-col py-4 sm:flex-row sm:items-start')}>
                {p ? (
                  <div className={compact ? '' : 'flex justify-center rounded-lg bg-gray-950 p-3 sm:w-72'}>
                    <DeviceAvatar kind={d.kind} brand={d.brand} model={d.model} serial={d.serial} size={compact ? 'md' : 'lg'} />
                  </div>
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-white">
                    {p ? p.label : [d.brand, d.model && d.model !== 'GENERIC' ? d.model : null].filter(Boolean).join(' ') || KIND[d.kind] || 'Device'}
                  </p>
                  <p className="text-xs text-gray-500">{KIND[d.kind] ?? 'Device'}{d.name && d.name !== d.model ? ' · ' + d.name : ''}</p>
                  <div className="mt-1.5"><Status d={d} /></div>
                  {!compact ? (
                    <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
                      {d.kind === 'onu' ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">Light level (received)</dt>
                          <dd>{d.live?.online ? <Rx dbm={d.live.rx} /> : '—'}</dd>
                        </div>
                      ) : null}
                      {d.serial ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">Serial</dt>
                          <dd className="font-mono text-gray-200">{d.serial}</dd>
                        </div>
                      ) : null}
                      {d.mac ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">MAC</dt>
                          <dd className="font-mono text-gray-200">{d.mac}</dd>
                        </div>
                      ) : null}
                      {d.ip ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">Address</dt>
                          <dd className="font-mono text-gray-200">{d.ip}</dd>
                        </div>
                      ) : null}
                      {d.kind === 'onu' && d.oltId ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">OLT and port</dt>
                          <dd className="text-gray-200">
                            <Link href={'/dashboard/network/olts/' + d.oltId} className="text-blue-400 hover:text-blue-300">
                              {oltNames?.[d.oltId] ?? 'OLT'}
                            </Link>
                            {d.onuRef ? <span className="font-mono text-xs text-gray-400"> · {d.onuRef}</span> : null}
                          </dd>
                        </div>
                      ) : null}
                      {d.live?.phase ? (
                        <div>
                          <dt className="text-[11px] text-gray-500">State on the OLT</dt>
                          <dd className="text-gray-200">{d.live.phase}</dd>
                        </div>
                      ) : null}
                    </dl>
                  ) : d.kind === 'onu' && d.live?.online ? (
                    <p className="mt-1 text-xs text-gray-500">Light <Rx dbm={d.live.rx} /></p>
                  ) : null}
                  {!compact && p ? (
                    <p className="mt-3 text-[11px] text-gray-500">
                      {d.model && d.model.toUpperCase() !== 'GENERIC' && p.label.includes(d.model.replace(/^ZTE-/i, ''))
                        ? 'Picture is an illustration of the model; port positions may differ.'
                        : 'The exact model is not known, so this is a typical ' + p.label + '.'}
                    </p>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

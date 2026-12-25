import type { ReactNode } from 'react'

import type { Permission } from '@/lib/permissions'

/**
 * The Help section's guides. Steps only: what to click and what to enter.
 * Pictures are shown only for screens that belong to another company's
 * product (a Ubiquiti radio's page), kept in public/help/.
 */

export type HelpArticle = {
  slug: string
  title: string
  summary: string
  /** Who sees it: the permission the guide's own pages need. */
  permission: Permission
  body: ReactNode
}

const H2 = ({ children }: { children: ReactNode }) => (
  <h2 className="mt-8 text-lg font-semibold text-white first:mt-0">{children}</h2>
)
const H3 = ({ children }: { children: ReactNode }) => (
  <h3 className="mt-5 text-sm font-semibold text-white">{children}</h3>
)
const P = ({ children }: { children: ReactNode }) => <p className="mt-2 text-sm leading-relaxed text-gray-300">{children}</p>
const OL = ({ children }: { children: ReactNode }) => (
  <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-gray-300">{children}</ol>
)
const UL = ({ children }: { children: ReactNode }) => (
  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-gray-300">{children}</ul>
)
const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-white">{children}</b>

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="mt-3 overflow-x-auto rounded-lg border border-gray-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-gray-950/50 text-xs text-gray-400">
          <tr>{head.map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-gray-800">
              {r.map((c, j) => <td key={j} className="px-3 py-2 align-top text-gray-300">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const addDevices: HelpArticle = {
  slug: 'add-network-devices',
  title: 'Add network devices and Ubiquiti radios',
  summary: 'Add access points, customer radios, switches and backhaul links, and turn on signal readings for Ubiquiti radios.',
  permission: 'view_network_infrastructure',
  body: (
    <>
      <P>
        Routers are added under <B>Settings → Router tunnels</B>, and OLTs under <B>Network → OLTs</B>. Everything else is
        added under <B>Network → Devices</B>.
      </P>

      <H2>Before you start</H2>
      <UL>
        <li><B>The router the device sits behind is connected.</B> In Settings → Router tunnels, it shows <B>ISPMan login set</B>.</li>
        <li><B>The device has a fixed IP address</B>, such as 10.10.4.20.</li>
        <li><B>Your role allows managing the network.</B> If you do not see <B>Add device</B>, ask your company admin.</li>
      </UL>

      <H2>Add one device by hand</H2>
      <OL>
        <li>Go to <B>Network → Devices</B> and click <B>Add device</B>.</li>
        <li>Pick the <B>Type of device</B>: Access point / sector, Station (customer radio), Backhaul link, Switch or Other.</li>
        <li>Fill in the fields (below), then click <B>Add device</B>.</li>
        <li>In the device list, set its <B>Site</B> in the site column.</li>
      </OL>
      <Table
        head={['Field', 'What to enter', 'Example']}
        rows={[
          ['Name', 'What your team calls it', 'Tower 2 north sector'],
          ['Brand', <>The maker. Pick <B>Ubiquiti</B> for airMAX radios</>, 'Ubiquiti'],
          ['Model', 'The model printed on the device', 'LiteBeam 5AC'],
          ['IP address', 'The address you log in to it on', '10.10.4.20'],
          ['MAC address', 'From the label or the device’s main page', 'AA:BB:CC:DD:EE:FF'],
          ['Note', 'Where it is or what it serves', 'Feeds the town square'],
        ]}
      />
      <P>Only Name is required. Fill in the IP address to see the device’s readings.</P>

      <H2>Find devices on your network</H2>
      <P>Use this to add many devices at once.</P>
      <OL>
        <li>Go to <B>Network → Devices</B> and click <B>Find devices</B>.</li>
        <li>Wait for the list. <B>Your network</B> holds radios, switches and routers that belong to no customer.</li>
        <li>Tick the devices you want. <B>Select all</B> ticks a whole group.</li>
        <li>Check the <B>type</B> of each ticked device and correct it where needed.</li>
        <li>Click <B>Add selected</B>, then set each new device’s <B>Site</B> in the list.</li>
      </OL>
      <P>A router that cannot be reached shows a red line with its name and the reason. The other routers’ devices still appear.</P>

      <H2>Ubiquiti radios: turn on signal readings</H2>
      <P>
        This gives each Ubiquiti radio a live line in the device list: signal, connected stations and uptime. Add the radios
        first, with Brand <B>Ubiquiti</B> and an IP address.
      </P>

      <H3>Save the radios’ login</H3>
      <OL>
        <li>Go to <B>Network → Devices</B> and click <B>Radios &amp; SNMP</B>.</li>
        <li>
          Under <B>The radios’ login</B>, enter the admin <B>Login name</B> and <B>Password</B> your radios share, the{' '}
          <B>SSH port</B> (usually 22), your company name as <B>Contact</B>, and an <B>SNMP community</B> (leave it empty to
          have one made for you; avoid “public”).
        </li>
        <li>Click <B>Save</B>.</li>
        <li>If some radios use a different login, click <B>Add a login</B> under <B>Other logins</B> and enter it.</li>
      </OL>

      <H3>Turn on SNMP</H3>
      <OL>
        <li>In <B>Radios &amp; SNMP</B>, click <B>Check login</B> on a radio to confirm the login works.</li>
        <li>Tick the radios under <B>Ubiquiti radios</B>. Tick <B>Include customer radios</B> to see customer radios too.</li>
        <li>Click <B>Turn on SNMP now</B>, or <B>Tonight at 11 pm</B> to do it outside busy hours, then confirm with <B>Turn on SNMP</B>.</li>
        <li>Watch <B>What happened</B> at the bottom. Click <B>Refresh</B> to update it.</li>
      </OL>
      <P>Each radio then shows its readings in the device list within a few minutes.</P>

      <H3>A radio that will not take the login</H3>
      <P>
        Click <B>Manage</B> beside it and enter the login and SSH port that work on that radio, then click{' '}
        <B>Save and turn on SNMP</B>.
      </P>

      <H2>See the radios on an access point</H2>
      <OL>
        <li>In <B>Network → Devices</B>, find an access point with signal readings.</li>
        <li>Click its reading line. A pop-up lists every radio connected to it: name, signal, uptime and model.</li>
        <li>To add a picture of a model, click the picture box beside it and choose a photo. Every radio of that model shows it.</li>
      </OL>

      <H2>On the radio: SSH</H2>
      <P>SSH is on by default on Ubiquiti radios. To check it on a radio:</P>
      <OL>
        <li>Open the radio’s own page in a browser (its IP address) and log in.</li>
        <li>In the left-hand menu, click the <B>Services</B> icon (the sliders, just above the gear).</li>
        <li>Tick <B>SSH Server</B>. Leave <B>Server Port</B> at <B>22</B> and <B>Password Authentication</B> on.</li>
        <li>Click <B>Save Changes</B> at the bottom of the page.</li>
      </OL>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/help/airos-ssh-server.png"
        alt="airOS Services page: SSH Server ticked, server port 22, password authentication on"
        className="mt-3 w-full max-w-3xl rounded-lg border border-gray-800"
      />

      <H2>If it does not work</H2>
      <Table
        head={['What you see', 'What to do']}
        rows={[
          ['The radio refused the login', <>Click <B>Manage</B> and enter that radio’s login, or add it under <B>Other logins</B>.</>],
          ['Could not reach the radio (timed out)', 'Check the radio is powered and its IP address is correct.'],
          ['ISPMan cannot log in to the router this radio sits behind', <>Run the router’s setup command: <B>Settings → Router tunnels</B>, then <B>Get setup command</B>.</>],
          ['No Ubiquiti radios listed in Radios & SNMP', <>Set the device’s Brand to <B>Ubiquiti</B> and give it an IP address.</>],
          [<>No <B>Add device</B> button</>, 'Ask your company admin to allow network management for your role.'],
        ]}
      />
    </>
  ),
}

export const HELP_ARTICLES: HelpArticle[] = [addDevices]

export function helpArticle(slug: string): HelpArticle | undefined {
  return HELP_ARTICLES.find((a) => a.slug === slug)
}

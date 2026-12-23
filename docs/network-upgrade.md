# Network section upgrade (agreed 22 Dec 2026)

The owner asked for a complete upgrade of the Network section: smarter
discovery that maps the network, proper pictures for discovered equipment,
a topology view, and better Sites, Routers and OLT pages. Designed with
ChatGPT in the owner's "Sites Page Feedback" chat, from screenshots of the
current pages. This file is the agreed plan; build to it.

## Principles

- **Known, inferred, unknown.** Every device and link says how ISPMan knows
  it. A confidently drawn wrong map is worse than an incomplete one.
- **A graph, not a tree.** Networks have several gateways, rings and
  redundant links. Sites are physical places, not levels in the network.
- **Evidence per link** (neighbour announcement, bridge host table, radio
  station list, OLT table, a person). Manual corrections survive rescans; new
  evidence that contradicts one is flagged, never applied silently.
- **Management paths.** Each managed device records how ISPMan reaches it:
  through which router/tunnel, which address and protocol, which login, last
  success. Two routers can both have a 192.168.1.1; they are not one device.
- **Read-only by default.** Discovery reads tables and probes approved
  subnets only, rate-limited, per company. It never changes equipment.
- **Background jobs.** Discovery runs on the server; closing the page does
  not stop it.
- **Capability-driven.** A fixed-port OLT shows no card controls; Huawei does
  not show ZTE-only recovery tools.
- **Never break billing.** Discovery never touches cut-off, reconnection or
  existing OLT management. New pieces go behind a per-company switch:
  demo company first, then West Central, then the others.

## Pages (five)

| Page | What it is |
| --- | --- |
| Overview | The map: health strip on top, topology canvas, "Needs your help" rail. View toggle: Network, Sites, Geographic. On phones: a collapsible list, canvas on request, the rail as a bottom sheet. |
| Sites | Site cards with health, devices, customers; a site opens with tabs Equipment, Connections, Customers, Ports, Events, Settings. Equipment stays unassigned until a person confirms where it is. |
| Routers | Keep about 80% of today's page (it sets the visual standard). Rename heading to Routers; roles (gateway, core, distribution, management, several allowed); card and table views; WAN/LAN/management/uplink ports marked; click a port for its details and what is behind it; internet traffic apart from internal; stale data shown as stale; hardware faults (PSU) raised to Overview. Router tabs: Overview, Interfaces, Connected devices, Performance, Events, Settings. |
| OLTs | Hardware cards like Routers (table view kept): cards working, ONUs online / offline / waiting, last backup. OLT tabs: Overview, Cards and ports, ONUs, Outages, Backups and recovery, Events, Settings. |
| Devices | The single inventory: tabs Inventory, Discovered, Needs help, Scan history, Ignored. Infrastructure and customer equipment as separate filters. Bulk assign instead of a dropdown on every row. Every device, from any page, opens the same equipment panel. |

## Discovery

Sources, from every connected router: IP neighbours (MNDP/LLDP/CDP), ARP,
DHCP leases and servers, routes, interfaces, bridges and VLANs, bridge host
tables; radio station lists; OLT/ONU tables; SNMP system and bridge tables
where available; gentle ping and port checks on approved management subnets.
Maker from MAC is a hint, not an identification.

Experience: Start, Scanning (progress), Results (discovered / identified /
needs help), and guided help in plain words:

- Connect this router (its own one-line setup).
- Add login details (tested, stored encrypted).
- Choose how to reach it (which connected router).
- Identify this equipment (maker, model, type).
- Assign a site.
- Ignore this device.

Real layouts it must handle: a main DHCP router with management routers
behind it; several independent MikroTik gateways behind a switch with
management through the OLT; double NAT and separate management VLANs.

## Map

React Flow with ELK.js layout; benchmark with real inventories first.
Line styles: solid confirmed, dashed inferred, dotted management or logical,
red confirmed failure, grey unknown. Clicking a link shows its evidence and
when it was last checked. Progressive detail: overview (gateways, core,
site clusters), site (routers, OLTs, backhauls, APs), equipment (ports),
customer (ONUs, stations). Search, zoom, minimap, fit, collapse, filters,
offline-only.

## Pictures

A platform-wide hardware catalogue: maker, model, aliases, type, product
render (transparent WebP plus thumbnail), front-panel SVG, port and card
definitions, capabilities, image source. Renders are made by ISPMan in one
consistent style (like the router front panels); real photos only with
permission. Models used most across ISPMan companies get pictures first.
Generic silhouettes only when the model is unknown.

## What exists today (audit)

| Foundation | Today | Gap |
| --- | --- | --- |
| Devices | Three sources: `router_tunnels`, `olts`, `network_devices` (kind, brand, model, ip, mac, found_via, source); merged in `lib/network/inventory.ts` | No shared device id, no dedupe across routers, no serials |
| Interfaces | `network_ports` per router port (neighbour, macs behind, leads to site) | Routers only; no switch/radio ports |
| Management paths | `network_devices.found_via`, `radio_logins`, `radio_extra_logins`, OLT login fields | Not one model; no last-success per path |
| Observations | none (results overwrite) | Need history and evidence |
| Links | `device_links` (up/down, ports, medium, source auto/manual) and dismissed pairs | No evidence, confidence, last verified, conflict flag |
| Ignored | `network_device_dismissed` | Fine |
| Pictures | `public/equipment` (about 10 radios/OLTs, many ONUs), router front-panel SVGs, `radio_pictures` | No catalogue |

## Phases (each useful alone)

1. **Foundations.** Additive migrations: link evidence and confidence, last
   verified, conflict flag; observations table; management paths; hardware
   catalogue in code with what exists, plus silhouettes per type. Existing
   pages keep working.
2. **Smarter discovery.** More router tables, approved-subnet probes, model
   identification, background job with progress, "needs help" items.
3. **Devices and Sites.** Shared equipment panel with pictures, inventory tabs,
   site detail tabs, discovery results.
4. **Overview map.** React Flow + ELK, evidence-based links, manual fixes,
   site grouping, mobile list.
5. **Routers and OLTs.** Hardware cards for OLTs, router roles, port details,
   capability-driven tabs.
6. **Diagnostics.** Outage correlation, upstream failure, customer impact.

Each phase: screenshots to ChatGPT in the same chat for review before it is
called done.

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

---

# Phase 2–3 specs and the OLT configuration track (ChatGPT, 23 Dec 2026)

ChatGPT leads the design (owner, 23 Dec). Summary of what was agreed; build to it.

## Outlines (fallback pictures)
Keep the style. Changes: no status light baked into any outline (status is
always live); backhaul = two facing radios with a link; OLT = round optical
ports on the cards; ONU without antennas. Must read at 32, 48 and 96 px.

## Phase 2 — discovery
One engine, many entry points: Overview (button, status, Needs your help
rail), Devices (results, history), Sites (this site), Routers (through this
router), equipment panel (retry identification, test access).

Engine order: read routers → neighbours, routes, ARP, DHCP, bridges, VLANs →
match against known equipment → identify new → read reachable radios,
switches, OLTs → connections → check access and make help items. Active
probing only on approved management ranges.

Screens:
1. Start (modal): "Discover your network" / "Find equipment, identify models
   and learn how your network is connected." Checks: N routers available, N
   approved management networks, "No equipment settings will be changed".
   Where: All connected routers (recommended) / A specific router. Advanced
   options folded. Button: Start discovery.
2. Progress: "Discovering your network", started X ago, live counts (devices
   found, identified, connections found), stages Reading your routers /
   Finding equipment / Identifying equipment models / Mapping connections /
   Checking management access, each Waiting / In progress / Complete. "You can
   leave this page. Discovery will continue in the background." Stop
   discovery / Continue working. No percentage.
   States: Queued "Discovery is waiting to start", Running "Discovering your
   network", Completed "Discovery complete", Partial "Discovery complete —
   some equipment could not be reached", Failed "Discovery could not finish",
   Cancelled "Discovery stopped". Keep observations from stopped/failed runs.
3. Results: "Discovery complete", N routers checked, counts (equipment found,
   new, already known, need your help), What ISPMan learned (models
   identified, connections found, connections need review). Buttons: Review
   new equipment / View network map. Lives under Devices → Discovery history.
   Safe facts update by themselves (last seen, verified model, addresses);
   never overwrite sites, confirmed connections, access settings or identity.

Needs your help: permanent, one item per device per problem, evidence updated
until resolved, never duplicated per scan; every fix has "Do this later".
Overview rail shows top five groups; Devices → Needs help shows all.
Problems → fix → button: downstream router found → connect it → Connect
router; login required → choose or enter, test → Test and save; unreachable →
choose router and address, test → Test connection; unknown model → hints,
catalogue search, type → Confirm equipment; possible duplicate → side by side
→ Merge devices; unverified connection → confirm/correct → Confirm
connection; conflicting connection → "Has X moved?" current vs new, "Your
existing connection has not been changed." Keep existing / Correct manually /
Decide later; missing site → Assign site.

Acceptance before Phase 3: runs after the browser closes; same device via
several routers not duplicated; overlapping private ranges not merged;
downstream routers offered for setup; confirmed links survive rescans; one
persistent review item per conflict; partial scans keep observations; unknown
gear gets the right outline; access paths testable alone; billing untouched.

## Phase 3 — Devices page and the one equipment panel
Devices: header counts (equipment, online, offline, need help); tabs
Inventory / Newly discovered / Needs help / Discovery history / Ignored;
search; filters Infrastructure|Customer, type, site, status. Table: Device
(thumb, name, maker+model), Type, Site, Address, Status (online, offline,
unchecked, stale, setup required), Last checked, actions menu. MAC, firmware,
serial live in the panel. Bulk: site, type, approve, monitor, ignore.
Panel: right drawer 480–560 px (full screen on phone), same everywhere.
Header: name, maker+model, status, type · site, address; buttons Manage
device / Show on map / Refresh. Tabs Overview / Connections / Access /
History. Wording: neighbour → "Equipment reported this connection"; bridge
host → "Equipment was seen through this port"; manual → "Confirmed by you";
confirmed → "Confirmed connection"; inferred → "Possible connection";
unknown → "Connection not yet known"; conflict → "Connection needs review";
management path → "How ISPMan reaches this device"; sightings → "Where this
equipment has been seen". Technical details folded. Access (management
path) and Connections (physical) are separate tabs.

## OLT configuration track (parallel)
Brands first: Huawei, ZTE, V-SOL, C-Data. One interface, per-brand adapters:
readConfiguration, getCapabilities, validateChange, generateCommands,
createBackup, applyChange, verifyChange, generateRollback, saveConfiguration.
Capabilities by maker, model, firmware and installed hardware.
OLT tabs: Overview, ONUs, Cards & Ports, Uplinks & VLANs, Service Profiles,
Outages, Backups, Tools, Settings.
Every change: read current → validate → preview (plain summary + exact
commands) → backup → apply → verify → save + audit. Risk levels read-only /
low / moderate / high (admin approval, impact preview) / critical
(maintenance window, recovery path). One job per OLT at a time; recheck
before apply; abort if backup fails; no secrets in previews or logs; never
blindly retry after a timeout; stop dependents on failure. No promise of
universal undo: Undo available / Recovery required / Manual recovery required.
Profiles: show how many ONUs use one; offer "Create a copy"; ISPMan plans map
to brand-specific profiles. Firmware upgrades later, not first release.
Stages: A adapter + safety engine; B read and compare; C ONU daily operations;
D profiles, uplinks, VLANs; E initial setup and bulk; F migration and recovery.
Start with an audit of the existing brand adapters and firmware versions.

## OLT track — Stage A audit (23 Dec 2026)

What the drivers (lib/olt/*.ts, interface OltDriver in lib/olt/types.ts) do today:

| Brand | Reads | ONU changes | OLT settings it can plan (planChange) | Settings run on a real unit |
| --- | --- | --- | --- | --- |
| ZTE (C320) | cards, uplinks, VLANs, PON ports, speed profiles, ONUs, ONU detail, learn setup | authorise, reboot, remove, enable/disable, rename, service (VLAN), speed, Wi-Fi password, ACS | VLAN add/remove, uplink VLAN add/remove, uplink mode/PVID, port description, PON on/off, speed add/remove | Yes (West Central, Ezmze) |
| Huawei (MA5800) | cards, ONUs | read-only (writes off) | VLAN add/remove, PON on/off, description, speed add/remove | No |
| V-SOL | ONUs | read-only | none | No |
| C-Data (FD1608S) | uplinks, VLANs, ONUs | authorise, actions | VLAN add/remove, uplink VLAN add/remove, speed add/remove | No (read from a real config only) |

Already in place that the spec asks for: every settings change is planned on
the server from the OLT's current state (nothing typed in a browser is sent
as a command), with its commands and its undo shown first; refusal when a
change would cut off management or strand customers; backups and card
recovery jobs (lib/olt/jobs.ts) for ZTE.

Gaps against the spec, in build order:
1. Safety engine around every change: one job per OLT, recheck just before
   applying, backup first (abort if it fails), verify by reading back, risk
   level per change, recovery state (Undo available / Recovery required /
   Manual recovery required), audit with secrets removed.
2. Read and compare: running config per brand, compare two backups.
3. ONU daily work for all four brands: replace (move service to a new
   serial), move to another port/OLT, suspend/restore, bulk changes.
4. Profiles: line/service profiles (Huawei DBA/line/service profiles, ZTE
   T-CONT/traffic/gemport, V-SOL and C-Data equivalents), usage counts, copy,
   ISPMan plan → brand profile mapping.
5. Uplinks & VLANs and PON settings for Huawei, V-SOL, C-Data (ZTE done).
6. New-OLT guided setup and bulk configuration.
Huawei, V-SOL and C-Data writes stay off per OLT until tested on a real unit
with the owner's go-ahead (no test units of those brands yet).

## ChatGPT review of Phase 3 (23 Dec): 8.5/10, Phase 4 and OLT Stage A approved
Phase 3 fixes: KPI numbers coloured (online green, offline red, help amber,
total neutral) and clickable as filters; add "Not checked"; total labelled
Infrastructure; discovery summary shows the split ("33 devices · 13
infrastructure · 20 customer devices"); pictures in a 48×40 contrasting box;
"Since" → "Status since"; Discover devices always in the page header.
Panel: ~100 px picture, type metrics row (stations, uptime, down, up) with
"Live measurements are not available" when none; Manage device; Show on map
once Phase 4 exists; no blank tab — empty Connections says "Connections not
yet known / ISPMan has not confirmed how this equipment is connected to your
network." with Add connection and Discover again; missing connection never
read as disconnected.

Phase 4 first release (a visualisation and correction tool, not
configuration): Overview = the map; header counts (equipment, known
connections, routers to connect, last scan); views Topology / By site
(Geographic later); Needs your help rail. Nodes: picture, name, model,
status, one metric (router traffic, switch active ports, OLT ONUs
online/authorised, AP stations, backhaul signal, site online/total); click
opens the one equipment panel. Lines: solid confirmed, dashed possible, amber
on conflict, wireless symbol on wireless, no line when unknown, management
paths as a separate optional overlay; never draw an ARP/DHCP sighting as a
physical link; clicking a line shows evidence, ports, confidence, last
checked, confirm/correct. Scale: infrastructure by default, customer gear
collapsed into groups, sites collapsible, offline-only filter, search focuses
a node, node positions kept across scans, layout recalculated only on request
or for new nodes, ELK off the main thread. Unmapped equipment area for gear
with no known connection. Phones: full-screen map plus a list view.
Later: geographic map, live traffic on links, outage impact, configuration
from the canvas.

OLT order (revised): A shared safety engine (built and proven on ZTE first,
every existing write routed through it); B read and compare configs, model
and firmware capability detection; C daily ONU operations; D profiles with
usage counts; E uplinks and VLANs for Huawei/V-SOL/C-Data; F new-OLT setup;
G advanced recovery. Release per brand/model/firmware as each is tested.
Safety engine adds: per-OLT lock; stale-plan protection (regenerate if the
OLT changed after preview); backup verified readable before going on;
execution journal (succeeded / failed / uncertain per command); read state
before any retry after a timeout; verify config and service; decide whether
rollback is safe before trying; after a server restart, recover jobs without
replaying commands. Capability states shown per OLT: supported and tested,
read-only, untested, not supported by ISPMan, not supported by the hardware.

## Phase 4 review (ChatGPT, 23 Dec 2026) and what was done

Score 8/10 (functionality 9, visual 7). Applied the same day:
- Nodes 216px, hardware picture (wide panel for routers/switches/OLTs, square for radios), 13px name, 11px model/status; semantic zoom in three levels; selected 2px blue; offline red border.
- Lines: rounded right-angle, 2px, no arrowheads; confirmed solid slate, possible dashed slate, conflict amber with a warning label, access dotted blue; 18px hit area; selected 3px blue; port names on selection or close zoom. Colour never follows equipment health.
- Edit map mode: moving and connecting only there.
- Health strip replaces KPI cards; map fills the screen; full screen; dotted grid; minimap over 60 nodes; customer equipment and access paths off by default; Arrange automatically behind More, confirmed when places were moved by hand.
- Side panel 288px, collapsible; health counts; coverage = infrastructure with at least one known connection; problems focus their equipment; legend folds after the first visit; phones get a Needs help sheet.

West Central: ChatGPT says roll out now as a controlled beta, not to every ISP. Checklist: discovery read-only; tenant isolation and permissions; map with all equipment; customer grouping; no invented connections; the five extra routers; manual connections survive scans; phone performance; switching the feature off restores the old pages; watch discovery failures and server load.
WCN map data measured 23 Dec: 349 rows, 58 infrastructure nodes, 17 with a known connection (29%), 291 customer devices not drawn (parent unknown), 14 links, built in about 0.4s, 29 KB.

Phase 4.1 (before Phase 5): the five extra MikroTik routers; switch forwarding tables; AP station MACs to customer radios; both ends of backhaul links; ONU-to-OLT grouping without inventing splitters; equipment behind secondary routers and management VLANs.

"""Draws MikroTik front panels in the same style as public/routers/*.svg (live ports: one <g class="network-port"> per interface).
Run: python3 scripts/make-router-panels.py  (writes the panels listed in PANELS)."""
import os
OUT = os.path.join(os.path.dirname(__file__), '..', 'public', 'routers')
STYLE = ('.network-port{cursor:pointer}.network-port[data-state="up"] .port-led{fill:#25d366}.network-port[data-state="down"] .port-led{fill:#77818a}'
         '.network-port[data-state="disabled"] .port-led{fill:#f59e0b}.network-port[data-state="unknown"] .port-led{fill:#6b7473}'
         '.network-port:hover .port-outline,.network-port:focus .port-outline{stroke:#38a8ff}.network-port[data-state="up"] .port-outline{stroke:#25d366;stroke-opacity:.8}'
         '.network-port[data-state="disabled"] .port-outline{stroke:#f59e0b;stroke-opacity:.8}')
DARK = dict(b0='#4b4d4f', b1='#303234', b2='#222426', edge='#17191b', ink='#c7cbd0')
WHITE = dict(b0='#fbfbfa', b1='#ecedeb', b2='#d9dbd8', edge='#a9aca9', ink='#4a4f53')

def t(x, y, s, size=9, ink='#c7cbd0', anchor='middle', extra=''):
    return f'<text x="{x}" y="{y}" font-family="Arial, sans-serif" font-size="{size}" text-anchor="{anchor}" fill="{ink}"{extra}>{s}</text>'

def rj45(name, x, y, speed, ink, label, flip=False):
    w, h = 73, 40
    pins = ''.join(f'<rect x="{x+16.79+i*5.33:.2f}" y="{y+(h-13.8 if flip else 4)}" width="2.555" height="8.8" rx="0.2" fill="#9b884c" />' for i in range(8))
    if flip:
        sock = f'<path d="M{x+3} {y+h-3} H{x+70} V{y+7} H{x+48.91} V{y+3} H{x+24.09} V{y+7} H{x+3} Z" fill="url(#socket)" stroke="#343a39" stroke-width=".7"/>'
        led_y = y + h - 5
    else:
        sock = f'<path d="M{x+3} {y+3} H{x+70} V{y+33} H{x+48.91} V{y+37} H{x+24.09} V{y+33} H{x+3} Z" fill="url(#socket)" stroke="#343a39" stroke-width=".7"/>'
        led_y = y + 2
    g = (f'<g id="port-{name}" class="network-port" data-interface="{name}" data-state="unknown" data-port-type="rj45" data-max-speed-mbps="{speed}" role="group" aria-label="{name}">'
         f'<title>{name} — {speed} Mbps maximum</title><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="1.5" fill="url(#metal)" stroke="#646b6b" />{sock}{pins}'
         f'<rect x="{x+65}" y="{led_y}" width="5" height="3" rx="0.6" fill="#6b7473" class="port-led"/>'
         f'<rect x="{x-0.7}" y="{y-0.7}" width="{w+1.4}" height="{h+1.4}" rx="2" fill="none" stroke="none" class="port-outline" stroke-width="2" pointer-events="none"/>'
         f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="1" fill="transparent" class="port-hit"/></g>')
    return g + (t(x + w / 2, (y - 4) if flip else (y + h + 9), label, 9, ink) if label else '')

def sfp(name, x, y, speed, ink, label, kind='sfp+'):
    w, h = 62, 32
    pins = ''.join(f'<rect x="{x+5+i*10.4:.1f}" y="{y+5}" width="1" height="4" rx="0" fill="#7a785a" />' for i in range(5))
    g = (f'<g id="port-{name}" class="network-port" data-interface="{name}" data-state="unknown" data-port-type="{kind}" data-max-speed-mbps="{speed}" role="group" aria-label="{name}">'
         f'<title>{name} — {speed} Mbps maximum</title><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="1.5" fill="url(#metal)" stroke="#646b6b" />'
         f'<rect x="{x+3}" y="{y+3}" width="56" height="26" rx="1" fill="#171c1b" stroke="#343b38" /><rect x="{x+5}" y="{y+5}" width="52" height="22" rx="1" fill="#252e29" />{pins}'
         f'<rect x="{x+17.36}" y="{y+27}" width="27.28" height="2" rx="0" fill="#656d69" /><rect x="{x+54}" y="{y+2}" width="5" height="3" rx="0.6" fill="#6b7473" class="port-led"/>'
         f'<rect x="{x-0.7}" y="{y-0.7}" width="{w+1.4}" height="{h+1.4}" rx="2" fill="none" stroke="none" class="port-outline" stroke-width="2" pointer-events="none"/>'
         f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="1" fill="transparent" class="port-hit"/></g>')
    return g + t(x + w / 2, y + h + 9, label, 9, ink)

def dc(x, y, ink, label):
    return (f'<circle cx="{x}" cy="{y}" r="8" fill="#171a1b" stroke="#949a9a" /><circle cx="{x}" cy="{y}" r="2" fill="#9ea3a2" />' + t(x, y + 24, label, 7, ink))

def usb(x, y, ink):
    return (f'<rect x="{x}" y="{y}" width="40" height="20" rx="1" fill="url(#metal)" stroke="#737b7b" /><rect x="{x+3}" y="{y+3}" width="34" height="14" rx="1" fill="#16191b" />'
            f'<rect x="{x+5}" y="{y+10}" width="30" height="4" rx="1" fill="#327fc2" />' + t(x + 20, y + 30, 'USB', 7, ink))

def panel(pid, title, width, height, theme, parts, brand_x=52, sub=''):
    c = theme
    head = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" role="img" aria-label="{title} front panel">'
            f'<title>{title} front panel</title><style>{STYLE}</style><defs><linearGradient id="body" x2="0" y2="1"><stop stop-color="{c["b0"]}"/><stop offset=".5" stop-color="{c["b1"]}"/>'
            f'<stop offset="1" stop-color="{c["b2"]}"/></linearGradient><linearGradient id="metal" x2="0" y2="1"><stop stop-color="#f0f1ef"/><stop offset=".48" stop-color="#999e9e"/>'
            f'<stop offset="1" stop-color="#d8dbd9"/></linearGradient><linearGradient id="socket" x2="0" y2="1"><stop stop-color="#101416"/><stop offset="1" stop-color="#303a32"/></linearGradient></defs>'
            f'<rect x="8" y="3" width="{width-16}" height="{height-6}" rx="4" fill="url(#body)" stroke="{c["edge"]}" />'
            + t(brand_x, 25, 'MikroTik', 19, c['ink'], 'start', ' font-weight="700" font-style="italic"') + t(brand_x, 37, sub, 8, c['ink'], 'start')
            + f'<circle cx="{brand_x}" cy="{height-40}" r="3" fill="#77828b" />' + t(brand_x, height - 16, 'PWR', 7, c['ink']))
    return pid, head + ''.join(parts) + '</svg>'

def rb750pr2():
    c = WHITE; ink = c['ink']; parts = [dc(110, 58, ink, '8-30 V'), usb(140, 48, ink)]
    x = 210
    for i in range(1, 6):
        parts.append(rj45(f'ether{i}', x, 39, 100, ink, ('PoE in / 1' if i == 1 else f'PoE out / {i}')))
        x += 84
    return panel('rb750pr2', 'hEX PoE lite (RB750Pr2)', 640, 100, c, parts, sub='hEX PoE lite')

def rb960pgs():
    c = WHITE; ink = c['ink']; parts = [dc(110, 58, ink, '8-57 V')]
    x = 140
    for i in range(1, 6):
        parts.append(rj45(f'ether{i}', x, 39, 1000, ink, ('PoE in / 1' if i == 1 else f'PoE out / {i}')))
        x += 84
    parts.append(sfp('sfp1', x + 6, 43, 1000, ink, 'SFP', 'sfp'))
    return panel('rb960pgs-pb', 'PowerBox Pro (RB960PGS-PB)', x + 100, 100, c, parts, sub='PowerBox Pro')

def crs318():
    c = DARK; ink = c['ink']; parts = [dc(110, 70, ink, '48-57 V')]
    x = 140
    for col in range(8):
        top, bot = 2 * col + 1, 2 * col + 2
        parts.append(rj45(f'ether{top}', x, 22, 1000, ink, str(top), flip=False).replace(f'<text x="{x+36.5}" y="71"', f'<text x="{x+36.5}" y="1000"'))
        parts.append(rj45(f'ether{bot}', x, 66, 1000, ink, ''))
        parts.append(t(x + 36.5, 16, str(top), 8, ink))
        parts.append(t(x + 36.5, 117, str(bot), 8, ink))
        x += 78 + (14 if col == 3 else 0)
    parts.append(sfp('sfp-sfpplus1', x + 14, 26, 10000, ink, 'SFP+ 1'))
    parts.append(sfp('sfp-sfpplus2', x + 14, 70, 10000, ink, 'SFP+ 2'))
    parts.append(t(x - 300, 128, 'PoE out 1-16', 8, ink))
    return panel('crs318-16p-2s-plus', 'CRS318-16P-2S+', x + 100, 134, c, parts, sub='CRS318-16P-2S+')

PANELS = [rb750pr2, rb960pgs, crs318]
if __name__ == '__main__':
    for f in PANELS:
        pid, svg = f()
        open(os.path.join(OUT, pid + '.svg'), 'w').write(svg)
        print(pid, len(svg))

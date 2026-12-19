import { tenantClient } from '@/lib/supabase/tenant'

/**
 * The hotspot sign-in page, downloaded once by the router into its hotspot
 * folder as login.html (lib/hotspot/router.ts). The router fills in the
 * $(...) parts each time it shows the page.
 *
 * One box for a code: the code is both the username and the password, so the
 * page sends it as both. Customers with a username and password of their own
 * open the second form. Plain HTML and a few lines of script, so it works on
 * the oldest phone and needs nothing from the internet before sign-in.
 */

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/\$/g, '&#36;')

function page(name: string): string {
  const n = esc(name)
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="pragma" content="no-cache"><meta http-equiv="expires" content="-1">
<title>${n} Wi-Fi</title>
<style>
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:20px}
.card{width:100%;max-width:360px;background:#1e293b;border-radius:16px;padding:28px 24px}
h1{margin:0 0 4px;font-size:22px}p{margin:0 0 20px;color:#94a3b8;font-size:15px}
label{display:block;font-size:14px;color:#cbd5e1;margin:0 0 6px}
input{width:100%;font-size:22px;padding:12px 14px;border-radius:10px;border:1px solid #475569;background:#0f172a;color:#fff;margin-bottom:14px;letter-spacing:2px}
input.plain{letter-spacing:0;font-size:17px}
button{width:100%;font-size:17px;font-weight:600;padding:13px;border:0;border-radius:10px;background:#d97706;color:#fff}
.err{background:#7f1d1d;color:#fecaca;border-radius:10px;padding:10px 12px;font-size:14px;margin-bottom:16px}
a{color:#fbbf24;font-size:14px}.switch{text-align:center;margin-top:16px}.hide{display:none}
</style></head><body><div class="card">
<h1>${n}</h1><p>Type the code from your card to get online.</p>
$(if error)<div class="err">$(error)</div>$(endif)
<form id="code" action="$(link-login-only)" method="post" onsubmit="var c=this.c.value.replace(/\\s+/g,'').toLowerCase();this.username.value=c;this.password.value=c;return c.length>0">
<input type="hidden" name="dst" value="$(link-orig)"><input type="hidden" name="popup" value="false">
<input type="hidden" name="username"><input type="hidden" name="password">
<label for="c">Code</label><input id="c" name="c" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" autofocus>
<button type="submit">Get online</button>
</form>
<form id="login" class="hide" action="$(link-login-only)" method="post">
<input type="hidden" name="dst" value="$(link-orig)"><input type="hidden" name="popup" value="false">
<label for="u">Username</label><input id="u" class="plain" name="username" autocomplete="username" autocapitalize="none">
<label for="p">Password</label><input id="p" class="plain" name="password" type="password" autocomplete="current-password">
<button type="submit">Sign in</button>
</form>
<div class="switch"><a href="#" onclick="var a=document.getElementById('code'),b=document.getElementById('login'),h=a.className=='hide';a.className=h?'':'hide';b.className=h?'hide':'';this.innerHTML=h?'I have a username and password':'I have a code';return false">I have a username and password</a></div>
</div></body></html>`
}

export async function GET(_req: Request, ctx: { params: Promise<{ company: string }> }) {
  const { company } = await ctx.params
  const key = decodeURIComponent(company)
  const db = tenantClient()
  const q = /^\d+$/.test(key)
    ? db.from('companies').select('name').eq('id', Number(key))
    : db.from('companies').select('name').eq('slug', key)
  const { data } = await q.maybeSingle()
  const name = (data as { name?: string } | null)?.name ?? 'Wi-Fi'
  return new Response(page(name), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
}

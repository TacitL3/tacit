// shared nav, footer, toasts, formatting
export const $ = (id) => document.getElementById(id), api = (p, d) => fetch(p, d ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) } : undefined).then((r) => r.json());
export const tct = (v) => (Number(v) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 6 });
export const n = (x) => (+x || 0).toLocaleString('en-US');
export const short = (h, a = 8, b = 6) => (h ? h.slice(0, a) + '…' + h.slice(-b) : '');
export const ago = (ts) => { if (!ts) return ''; const s = Math.max(0, (Date.now() - ts) / 1000); return s < 60 ? Math.floor(s) + 's ago' : s < 3600 ? Math.floor(s / 60) + 'm ago' : s < 86400 ? Math.floor(s / 3600) + 'h ago' : Math.floor(s / 86400) + 'd ago'; };
export function toast(m, err) { const t = document.createElement('div'); t.className = 'toast' + (err ? ' err' : ''); t.textContent = m; document.body.appendChild(t); setTimeout(() => t.remove(), 3600); }
export const copy = (v, what) => navigator.clipboard.writeText(v).then(() => toast((what || 'copied') + ' copied'));
// the mark: a ring of sixteen, one of them yours
export const MARK = (s = 30) => { let d = ''; for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2 - Math.PI / 2; d += `<circle cx="${(20 + Math.cos(a) * 15.5).toFixed(2)}" cy="${(20 + Math.sin(a) * 15.5).toFixed(2)}" r="${i === 2 ? 3.1 : 1.9}" fill="${i === 2 ? '#eafff9' : 'url(#tg)'}"/>`; }
  return `<svg width="${s}" height="${s}" viewBox="0 0 40 40" aria-hidden="true"><defs><linearGradient id="tg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#97fce4"/><stop offset="1" stop-color="#1fa391"/></linearGradient></defs>${d}<path d="M13.5 14.5h13v3.2h-4.8V27h-3.4v-9.3h-4.8Z" fill="url(#tg)"/></svg>`; };
const XI = '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M18.9 1.2h3.700l-8 9.200 9.400 12.400h-7.400l-5.800-7.600-6.600 7.600H.5l8.600-9.800L.1 1.200h7.600l5.200 6.900 6-6.900Zm-1.300 19.400h2L6.500 3.300H4.300l13.300 17.300Z"/></svg>';
const GI = '<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5a12 12 0 0 0-3.800 23.400c.6.1.8-.3.8-.6v-2.200c-3.300.7-4-1.400-4-1.400-.6-1.400-1.400-1.800-1.400-1.800-1.100-.7.1-.7.1-.7 1.200.1 1.800 1.200 1.800 1.200 1.100 1.800 2.800 1.300 3.500 1 .1-.8.4-1.300.8-1.600-2.700-.3-5.500-1.300-5.500-5.900 0-1.300.5-2.400 1.200-3.200-.1-.3-.5-1.500.1-3.200 0 0 1-.3 3.300 1.200a11.500 11.500 0 0 1 6 0c2.300-1.500 3.300-1.200 3.300-1.200.7 1.700.2 2.900.1 3.200.8.8 1.200 1.900 1.200 3.200 0 4.600-2.800 5.600-5.500 5.900.4.4.8 1.100.8 2.200v3.300c0 .3.2.7.8.6A12 12 0 0 0 12 .5Z"/></svg>';
export const SYM = ['TACIT', 'tUSD', 'tHYPE'];
export const LINKS = [['/', 'Home'], ['/dex', 'DEX'], ['/wallet', 'Wallet'], ['/explorer', 'Explorer'], ['/settlement', 'Settlement'], ['/docs', 'Docs']];
export function chrome() {
  const h = document.createElement('header'); h.className = 'nav';
  const here = location.pathname.replace(/\/$/, '') || '/';
  h.innerHTML = `<a class="logo" href="/">${MARK(30)}<span>TACIT</span></a><nav>${LINKS.filter(([u]) => u !== '/').map(([u, t]) => `<a href="${u}" class="${here.startsWith(u) ? 'on' : ''}">${t}</a>`).join('')}</nav><span class="sp"></span><span class="pill h"><span class="dot"></span><span id="navH">testnet</span></span><span id="soc" class="row" style="gap:8px"></span><a class="btn pri sm" href="/wallet" style="padding:10px 16px;font-size:13.5px">Open Wallet</a><button class="burger" aria-label="menu">menu</button>`;
  document.body.prepend(h); h.querySelector('.burger').onclick = () => h.classList.toggle('open');
  const f = document.createElement('footer'); f.className = 'foot';
  f.innerHTML = `<div class="wrap"><a class="logo" href="/">${MARK(26)}<span>TACIT</span></a><p>The private layer 3 on Elysium. Ring of 16, one-time addresses, sealed amounts. No bridge: the settlement contract stores hashes and holds no funds.</p><div class="ret" id="fsoc"><a href="/dex">DEX</a><a href="/docs">Docs</a><a href="/explorer">Explorer</a><a href="/settlement">Settlement</a></div></div>`;
  document.body.appendChild(f);
  const tick = () => api('/api/stats').then((s) => { if (s && s.height != null) $('navH').textContent = 'block #' + n(s.height); }).catch(() => {}); tick(); setInterval(tick, 5000);
  api('/api/config').then((c) => { $('soc').innerHTML = (c.github ? `<a class="ico" href="${c.github}" target="_blank" rel="noopener" aria-label="TACIT on GitHub">${GI}</a>` : '') + (c.x ? `<a class="ico" href="${c.x}" target="_blank" rel="noopener" aria-label="TACIT on X">${XI}</a>` : '');
    $('fsoc').innerHTML += (c.github ? `<a href="${c.github}" target="_blank" rel="noopener">GitHub</a>` : '') + (c.x ? `<a href="${c.x}" target="_blank" rel="noopener">X</a>` : ''); }).catch(() => {});
  return h;
}
export const IMPORTMAP = { imports: { '@noble/curves/ed25519': '/vendor/curves/esm/ed25519.js', '@noble/hashes/sha3': '/vendor/hashes/esm/sha3.js', '@noble/hashes/sha512': '/vendor/hashes/esm/sha512.js', '@noble/hashes/utils': '/vendor/hashes/esm/utils.js' } };

// Snimci ekrana recepcije na stagingu (Chrome headless preko CDP, bez zavisnosti). Sesija iz staging-login.mjs.
// Upotreba: node scripts/staging-screenshots.mjs [--web http://192.168.1.199:4202] [--api http://192.168.1.199:4200] [--out docs/screenshots]
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
const web = opt('web', 'http://192.168.1.199:4202');
const api = opt('api', 'http://192.168.1.199:4200');
const out = opt('out', 'docs/screenshots');
const cookie = readFileSync(join(homedir(), 'hotel-staging-session.txt'), 'utf8').trim();
const [cname, cvalue] = [cookie.split('=')[0], cookie.slice(cookie.indexOf('=') + 1)];
mkdirSync(out, { recursive: true });

const get = async (p) => (await fetch(`${api}${p}`, { headers: { cookie } })).json();
const list = await get('/reservations?status=confirmed&q=Jovanovi%C4%87');
const inHouse = await get(`/reservations/${list[0].id}`);
const resId = inHouse.id;
const stayId = inHouse.stays[0].id;

const SHOTS = [
  ['01-kalendar', '/kalendar'],
  ['03-rezervacija', `/rezervacije/${resId}`],
  ['04-folio-placanje', `/folio/${stayId}`],
  ['05-cenovnik', '/podesavanja/cene'],
  ['07-poslovni-dan', '/poslovni-dan'],
];
const SIZES = { desktop: [1440, 900, false], mobile: [390, 844, true] };
const MOBILE = ['01-kalendar', '03-rezervacija', '04-folio-placanje'];

const chrome = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'][0];
const proc = spawn(chrome, ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'hotel-shot-'))}`, '--hide-scrollbars', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 40 && !target; i++) {
  await new Promise((r) => setTimeout(r, 500));
  try { target = (await (await fetch('http://127.0.0.1:9333/json')).json()).find((t) => t.type === 'page'); } catch { /* chrome se još diže */ }
}
if (!target) { proc.kill(); throw new Error('Chrome se nije podigao'); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });

await send('Network.enable');
await send('Network.setCookie', { name: cname, value: cvalue, url: web });
// Upozorenje o licenci (grejs period) se skriva na snimcima; sve ostalo je nepromenjeno.
const HIDE = `[...document.querySelectorAll('body *')].filter(e=>/^Licenca je/.test(e.textContent.trim())&&e.children.length<=2).forEach(e=>e.style.display='none')`;
for (const [kind, [w, h, mobile]] of Object.entries(SIZES)) {
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
  for (const [name, path] of SHOTS) {
    if (mobile && !MOBILE.includes(name)) continue;
    await send('Page.navigate', { url: web + path });
    await new Promise((r) => setTimeout(r, 4000));
    await send('Runtime.evaluate', { expression: HIDE });
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const file = join(out, `${name}-${kind}.png`);
    writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
    console.log('OK', file);
  }
}
ws.close();
proc.kill();

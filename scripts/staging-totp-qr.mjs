// Prikazuje otpauth:// adresu kao QR kod u terminalu. Bez mreže, bez fajlova, bez ispisa same adrese.
// Upotreba: node scripts/staging-totp-qr.mjs   (adresa se unosi na skriveni prompt)
// Enkoder: bajtovni režim, nivo ispravke L, verzije 1-9 (do 230 bajtova), bez zavisnosti.
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const RAW = [26, 44, 70, 100, 134, 172, 196, 242, 292];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2];
const ECLEN = [7, 10, 15, 20, 26, 18, 20, 24, 30];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46]];

function gfMul(a, b) {
  let r = 0;
  for (let i = 7; i >= 0; i--) {
    r = (r << 1) ^ ((r >>> 7) * 0x11d);
    r ^= ((b >>> i) & 1) * a;
  }
  return r & 0xff;
}
function rsRemainder(data, d) {
  const gen = new Array(d).fill(0);
  gen[d - 1] = 1;
  let root = 1;
  for (let i = 0; i < d; i++) {
    for (let j = 0; j < d; j++) {
      gen[j] = gfMul(gen[j], root);
      if (j + 1 < d) gen[j] ^= gen[j + 1];
    }
    root = gfMul(root, 2);
  }
  const res = new Array(d).fill(0);
  for (const b of data) {
    const f = b ^ res.shift();
    res.push(0);
    for (let i = 0; i < d; i++) res[i] ^= gfMul(gen[i], f);
  }
  return res;
}
const bit = (v, i) => ((v >>> i) & 1) === 1;

/** Returns a 2D array of booleans (true = dark module). */
export function qrMatrix(text) {
  const bytes = [...Buffer.from(text, 'utf8')];
  let ver = 0;
  for (let v = 1; v <= 9; v++) {
    if (bytes.length <= RAW[v - 1] - BLOCKS[v - 1] * ECLEN[v - 1] - 2) { ver = v; break; }
  }
  if (!ver) throw new Error('Adresa je predugačka za ovaj enkoder (najviše 230 bajtova).');
  const dataCw = RAW[ver - 1] - BLOCKS[ver - 1] * ECLEN[ver - 1];
  const bits = [];
  const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, 8);
  bytes.forEach((b) => push(b, 8));
  push(0, Math.min(4, dataCw * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < dataCw * 8; pad ^= 0xec ^ 0x11) push(pad, 8);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  const nb = BLOCKS[ver - 1], ecl = ECLEN[ver - 1], raw = RAW[ver - 1];
  const shortLen = Math.floor(raw / nb), numShort = nb - (raw % nb);
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const len = shortLen - ecl + (i < numShort ? 0 : 1);
    const d = data.slice(k, k + len);
    k += len;
    blocks.push({ d, e: rsRemainder(d, ecl) });
  }
  const all = [];
  for (let i = 0; i < blocks[nb - 1].d.length; i++) blocks.forEach((b) => { if (i < b.d.length) all.push(b.d[i]); });
  for (let i = 0; i < ecl; i++) blocks.forEach((b) => all.push(b.e[i]));

  const size = 17 + 4 * ver;
  const m = Array.from({ length: size }, () => new Array(size).fill(false));
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const setFn = (x, y, v) => { m[y][x] = v; fn[y][x] = true; };
  for (let i = 8; i < size - 8; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        setFn(x, y, Math.max(Math.abs(dx), Math.abs(dy)) !== 4 && Math.max(Math.abs(dx), Math.abs(dy)) !== 2);
      }
    }
  }
  const ap = ALIGN[ver - 1];
  for (let i = 0; i < ap.length; i++) {
    for (let j = 0; j < ap.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === ap.length - 1) || (i === ap.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  const drawFormat = (mask) => {
    const d = (1 << 3) | mask; // nivo L = 01
    let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((d << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i++) setFn(8, i, bit(f, i));
    setFn(8, 7, bit(f, 6)); setFn(8, 8, bit(f, 7)); setFn(7, 8, bit(f, 8));
    for (let i = 9; i < 15; i++) setFn(14 - i, 8, bit(f, i));
    for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, bit(f, i));
    for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, bit(f, i));
    setFn(8, size - 8, true);
  };
  drawFormat(0);
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const v = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3), b = Math.floor(i / 3);
      setFn(a, b, bit(v, i)); setFn(b, a, bit(v, i));
    }
  }
  let k = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x] && k < all.length * 8) { m[y][x] = bit(all[k >>> 3], 7 - (k & 7)); k++; }
      }
    }
  }
  const conds = [
    (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
  ];
  const applyMask = (mask) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && conds[mask](x, y)) m[y][x] = !m[y][x]; };
  const penalty = () => {
    let p = 0;
    for (const line of [0, 1]) {
      for (let a = 0; a < size; a++) {
        let run = 1;
        for (let b = 1; b < size; b++) {
          const cur = line ? m[b][a] : m[a][b], prev = line ? m[b - 1][a] : m[a][b - 1];
          if (cur === prev) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1;
        }
      }
    }
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
    return p;
  };
  let best = 0, bestP = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(mask); drawFormat(mask);
    const p = penalty();
    if (p < bestP) { best = mask; bestP = p; }
    applyMask(mask);
  }
  applyMask(best); drawFormat(best);
  return m;
}

/** Terminal za tamnu pozadinu: svetli moduli i okvir su popunjeni blokovi. */
export function renderTerminal(m) {
  const q = 4, n = m.length + 2 * q;
  const dark = (x, y) => x >= q && y >= q && x < n - q && y < n - q && m[y - q][x - q];
  const lines = [];
  for (let y = 0; y < n; y += 2) {
    let s = '';
    for (let x = 0; x < n; x++) {
      const t = dark(x, y), b = y + 1 < n ? dark(x, y + 1) : false;
      s += !t && !b ? '█' : !t && b ? '▀' : t && !b ? '▄' : ' ';
    }
    lines.push(s);
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const prompt = 'Nalepite otpauth:// adresu (ne prikazuje se): ';
  rl._writeToOutput = (s) => { if (s.includes(prompt)) rl.output.write(s); };
  rl.question(prompt, (a) => {
    rl.close();
    process.stdout.write('\n');
    const uri = a.trim();
    if (!uri.startsWith('otpauth://')) { console.error('To nije otpauth:// adresa.'); process.exit(1); }
    console.log(renderTerminal(qrMatrix(uri)));
    console.log('\nSkenirajte aplikacijom za autentifikaciju. Zatvorite terminal posle skeniranja.');
  });
}

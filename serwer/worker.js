import { Bitwa } from './bitwa.js';
// Serwer multiplayer gry "Symulator opalania" (Cloudflare Workers + Durable Objects).
// Jeden pokój = jeden obiekt Pokoj. Ruch leci binarnie, reszta jako krótki JSON.
// Gra: https://masterofnumbers.github.io/symulator-wakacje/
const SKAD = ['https://masterofnumbers.github.io'];
const MAX_GRACZY = 4, CISZA = 70000, WERSJA = 1, WYDANIE = 3, POWROT = 20000;
const POSTACIE = ['k0', 'k1', 'k2', 'k3', 'g0', 'g1', 'g2', 'g4'];
const KOD = /^\/p\/([A-HJ-NP-Z2-9]{6})$/;

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === '/') return new Response('Serwer gry działa. Wersja ' + WYDANIE, { headers: { 'content-type': 'text/plain; charset=utf-8', 'access-control-allow-origin': '*' } });
    const m = KOD.exec(u.pathname);
    if (!m) return new Response('Nie ma takiej strony', { status: 404 });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('Tu łączy się tylko gra', { status: 426 });
    const o = req.headers.get('Origin') || '';
    if (!SKAD.includes(o) && !(env.TEST && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o))) return new Response('Nieznana strona', { status: 403 });
    return env.POKOJ.get(env.POKOJ.idFromName(m[1])).fetch(req);
  }
};

const imie = s => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim().slice(0, 14) || 'Gość';
const liczba = v => Number.isFinite(v) && Math.abs(v) < 400;

export class Pokoj {
  constructor(ctx) {
    this.ctx = ctx;
    this.zeton = new WeakMap(); // ochrona przed zalewaniem
    this.slad = new WeakMap(); // czas ostatniej wiadomości
    this.wroc = new Map(); // kto -> numer, na który może wrócić
    this.b = null; // trwająca wodna bitwa
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('p', 'o'));
  }
  // gracze, którzy już się przedstawili
  gracze() {
    const l = [];
    for (const ws of this.ctx.getWebSockets()) { const d = ws.deserializeAttachment(); if (d && d.n && !d.x) l.push([ws, d]); }
    return l;
  }
  wyslij(ws, d) { try { ws.send(typeof d === 'string' || d instanceof ArrayBuffer ? d : JSON.stringify(d)); } catch (e) {} }
  wszyscy(d, bez) { const s = d instanceof ArrayBuffer ? d : JSON.stringify(d); for (const [ws] of this.gracze()) if (ws !== bez) this.wyslij(ws, s); }

  async fetch() {
    const [klient, serwer] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(serwer);
    serwer.serializeAttachment({ od: Date.now() });
    return new Response(null, { status: 101, webSocket: klient });
  }
  // zwalnia miejsca po telefonach, które zniknęły bez pożegnania
  sprzataj() {
    const t = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const d = ws.deserializeAttachment() || {}, a = this.ctx.getWebSocketAutoResponseTimestamp(ws);
      if (t - Math.max(this.slad.get(ws) || 0, a ? a.getTime() : 0, d.od || 0) > CISZA) this.koniec(ws, 4002, 'cisza');
    }
  }
  koniec(ws, kod, czemu) {
    const d = ws.deserializeAttachment() || {};
    if (!d.x) { ws.serializeAttachment({ ...d, x: 1 }); if (d.n) { this.wszyscy({ k: 'wyszedl', n: d.n }, ws); if (this.b && d.kto && kod !== 4003) { this.wroc.set(d.kto, { n: d.n, t: Date.now() }); this.b.zniknal(d.n, Date.now()); } else this.pas(d.n); } }
    try { ws.close(kod, czemu); } catch (e) {}
  }
  // najwyżej 45 wiadomości na sekundę, z zapasem na chwilowe zatory
  wolno(ws) {
    const t = Date.now(), z = this.zeton.get(ws) || { n: 90, t, zle: 0 };
    z.n = Math.min(90, z.n + (t - z.t) * .045); z.t = t; this.zeton.set(ws, z);
    if (z.n < 1) { if (++z.zle > 400) this.koniec(ws, 4003, 'za szybko'); return false; }
    z.n--; return true;
  }

  async webSocketMessage(ws, m) {
    const d = ws.deserializeAttachment() || {};
    if (d.x || !this.wolno(ws)) return;
    this.slad.set(ws, Date.now());
    if (typeof m !== 'string') { // ruch: [typ, numer gracza, flagi, tempo chodu, czas, x, y, z, ...]
      if (!d.n || m.byteLength < 32 || m.byteLength > 260) return;
      const v = new DataView(m);
      if (v.getUint8(0) !== 1 || !liczba(v.getFloat32(8, true)) || !liczba(v.getFloat32(12, true)) || !liczba(v.getFloat32(16, true))) return;
      v.setUint8(1, d.n); // numer nadaje serwer, nie da się podszyć pod kogoś innego
      if (this.b) this.b.ruch(d.n, v.getFloat32(8, true), v.getFloat32(12, true), v.getFloat32(16, true), Date.now());
      this.wszyscy(m, ws);
      return;
    }
    if (m.length > 300) return;
    let q; try { q = JSON.parse(m); } catch (e) { return; }
    if (!q || typeof q !== 'object') return;
    if (q.k === 'hej') return this.hej(ws, d, q);
    if (!d.n) return;
    if (q.k === 'ja' && POSTACIE.includes(q.p)) { d.p = q.p; d.i = imie(q.i); ws.serializeAttachment(d); this.wszyscy({ k: 'ja', n: d.n, p: d.p, i: d.i }, ws); }
    else if (q.k === 'gest' && Number.isInteger(q.g) && q.g >= 0 && q.g < 20) this.wszyscy({ k: 'gest', n: d.n, g: q.g }, ws);
    else if (q.k === 'strzal') { if (this.b && Array.isArray(q.o) && Array.isArray(q.d) && q.o.length === 3 && q.d.length === 3) this.b.strzal(d.n, q.o, q.d, +q.w, Date.now()); }
    else if (q.k === 'bitwa') this.bitwa(d);
    else if (q.k === 'gram') { if (this.b) this.b.dolacz(d.n, d.i, Date.now()); }
    else if (q.k === 'pas') this.pas(d.n);
    else if (q.k === 'miejsce') { // leżak, huśtawka albo przyrząd: pierwszy zajmuje
      const c = typeof q.c === 'string' && /^[a-z][-0-9a-z,]{0,20}$/.test(q.c) ? q.c : '';
      if (c && this.gracze().some(([w, e]) => w !== ws && e.c === c)) return this.wyslij(ws, { k: 'zajete', c });
      d.c = c; ws.serializeAttachment(d); this.wszyscy({ k: 'miejsce', n: d.n, c }, ws);
    }
  }
  // bitwa liczona 20 razy na sekundę, tylko dopóki trwa
  bitwa(d) {
    const t = Date.now();
    if (!this.b) {
      const b = this.b = new Bitwa((e, bez) => { const s = JSON.stringify(e); for (const [w, g] of this.gracze()) if (g.n !== bez) this.wyslij(w, s); }, this.gracze().map(([, g]) => g.p), t);
      this.wszyscy({ ...b.opis(t), kto: d.n });
      this.zegar = setInterval(() => { b.krok(Date.now()); this.niewrocili(); if (b.st === 'koniec') this.stop(); }, 50);
    }
    this.b.dolacz(d.n, d.i, t);
  }
  pas(n) { if (this.b && !this.b.odejdz(n)) { this.stop(); this.wszyscy({ k: 'koniec', l: [] }); } }
  niewrocili() { const t = Date.now(); for (const [k, q] of this.wroc) if (t - q.t > POWROT) { this.wroc.delete(k); this.pas(q.n); if (!this.b) return; } }
  stop() { clearInterval(this.zegar); this.b = null; this.wroc.clear(); }
  hej(ws, d, q) {
    if (d.n) return;
    if (q.w !== WERSJA) return this.koniec(ws, 4004, 'wersja');
    this.sprzataj();
    const kto = String(q.kto || '').slice(0, 24);
    for (const [w, e] of this.gracze()) if (kto && e.kto === kto) this.koniec(w, 4005, 'drugie polaczenie'); // powrót po zerwaniu
    const inni = this.gracze();
    if (inni.length >= MAX_GRACZY) return this.koniec(ws, 4001, 'pelno');
    const w = kto ? this.wroc.get(kto) : null, zaj = i => inni.some(([, e]) => e.n === i);
    let n = 1; while (zaj(n) || [...this.wroc.values()].some(e => e.n === n)) n++;
    if (w && !zaj(w.n)) n = w.n;
    if (n > MAX_GRACZY) return this.koniec(ws, 4001, 'pelno');
    this.wroc.delete(kto);
    d = { od: Date.now(), n, kto, p: POSTACIE.includes(q.p) ? q.p : 'k0', i: imie(q.i), c: '' };
    ws.serializeAttachment(d);
    this.wyslij(ws, { k: 'witaj', n, max: MAX_GRACZY, b: this.b ? 1 : 0, g: inni.map(([, e]) => ({ n: e.n, p: e.p, i: e.i, c: e.c })) });
    if (this.b) { const wr = this.b.wrocil(n, Date.now()); if (!wr) this.wyslij(ws, { ...this.b.opis(Date.now()), kto: 0 }); else this.wyslij(ws, { ...this.b.opis(Date.now()), kto: 0, wr }); }
    this.wszyscy({ k: 'wszedl', n, p: d.p, i: d.i, c: '' }, ws);
  }
  async webSocketClose(ws) { this.koniec(ws, 1000, 'pa'); }
  async webSocketError(ws) { this.koniec(ws, 1011, 'blad'); }
}

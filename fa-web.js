/* Fortuna Arcana — versão web.
   Faz o papel do window.claude do Claude (user, db, room) usando o Firebase:
   - user: conta do Firebase Auth (Google ou e-mail e senha)
   - db:   Firestore (ranking, torneios, relatos de bug e o progresso de cada um)
   - room: Realtime Database (salas ao vivo do online)
   O jogo em si não muda: ele só roda depois que a pessoa entra na conta. */
(function () {
  'use strict';
  const CFG = window.FA_FIREBASE, OWNERS = (window.FA_OWNERS || []).map(e => String(e).toLowerCase());
  let NICK = '';
  const $ = s => document.querySelector(s);
  let app, auth, fs, rt, USER = null, started = false;

  /* ---------- tela de entrada: login pelo Habbo ----------
     1) a pessoa digita o nick; 2) o servidor de login devolve um código; 3) ela cola o código na missão do Habbo;
     4) o servidor confere a missão e devolve a sessão do Firebase. */
  const LOGIN = String(window.FA_LOGIN_URL || '').replace(/\/+$/, '');
  const HOTEL = window.FA_HOTEL || 'com.br';
  const ERR = {
    nick_invalido: 'Esse nick não parece um nick do Habbo.',
    nao_achei: 'Não achei esse nick no Habbo. Confira as letras e os símbolos.',
    perfil_oculto: 'Seu perfil do Habbo está oculto. Deixe o perfil visível (nas configurações do Habbo) e tente de novo.',
    sem_codigo: 'Ainda não achei o código na sua missão. Salve a missão no Habbo, espere uns segundos e clique de novo.',
    expirou: 'O código venceu (vale 15 minutos). Gere um código novo.',
    ticket: 'Esse código não vale mais. Gere um código novo.',
    falha: 'O site do Habbo não respondeu agora. Tente de novo em instantes.',
    rede: 'Sem conexão com o servidor de login agora.'
  };
  const say = (t, ok) => { const m = $('#fa-lmsg'); if (m) { m.textContent = t || ''; m.className = ok ? 'ok' : '' } };
  const busy = b => document.querySelectorAll('#fa-login button,#fa-login input').forEach(x => x.disabled = b);
  const FBERR = {
    'auth/configuration-not-found': 'O login do Firebase ainda não foi ativado (Authentication > Começar, no console do Firebase).',
    'auth/invalid-custom-token': 'O servidor de login está com a chave errada (variáveis FB_CLIENT_EMAIL e FB_PRIVATE_KEY no Worker).',
    'auth/custom-token-mismatch': 'A chave do servidor de login é de outro projeto do Firebase.',
    'auth/network-request-failed': 'Sem conexão com a internet agora.'
  };
  const fail = e => { busy(false); say(typeof e === 'string' ? e : (FBERR[e && e.code] || ('Não deu certo: ' + ((e && e.message) || e)))) };
  const TK = 'fa-web-ticket';
  async function post(path, body) {
    let r; try { r = await fetch(LOGIN + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) } catch (e) { throw ERR.rede }
    let j = {}; try { j = await r.json() } catch (e) {}
    if (!r.ok) { const m = ERR[j.erro] || ERR.falha; throw j.erro === 'sem_codigo' && j.missao ? m + ' Sua missão agora: “' + j.missao + '”.' : m }
    return j
  }
  function step(n) { $('#fa-s1').hidden = n !== 1; $('#fa-s2').hidden = n !== 2; say('') }
  function showCode(t) { $('#fa-code').textContent = t.code; $('#fa-who').textContent = t.nick; step(2); const b = $('#fa-lv'); if (b) b.focus() }
  function showLogin() {
    const L = $('#fa-login'); if (!L) return; L.hidden = false; busy(false);
    let t = null; try { t = JSON.parse(sessionStorage.getItem(TK) || 'null') } catch (e) {}
    if (t && t.expira * 1000 > Date.now()) showCode(t); else { step(1); const i = $('#fa-ln'); if (i) i.focus() }
  }
  function wireLogin() {
    const L = $('#fa-login'); if (!L || L.dataset.w) return; L.dataset.w = 1;
    $('#fa-hotel').textContent = 'habbo.' + HOTEL;
    $('#fa-s1').onsubmit = async e => {
      e.preventDefault(); const nick = ($('#fa-ln').value || '').trim(); if (!nick) { say('Digite o seu nick do Habbo.'); return }
      busy(true); say('Procurando você no Habbo…', true);
      try { const t = await post('/code', { nick }); sessionStorage.setItem(TK, JSON.stringify(t)); busy(false); showCode(t) } catch (er) { fail(er) }
    };
    $('#fa-lv').onclick = async () => {
      let t = null; try { t = JSON.parse(sessionStorage.getItem(TK) || 'null') } catch (e) {}
      if (!t) { step(1); return }
      busy(true); say('Lendo a sua missão no Habbo…', true);
      try { const r = await post('/verify', { ticket: t.ticket }); say('Achei! Entrando…', true); await auth.signInWithCustomToken(r.token); sessionStorage.removeItem(TK) }
      catch (er) { fail(er) }
    };
    $('#fa-lcp').onclick = async () => { try { await navigator.clipboard.writeText($('#fa-code').textContent); say('Código copiado.', true) } catch (e) { say('Não consegui copiar. Selecione o código e copie.') } };
    $('#fa-lb').onclick = () => { sessionStorage.removeItem(TK); step(1); const i = $('#fa-ln'); if (i) { i.focus(); i.select() } };
  }

  /* cada conta começa limpa: se outra pessoa entrou antes neste navegador, apaga o progresso guardado localmente */
  const LOCALP = /^fa-(prof|wallet|id|nick|ep|nv|vn-)/;
  function ownLocal(uid) {
    try {
      if (localStorage.getItem('fa-web-uid') === uid) return;
      const ks = []; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && LOCALP.test(k)) ks.push(k) }
      ks.forEach(k => localStorage.removeItem(k)); localStorage.setItem('fa-web-uid', uid)
    } catch (e) {}
  }
  function startGame() {
    if (started) return; started = true; ownLocal(USER.uid);
    const L = $('#fa-login'); if (L) L.remove();
    document.querySelectorAll('script[type="text/fa-game"]').forEach(old => {
      const s = document.createElement('script'); if (old.id) s.id = old.id; s.textContent = old.textContent; old.replaceWith(s)
    });
  }

  /* ---------- user ---------- */
  const userApi = {
    id: async () => USER ? USER.uid : null,
    isOwner: async () => !!(USER && NICK && OWNERS.includes(NICK.toLowerCase())),
    nick: () => NICK
  };

  /* ---------- db (Firestore) ----------
     O Firestore não guarda listas dentro de listas, então cada documento vai como texto JSON (_j).
     Os campos simples do topo também vão soltos, para o ranking poder ordenar por eles. */
  const FIELD = /^[A-Za-z][A-Za-z0-9]{0,40}$/;
  /* campos que também vão soltos (para as regras de segurança lerem): banimentos e silêncios do ADM */
  const SAFE = new Set(['bant', 'bann', 'mut', 'bang', 'ban', 'maint', 'adms']);
  /* em ranking/_cfg e ranking/_adm, estes campos valem só como estão soltos no topo (as regras de segurança protegem o topo) */
  const TRUST = { _cfg: ['epoch', 'wipes', 'maint'], _adm: ['adms', 'own'] };
  const fsOk = (v, dep) => { if (v === null || typeof v !== 'object') return typeof v !== 'number' || isFinite(v);
    if (dep > 3) return false; if (Array.isArray(v)) return v.every(x => x === null || typeof x !== 'object');
    return Object.keys(v).every(k => k.length && !/^__.*__$/.test(k) && fsOk(v[k], dep + 1)) };
  function enc(d) {
    const o = { _j: JSON.stringify(d === undefined ? null : d) };
    if (d && typeof d === 'object' && !Array.isArray(d)) for (const k in d) { const v = d[k]; if (!FIELD.test(k)) continue;
      if (typeof v === 'number' && isFinite(v) || typeof v === 'string' && v.length < 300 || typeof v === 'boolean') o[k] = v;
      else if (SAFE.has(k) && v && typeof v === 'object' && fsOk(v, 0) && JSON.stringify(v).length < 60000) o[k] = v }
    return o
  }
  function dec(raw) {
    if (!raw) return undefined;
    if (typeof raw._j === 'string') { try { return JSON.parse(raw._j) } catch (e) { return undefined } }
    return raw
  }
  const trust = (id, raw, v) => { const T = TRUST[id]; if (!T || !v || typeof v !== 'object' || !raw) return v;
    for (const k of T) { if (k in raw) v[k] = raw[k]; else delete v[k] } return v };
  const snapOf = s => { const v = s.exists ? trust(s.id, s.data(), dec(s.data())) : undefined; return { id: s.id, exists: s.exists, data: () => v, metadata: { fromCache: s.metadata.fromCache, hasPendingWrites: s.metadata.hasPendingWrites } } };
  function docApi(path) {
    const r = fs.doc(path);
    return {
      path, id: r.id,
      onSnapshot(next, err) { return r.onSnapshot(s => { try { next(snapOf(s)) } catch (e) { console.error(e) } }, e => { if (err) err(e) }) },
      set: d => r.set(enc(d)),
      delete: () => r.delete(),
      get: async () => snapOf(await r.get())
    }
  }
  function collApi(path) {
    let q = fs.collection(path);
    const api = {
      orderBy(f, d) { q = q.orderBy(f, d === 'desc' ? 'desc' : 'asc'); return api },
      limit(n) { q = q.limit(n); return api },
      onSnapshot(next, err) {
        return q.onSnapshot(s => { try { next({ docs: s.docs.map(snapOf), metadata: { fromCache: s.metadata.fromCache } }) } catch (e) { console.error(e) } }, e => { if (err) err(e) })
      }
    };
    return api
  }
  const dbApi = { doc: docApi, collection: collApi };

  /* ---------- room (Realtime Database) ----------
     rooms/<sala>/p/<peer> = presença (some sozinha quando a pessoa fecha o jogo)
     rooms/<sala>/e/<id>   = eventos (apagados depois de alguns segundos) */
  const PEER = (() => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; let s = ''; const r = crypto.getRandomValues(new Uint8Array(16)); r.forEach(x => s += a[x % a.length]); return s })();
  const PUSH = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
  const keyAt = t => { let s = ''; for (let i = 0; i < 8; i++) { s = PUSH.charAt(t % 64) + s; t = Math.floor(t / 64) } return s };
  const roomKey = n => String(n).replace(/[.#$\[\]\/%\s]/g, '_').slice(0, 120) || '_';
  let OFFSET = 0, CONNECTED = true; const connFns = [];
  const MAXB = 16000;
  function mkRoom(name) {
    const base = rt.ref('rooms/' + roomKey(name)), pref = base.child('p'), eref = base.child('e'), me = pref.child(PEER);
    let myp = {}, snap = [], left = false; const subs = {}, pfns = [], others = {}, mine = [];
    const peerObj = (peer, p, isMe) => Object.freeze({ peer, by: isMe ? (USER && USER.uid) : (p && p.u) || null, isMe, sameTab: isMe, kind: 'viewer', guest: false, presence: Object.freeze(isMe ? { ...myp } : (p && p.v) || {}), updatedAt: (p && p.t) || Date.now() });
    function rebuild(ch) {
      snap = Object.freeze([peerObj(PEER, null, true), ...Object.entries(others).map(([k, p]) => peerObj(k, p, false))]);
      const c = Object.assign({ peers: snap, joined: [], left: [], updated: [] }, ch || {});
      pfns.forEach(f => setTimeout(() => { try { f(c) } catch (e) { console.error(e) } }))
    }
    const parse = v => { try { return JSON.parse(v) } catch (e) { return null } };
    const pIn = s => { const v = s.val() || {}; return { u: v.u, t: v.t, v: parse(v.p) || {} } };
    pref.on('child_added', s => { if (s.key === PEER || left) return; others[s.key] = pIn(s); rebuild({ joined: [s.key] }) });
    pref.on('child_changed', s => { if (s.key === PEER || left) return; others[s.key] = pIn(s); rebuild({ updated: [s.key] }) });
    pref.on('child_removed', s => { if (s.key === PEER || left) return; delete others[s.key]; rebuild({ left: [s.key] }) });
    const start = keyAt(Date.now() + OFFSET - 1500);
    const q = eref.orderByKey().startAt(start);
    q.on('child_added', s => {
      if (left) return; const v = s.val(); if (!v || typeof v.k !== 'string') return;
      const data = parse(v.d), isMe = v.f === PEER;
      (subs[v.k] || []).forEach(f => { try { f({ topic: v.k, data, peer: v.f, by: v.u || null, isMe, sameTab: isMe, kind: 'viewer', guest: false }) } catch (e) { console.error(e) } })
    });
    /* limpa eventos velhos que ficaram para trás */
    eref.orderByKey().endAt(keyAt(Date.now() + OFFSET - 120000)).limitToFirst(50).once('value', s => s.forEach(c => { c.ref.remove().catch(() => {}) })).catch(() => {});
    const writeMe = () => me.set({ u: USER.uid, p: JSON.stringify(myp), t: firebase.database.ServerValue.TIMESTAMP });
    me.onDisconnect().remove();
    writeMe().catch(() => {});
    rebuild();
    const api = {
      name,
      emit(topic, data) {
        if (left) return Promise.reject({ code: 'closed' });
        const d = JSON.stringify(data === undefined ? null : data);
        if (d.length > MAXB) return Promise.reject({ code: 'invalid_argument', message: 'too big' });
        const r = eref.push(); mine.push(r);
        setTimeout(() => { r.remove().catch(() => {}); const i = mine.indexOf(r); if (i >= 0) mine.splice(i, 1) }, 30000);
        return r.set({ f: PEER, u: USER.uid, k: String(topic), d, t: firebase.database.ServerValue.TIMESTAMP })
      },
      on(topic, fn) { (subs[topic] = subs[topic] || []).push(fn); return () => { subs[topic] = (subs[topic] || []).filter(x => x !== fn) } },
      presence(patch) {
        for (const k in patch) { if (patch[k] === null) delete myp[k]; else myp[k] = patch[k] }
        if (JSON.stringify(myp).length > MAXB) return Promise.reject({ code: 'invalid_argument' });
        rebuild({ updated: [PEER] }); return writeMe()
      },
      peers: () => snap,
      onPeers(fn) { pfns.push(fn); setTimeout(() => fn({ peers: snap, joined: [], left: [], updated: [] })); return () => { const i = pfns.indexOf(fn); if (i >= 0) pfns.splice(i, 1) } },
      connected: () => CONNECTED,
      onConnection(fn, err) { const f = c => { try { c ? fn(true) : (err ? err({ code: 'disconnected' }) : fn(false)) } catch (e) {} }; connFns.push(f); setTimeout(() => fn(CONNECTED)); return () => { const i = connFns.indexOf(f); if (i >= 0) connFns.splice(i, 1) } },
      leave() {
        if (left) return Promise.resolve(); left = true; pref.off(); q.off();
        mine.forEach(r => r.remove().catch(() => {}));
        try { me.onDisconnect().cancel() } catch (e) {}
        return me.remove().catch(() => {})
      }
    };
    return api
  }
  let LOBBY = null; const ROOMS = {};
  function roomApi() {
    if (LOBBY) return LOBBY;
    LOBBY = mkRoom('lobby');
    LOBBY.join = async n => { const k = String(n); const r = ROOMS[k]; if (r && !r._left) return r; const x = mkRoom('room-' + k); const lv = x.leave; x.leave = () => { x._left = true; delete ROOMS[k]; return lv() }; return ROOMS[k] = x };
    return LOBBY
  }

  /* ---------- window.claude ---------- */
  window.claude = {
    use: async n => {
      if (n === 'user') return userApi;
      if (n === 'db') return dbApi;
      if (n === 'room') return roomApi();
      return null
    }
  };
  window.FA_WEB = {
    get nick() { return NICK },
    url: window.FA_URL || location.href.split('#')[0].split('?')[0],
    logout: async () => {
      try { Object.values(ROOMS).forEach(r => r.leave()); if (LOBBY) await LOBBY.leave() } catch (e) {}
      try { await auth.signOut() } catch (e) {}
      location.reload()
    }
  };

  /* ---------- começo ---------- */
  function boot() {
    if (!CFG || !CFG.apiKey || /COLE/.test(CFG.apiKey) || !LOGIN) { wireLogin(); showLogin(); say('Falta configurar o jogo (arquivo fa-config.js).'); busy(true); return }
    app = firebase.initializeApp(CFG); auth = firebase.auth(); fs = firebase.firestore(); rt = firebase.database();
    rt.ref('.info/serverTimeOffset').on('value', s => { OFFSET = s.val() || 0 });
    rt.ref('.info/connected').on('value', s => { CONNECTED = !!s.val(); connFns.forEach(f => f(CONNECTED)) });
    wireLogin();
    auth.onAuthStateChanged(async u => {
      if (u) {
        USER = u;
        try { const r = await u.getIdTokenResult(); NICK = String((r.claims && r.claims.nick) || '') } catch (e) { NICK = '' }
        if (!NICK) { try { await auth.signOut() } catch (e) {} return }
        startGame()
      }
      else if (started) location.reload();
      else showLogin()
    })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();

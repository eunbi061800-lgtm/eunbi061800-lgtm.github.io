/* =========================================================
   도어릿 AI 토론방 (doorlit.kr/roundtable) — 웹 버전 v2
   백엔드: 기존 Supabase RPC (스키마 변경 없음)
   - 안건 확장 필드(todos/polls/summaries/participants_custom/msg_overrides 등)
     → agenda.ai_roles._meta 에 하위 호환 병합 저장
   - 메시지 확장 필드(summary/images/starred) → review_checks._meta 에 저장
   ========================================================= */
(() => {
  'use strict';

  /* 런타임 오류 수집(검증용 · 화면에는 보이지 않음) */
  window.__rtErrors = [];
  window.addEventListener('error', function (e) {
    try {
      window.__rtErrors.push({ type: e.type, msg: e.message || (e.target && (e.target.src || e.target.href)) || 'error', line: e.lineno || 0 });
    } catch (_) { /* ignore */ }
  }, true);
  window.addEventListener('unhandledrejection', function (e) {
    try { window.__rtErrors.push({ type: 'unhandledrejection', msg: String((e.reason && (e.reason.message || e.reason)) || '') }); } catch (_) { /* ignore */ }
  });
  (function () {
    const orig = console.error;
    console.error = function () {
      try { window.__rtErrors.push({ type: 'console.error', msg: Array.prototype.map.call(arguments, String).join(' ').slice(0, 300) }); } catch (_) { /* ignore */ }
      return orig.apply(console, arguments);
    };
  })();

  /* ============================== Config ============================== */
  const SUPABASE_URL = 'https://uctrnyphgfychzoopahn.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_iMVLuvA7ijyZMq14Lf-SqQ_bIO-SB_r';
  const RPC_URL = (fn) => `${SUPABASE_URL}/rest/v1/rpc/${fn}`;
  const POLL_MS = 8000;
  const AUTO_SECONDS = 300;
  const MAX_UPLOAD_BYTES = 80 * 1024;       // 클라이언트 압축 후 이미지 blob 목표(80KB 이하)
  const MAX_IMAGES_PER_MSG = 4;
  const MAX_IMAGE_DATAURL_TOTAL = 480000;   // 메시지 1개당 이미지 dataURL 총량 상한(안전 저장)
  const MAX_TEXT_CHARS = 12000;
  const AGREEMENT_KEY = '합의 여부';

  const PRESETS = [
    { name: '피클 1', role: '전략·구조화', color: 0 },
    { name: '피클 2', role: '리스크·현실점검', color: 1 },
    { name: '피클 3', role: '대안·실행설계', color: 2 },
    { name: '뮤즈', role: '아이디어·새로운 관점', color: 3 },
    { name: '지피티', role: '종합·근거정리', color: 4 },
    { name: '꿀님', role: '최종 결정', color: 5 }
  ];
  const PRESET_NAMES = PRESETS.map((p) => p.name);
  const STATUSES = ['진행 중', '검토 중', '완료'];
  const CATEGORIES = ['도어릿 홈페이지', '코드 검토', '상품·가격', '마케팅·광고', '블로그 원고', '사업성 분석', '일반'];

  // 과거 데이터 호환 전용 (기존 안건 4개+ 에 저장된 author: ChatGPT/Claude/Gemini/User 기록을 안전하게 렌더링하기 위한 fallback)
  const LEGACY_COLOR = { ChatGPT: 4, Claude: 9, Gemini: 10, User: 11 };
  const LEGACY_AV = { ChatGPT: 'CG', Claude: 'CL', Gemini: 'GM', User: 'US' };

  const PALETTE_BASE = 12; // style.css 에 정의된 팔레트 수

  /* ============================== State ============================== */
  const state = {
    code: null,
    agendas: [],
    agendaId: null,
    messages: [],
    msgCache: {},      // agendaId -> { rows: normalized[], ts }
    cm: new Map(),
    refreshing: false,
    refreshQueued: false,
    pollTimer: null
  };

  const ui = {
    tab: 'agendas',
    viewId: null,
    filterAuthor: null,
    filterStar: false,
    chatQuery: '',
    agendaQuery: '',
    statusFilter: '전체',
    searchSnippets: {},
    speaker: { kind: 'me' },
    myNick: '',
    replyTo: null,
    pendingImages: [],
    expanded: {},
    posting: false,
    autoBusy: false,
    autoCooldownUntil: 0,
    boardOpen: (() => { try { return sessionStorage.getItem('rt_board_open') !== '0'; } catch (e) { return true; } })(),
    editingConclusion: false,
    editingSummaryId: null,
    confirmPollDelete: '',
    summaryOpen: {},
    msgSig: '',
    summarySig: '',
    agendaListSig: '',
    headSig: '',
    boardSig: '',
    pollSig: '',
    filterSig: '',
    spkSig: '',
    issuesDirty: false,
    scrollPending: false,
    lightbox: null,
    compare: null,
    lastRefreshAt: 0
  };

  /* ============================== Utils ============================== */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function setText(sel, text) { const e = $(sel); if (e && e.textContent !== text) e.textContent = text; }
  function escAttr(s) { return String(s == null ? '' : s).replace(/["\\]/g, '\\$&'); }
  function uid(prefix) { return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function mmss(sec) {
    sec = Math.max(0, Math.ceil(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function dOf(iso) { const d = iso instanceof Date ? iso : new Date(iso); return isNaN(d) ? null : d; }
  function fmtTime(iso) { const d = dOf(iso); return d ? pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : ''; }
  function fmtDateTime(iso) {
    const d = dOf(iso); if (!d) return '';
    return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function fmtAgo(iso) {
    const d = dOf(iso); if (!d) return '';
    const diff = (Date.now() - d.getTime()) / 1000;
    if (diff < 60) return '방금 전';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (diff < 86400) return Math.floor(diff / 3600) + '시간 전';
    if (diff < 86400 * 2) return '어제';
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일';
  }
  function clip(s, n) {
    s = String(s == null ? '' : s).trim();
    if (s.length <= n) return s;
    return s.slice(0, Math.max(1, n - 1)).replace(/\s+$/, '') + '…';
  }
  function sanitizeNick(v) { return String(v || '').replace(/\s+/g, ' ').trim().slice(0, 24); }
  function hashName(s) {
    let x = 0; const str = String(s || 'x');
    for (let i = 0; i < str.length; i++) x = (x * 31 + str.codePointAt(i)) >>> 0;
    return x;
  }
  function avText(name) {
    if (LEGACY_AV[name]) return LEGACY_AV[name];
    const t = String(name || '').replace(/\s+/g, '');
    const m = t.match(/^피클(\d)/);
    if (m) return '피' + m[1];
    return t.slice(0, 1) || '?';
  }

  /* 토스트 */
  let toastTimer = null;
  function toast(msg, kind) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.className = 'toast show' + (kind === 'bad' ? ' bad' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = 'toast'; }, 2600);
  }

  /* 복사 */
  function copyText(text) {
    return new Promise((resolve) => {
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
        try {
          navigator.clipboard.writeText(text).then(() => resolve(true), () => resolve(fallbackCopy(text)));
        } catch (e) { resolve(fallbackCopy(text)); }
      } else resolve(fallbackCopy(text));
    });
  }
  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '-9999px'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function openTextSheet(title, text, hint) {
    openSheet(title, (body) => {
      body.appendChild(h('p', 'sheet-desc', hint || '아래 글을 길게 눌러 전체 선택한 뒤 복사해 주세요.'));
      const ta = document.createElement('textarea');
      ta.className = 'field brief-text'; ta.readOnly = true; ta.value = text; ta.style.minHeight = '300px';
      body.appendChild(ta);
      const row = h('div', 'sheet-actions');
      const sel = h('button', 'btn key', '전체 선택'); sel.type = 'button';
      sel.onclick = () => { ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); };
      row.appendChild(sel); body.appendChild(row);
      setTimeout(() => { try { ta.focus(); ta.select(); ta.setSelectionRange(0, ta.value.length); } catch (e) {} }, 80);
    });
  }
  async function copyOrShow(text, okMsg, title, hint) {
    const ok = await copyText(text);
    if (ok) { toast(okMsg); return true; }
    openTextSheet(title || '복사할 내용', text, hint);
    toast('자동 복사가 안 되는 화면이에요. 아래 글을 길게 눌러 복사해 주세요.', 'bad');
    return false;
  }

  /* ============================== Palette ============================== */
  const injectedPal = new Set();
  function ensurePalette(idx) {
    idx = Number(idx);
    if (!Number.isFinite(idx) || idx < PALETTE_BASE || injectedPal.has(idx)) return;
    injectedPal.add(idx);
    const light = [], dark = [];
    injectedPal.forEach((i) => {
      const hue = Math.round((i * 137.508) % 360);
      light.push(`.pal-${i}{--pc-bg:hsl(${hue} 58% 92%);--pc-ink:hsl(${hue} 62% 25%);--pc-av:hsl(${hue} 62% 34%);--pc-av-ink:#FFFFFF;--pc-ring:hsl(${hue} 32% 72%);--pc-voter:hsl(${hue} 40% 80%)}`);
      dark.push(`.pal-${i}{--pc-bg:hsl(${hue} 30% 23%);--pc-ink:hsl(${hue} 72% 75%);--pc-av:hsl(${hue} 72% 68%);--pc-av-ink:#11161B;--pc-ring:hsl(${hue} 28% 42%);--pc-voter:hsl(${hue} 28% 34%)}`);
    });
    let st = document.getElementById('dyn-palette');
    if (!st) { st = document.createElement('style'); st.id = 'dyn-palette'; document.head.appendChild(st); }
    st.textContent = light.join('\n') + '\n@media (prefers-color-scheme: dark){\n' + dark.join('\n') + '\n}';
  }
  function buildColorMap(agenda, messages, extraNames) {
    const map = new Map();
    PRESETS.forEach((p) => map.set(p.name, p.color));
    const meta = agenda ? getMeta(agenda) : null;
    if (meta) {
      Object.keys(meta.presets || {}).forEach((n) => {
        const ov = meta.presets[n];
        if (ov && Number.isInteger(ov.color)) map.set(n, ov.color);
      });
    }
    Object.keys(LEGACY_COLOR).forEach((n) => { if (!map.has(n)) map.set(n, LEGACY_COLOR[n]); });
    const used = new Set(map.values());
    function nextFree() { let c = 6; while (used.has(c)) c++; used.add(c); ensurePalette(c); return c; }
    if (meta) {
      meta.participants_custom.forEach((p) => {
        if (!p || !p.name || map.has(p.name)) return;
        let c = Number.isInteger(p.color) ? p.color : -1;
        if (c < 0 || used.has(c)) c = nextFree(); else used.add(c);
        map.set(p.name, c);
      });
    }
    (messages || []).forEach((m) => {
      const n = m.author;
      if (n && !map.has(n)) { const c = nextFree(); map.set(n, c); }
    });
    (extraNames || []).forEach((n) => {
      if (n && !map.has(n)) { const c = nextFree(); map.set(n, c); }
    });
    map.forEach((v) => { if (v >= PALETTE_BASE) ensurePalette(v); });
    return map;
  }
  function colorOf(name) {
    if (state.cm && state.cm.has(name)) return state.cm.get(name);
    if (Object.prototype.hasOwnProperty.call(LEGACY_COLOR, name)) return LEGACY_COLOR[name];
    return hashName(name) % PALETTE_BASE;
  }

  /* ============================== RPC ============================== */
  async function rpc(fn, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    try {
      const res = await fetch(RPC_URL(fn), {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      const text = await res.text();
      let data = null;
      if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
      if (!res.ok) {
        const msg = (data && typeof data === 'object' && (data.message || data.hint || data.error || data.details)) || `HTTP ${res.status}`;
        throw new Error(String(msg));
      }
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error('서버 응답 시간이 초과되었습니다');
      throw e;
    } finally { clearTimeout(timer); }
  }

  /* ============================== URL ============================== */
  function appBaseUrl() {
    let p = location.pathname.replace(/index\.html$/, '');
    if (!p.endsWith('/')) p += '/';
    return location.origin + p;
  }
  function readUrlParams() {
    const out = { code: null, nick: null, room: null };
    const rawHash = String(location.hash || '').replace(/^#/, '').replace(/^\?/, '');
    if (rawHash) {
      try {
        const hp = new URLSearchParams(rawHash);
        if (hp.get('code')) out.code = hp.get('code').trim();
        if (hp.get('nick')) out.nick = hp.get('nick').trim();
        if (hp.get('room')) out.room = hp.get('room');
      } catch (e) { /* ignore */ }
    }
    try {
      const qp = new URLSearchParams(location.search);
      if (!out.code && qp.get('code')) out.code = qp.get('code').trim();
      if (!out.nick && qp.get('nick')) out.nick = qp.get('nick').trim();
      if (!out.room && qp.get('room')) out.room = qp.get('room');
    } catch (e) { /* ignore */ }
    return out;
  }
  function inviteUrlFor(nick) {
    const parts = [];
    if (state.code) parts.push('code=' + encodeURIComponent(state.code));
    const n = sanitizeNick(nick);
    if (n) parts.push('nick=' + encodeURIComponent(n));
    return appBaseUrl() + '#' + parts.join('&');
  }
  function shareUrl(includeCode) {
    const q = state.agendaId ? ('?room=' + encodeURIComponent(state.agendaId)) : '';
    const hash = (includeCode && state.code) ? ('#code=' + encodeURIComponent(state.code)) : '';
    return appBaseUrl() + q + hash;
  }
  function updateUrl() {
    try {
      const url = new URL(location.href);
      url.search = '';
      if (state.agendaId) url.searchParams.set('room', state.agendaId);
      url.hash = state.code ? ('code=' + encodeURIComponent(state.code)) : '';
      history.replaceState(null, '', url.toString());
    } catch (e) { /* ignore */ }
  }
  function clearUrlCode() {
    try {
      const u = new URL(location.href);
      u.searchParams.delete('code');
      u.searchParams.delete('nick');
      u.hash = '';
      history.replaceState(null, '', u.toString());
    } catch (e) { /* ignore */ }
  }

  /* ============================== Agenda meta / Message normalize ============================== */
  function getMeta(agenda) {
    const ar = (agenda && agenda.ai_roles && typeof agenda.ai_roles === 'object') ? agenda.ai_roles : {};
    const m = (ar._meta && typeof ar._meta === 'object') ? ar._meta : {};
    return {
      raw: m,
      todos: Array.isArray(m.todos) ? m.todos.filter((t) => t && typeof t === 'object') : [],
      polls: Array.isArray(m.polls) ? m.polls.filter((p) => p && typeof p === 'object') : [],
      summaries: Array.isArray(m.summaries) ? m.summaries.filter((s) => s && typeof s === 'object') : [],
      participants_custom: Array.isArray(m.participants_custom) ? m.participants_custom.filter((p) => p && p.name) : [],
      presets: (m.presets && typeof m.presets === 'object') ? m.presets : {},
      conclusion: typeof m.conclusion === 'string' ? m.conclusion : (agenda && typeof agenda.final_consensus === 'string' ? agenda.final_consensus : ''),
      conclusion_auto: !!m.conclusion_auto,
      msg_overrides: (m.msg_overrides && typeof m.msg_overrides === 'object') ? m.msg_overrides : {}
    };
  }
  function normalizeImage(im) {
    if (typeof im === 'string') {
      if (!im) return null;
      const external = /^https?:/i.test(im);
      return { src: im, url: external ? im : '', name: '', w: 0, h: 0, external };
    }
    if (!im || typeof im !== 'object') return null;
    const src = im.src || im.url || '';
    if (!src) return null;
    const external = !/^data:/i.test(src);
    return { src, url: external ? (im.url || src) : '', name: im.name || '', w: Number(im.w) || 0, h: Number(im.h) || 0, external };
  }
  function normalizeMessage(row, overrides) {
    const rc = (row.review_checks && typeof row.review_checks === 'object') ? row.review_checks : {};
    const m = (rc._meta && typeof rc._meta === 'object') ? rc._meta : {};
    const checks = [];
    let agreement = '';
    Object.keys(rc).forEach((k) => {
      if (k === '_meta') return;
      const v = rc[k];
      if (v === true) checks.push(k);
      else if (typeof v === 'string' && v.trim()) {
        if (k === AGREEMENT_KEY || /합의/.test(k) || k === 'agreement' || k === 'agreement_status') agreement = v;
        else checks.push(k + ': ' + v);
      }
    });
    const images = Array.isArray(m.images) ? m.images.map(normalizeImage).filter(Boolean) : [];
    const content = String(row.content == null ? '' : row.content);
    let summary = typeof m.summary === 'string' ? m.summary.trim() : '';
    let summary_auto = m.summary_auto !== false;
    if (!summary) { summary = autoLine(content); summary_auto = true; }
    let starred = !!m.starred;
    const ov = overrides && overrides[row.id];
    if (ov && typeof ov === 'object') {
      if (Object.prototype.hasOwnProperty.call(ov, 'summary')) {
        const s = String(ov.summary || '').trim();
        if (s) { summary = s; summary_auto = false; } else { summary = autoLine(content); summary_auto = true; }
      }
      if (Object.prototype.hasOwnProperty.call(ov, 'starred')) starred = !!ov.starred;
    }
    return {
      id: row.id,
      agenda_id: row.agenda_id,
      author: row.author || 'User',
      author_role: row.author_role || '',
      msg_type: row.msg_type || '의견',
      round_num: Number(row.round_num) || 1,
      parent_id: row.parent_id || '',
      content,
      created_at: row.created_at,
      ts: Date.parse(row.created_at) || 0,
      checks, agreement, images,
      summary, summary_auto, starred
    };
  }
  function applyOverridesToMessages() {
    const meta = getMeta(currentAgenda());
    const ov = meta.msg_overrides;
    state.messages.forEach((m) => {
      const o = ov[m.id];
      if (!o) return;
      if (Object.prototype.hasOwnProperty.call(o, 'summary')) {
        const s = String(o.summary || '').trim();
        if (s) { m.summary = s; m.summary_auto = false; } else { m.summary = autoLine(m.content); m.summary_auto = true; }
      }
      if (Object.prototype.hasOwnProperty.call(o, 'starred')) m.starred = !!o.starred;
    });
  }
  function roleForName(name, agenda) {
    const meta = agenda ? getMeta(agenda) : null;
    const preset = PRESETS.find((p) => p.name === name);
    if (preset) {
      const ov = meta && meta.presets ? meta.presets[name] : null;
      return (ov && typeof ov.role === 'string' && ov.role.trim()) ? ov.role.trim() : preset.role;
    }
    if (meta) {
      const c = meta.participants_custom.find((p) => p && p.name === name);
      if (c && c.role) return String(c.role).trim();
    }
    if (name === 'User') return '사용자';
    return '';
  }
  function currentAgenda() { return state.agendas.find((a) => a.id === state.agendaId) || null; }
  function replaceAgendaRow(row) {
    if (!row || !row.id) return;
    const i = state.agendas.findIndex((a) => a.id === row.id);
    if (i >= 0) state.agendas[i] = row;
  }

  async function fetchMessages(agendaId, agendaRow) {
    const row = agendaRow || state.agendas.find((a) => a.id === agendaId);
    const meta = row ? getMeta(row) : { msg_overrides: {} };
    const rows = await rpc('rt_list_messages', { p_code: state.code, p_agenda_id: agendaId });
    const list = (Array.isArray(rows) ? rows : []).map((r) => normalizeMessage(r, meta.msg_overrides));
    list.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    return list;
  }

  // 최신 안건을 서버에서 다시 읽어 _meta 를 안전하게 병합 저장한다(기존 ai_roles 키·다른 필드 보존).
  async function mutateAgendaMeta(agendaId, mutator) {
    const rows = await rpc('rt_list_agendas', { p_code: state.code, p_search: '' });
    const list = Array.isArray(rows) ? rows : [];
    state.agendas = list;
    const fresh = list.find((a) => a.id === agendaId);
    if (!fresh) throw new Error('안건을 찾을 수 없어요');
    const ai = Object.assign({}, (fresh.ai_roles && typeof fresh.ai_roles === 'object') ? fresh.ai_roles : {});
    const meta = Object.assign({}, (ai._meta && typeof ai._meta === 'object') ? ai._meta : {});
    const work = Object.assign({}, fresh);
    const ret = mutator(meta, work);
    if (ret === false) return { skipped: true, row: fresh };
    ai._meta = meta;
    const payload = {
      p_code: state.code,
      p_id: agendaId,
      p_status: work.status != null ? work.status : null,
      p_round_num: work.round_num != null ? work.round_num : null,
      p_final_consensus: work.final_consensus != null ? work.final_consensus : null,
      p_open_issues: work.open_issues != null ? work.open_issues : null,
      p_ai_roles: ai,
      p_refs: Array.isArray(work.references_json) ? work.references_json : [],
      p_purpose: work.purpose != null ? work.purpose : null,
      p_title: work.title != null ? work.title : null,
      p_category: work.category != null ? work.category : null
    };
    const row = await rpc('rt_update_agenda', payload);
    const updated = (row && row.id) ? row : Object.assign({}, fresh, {
      ai_roles: ai, status: work.status, final_consensus: work.final_consensus, open_issues: work.open_issues,
      references_json: work.references_json, purpose: work.purpose, title: work.title, category: work.category, round_num: work.round_num
    });
    replaceAgendaRow(updated);
    return { skipped: false, row: updated };
  }
  function afterAgendaMutated(res) {
    if (!res || res.skipped) return;
    resetViewSigs();
    ui.headSig = ''; ui.boardSig = ''; ui.pollSig = ''; ui.filterSig = ''; ui.spkSig = '';
    applyOverridesToMessages();
    renderAll();
  }

  /* ============================== 요약(추출형) 엔진 ============================== */
  const JOSA = ['에서는', '으로는', '에게는', '한테는', '까지는', '부터는', '처럼', '보다', '에서', '으로', '에게', '한테', '까지', '부터', '께서', '라고', '하고', '이나', '라도', '이라', '에는', '에도', '과는', '와는', '도는', '만은', '은', '는', '이', '가', '을', '를', '의', '에', '로', '와', '과', '도', '만', '요'];
  const STOP = new Set((
    '그리고 하지만 그래서 그러나 그런데 또한 즉 다만 및 또는 이것 저것 그것 여기 거기 우리 너희 자신 서로 ' +
    '매우 정말 너무 가장 모든 어떤 이런 저런 그런 이러한 그러한 통해 위해 대한 관한 관련 경우 때문 수 것 들 등 ' +
    '몇 더 안 못 잘 좀 이 그 저 게 거 데 바 줄 때 점 분 명 중 전 후 내 외 간 있다 있습니다 합니다 입니다 ' +
    '이다 아니다 없다 하는 하면 하고 하여 해서 되면 되는 되어 되고 이며 이고 으로 로서 로는 에는 에도 과는 ' +
    '와는 도는 만은 까지 부터 보다 처럼 대해 위해선 때문에 그러니까 그러면 아직 이미 모두 각각 하나 이번 지금'
  ).split(/\s+/).filter(Boolean));
  const CONSENSUS_RE = /합의|동의|찬성|채택|확정|결정|이대로|좋겠|좋습니다|좋아요|맞습니다|맞아요|괜찮|문제\s*없|진행하|가시죠|하자|하죠|추천/;
  const ISSUE_RE = /반대|우려|리스크|위험|문제|한계|다만|하지만|그러나|그런데|쟁점|이견|불확실|애매|검토가\s*필요|확인\s*필요|질문|걱정|부담|느리|비싸|어렵|약점|누락|미흡|부족/;
  const TODO_RE = /해야|필요|하기로|실행|진행|확인|준비|일정|마감|담당|액션|다음\s*단계|보완|수정|만들|등록|체크|요청|제안|해보|시작|정리하자|정리해야|정리하기로/;

  function cleanText(s) {
    s = String(s || '');
    s = s.replace(/```[\s\S]*?```/g, ' ');
    s = s.replace(/!\[[^\]]*\]\([^)]+\)/g, ' ');
    s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    s = s.replace(/[`*_#~|>]+/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
  }
  function sentences(text) {
    const t = cleanText(text);
    if (!t) return [];
    let s = t.replace(/([.!?？])\s+/g, '$1\u0001');
    s = s.replace(/((?:다|요|죠|음|네|함|임|됨)\.)(?=\S)/g, '$1\u0001');
    s = s.replace(/((?:있다|없다|한다|된다|이다|아니다|같다|필요하다|어렵다|좋다|나온다|늘어난다|달라진다))\s+/g, '$1\u0001');
    const parts = s.split('\u0001');
    const out = []; const seen = new Set();
    parts.forEach((p) => {
      p = p.replace(/^[\s\-•·*^]+|[\s\-•·*^]+$/g, '');
      if (p.length < 12 || p.length > 260) return;
      if (/^(https?:\/\/|www\.)/.test(p)) return;
      const key = p.slice(0, 28);
      if (seen.has(key)) return;
      seen.add(key); out.push(p);
    });
    return out;
  }
  function textTokens(s) {
    const out = [];
    const words = String(s || '').match(/[가-힣A-Za-z]{2,}/g) || [];
    words.forEach((w0) => {
      if (STOP.has(w0)) return;
      let w = w0;
      for (const j of JOSA) {
        if (w.length - j.length >= 2 && w.endsWith(j)) { w = w.slice(0, -j.length); break; }
      }
      if (w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w)) out.push(w);
    });
    return out;
  }
  function autoLine(body) {
    const raw = String(body || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    if (raw.length <= 90) return raw;
    const sents = sentences(body);
    if (!sents.length) return clip(raw, 90);
    let best = sents[0], bestScore = -1e9;
    sents.slice(0, 12).forEach((s, i) => {
      let sc = 1.0 - i * 0.06;
      if (s.length >= 18 && s.length <= 80) sc += 0.6; else if (s.length <= 120) sc += 0.25;
      if (/\d/.test(s)) sc += 0.15;
      if (CONSENSUS_RE.test(s) || ISSUE_RE.test(s) || TODO_RE.test(s)) sc += 0.35;
      if (sc > bestScore) { bestScore = sc; best = s; }
    });
    return clip(best, 90);
  }
  function sentCat(s) {
    if (CONSENSUS_RE.test(s)) return 'consensus';
    if (ISSUE_RE.test(s)) return 'issue';
    if (TODO_RE.test(s) || /^(\d{1,2}[.)]|[①-⑩]|[-•·*])\s/.test(s)) return 'todo';
    return '';
  }
  function buildSummaryPayload(msgs, agenda) {
    const names = [];
    msgs.forEach((m) => { if (m.author && !names.includes(m.author)) names.push(m.author); });
    const df = {};
    msgs.forEach((m) => {
      const set = new Set(textTokens(cleanText(m.content) + ' ' + (m.summary || '')));
      set.forEach((t) => { df[t] = (df[t] || 0) + 1; });
    });
    const topKw = Object.keys(df).filter((t) => df[t] >= 2)
      .sort((a, b) => (df[b] - df[a]) || (b.length - a.length) || a.localeCompare(b)).slice(0, 5);
    const cands = [];
    msgs.forEach((m, mi) => {
      sentences(m.content).forEach((s, si) => {
        const toks = new Set(textTokens(s));
        let base = 0; toks.forEach((t) => { base += (df[t] || 0); });
        base = base / Math.sqrt(Math.max(s.length, 20));
        if (s.length >= 25 && s.length <= 110) base += 0.8; else if (s.length <= 150) base += 0.25; else base -= 1.0;
        if (si === 0) base += 0.2;
        base -= mi * 0.01;
        cands.push({ score: base, author: m.author, text: s, cat: sentCat(s), mi, si });
      });
    });
    let headline = '';
    if (cands.length) {
      let best = cands[0];
      cands.forEach((c) => { if (c.score > best.score) best = c; });
      headline = clip(best.text, 110);
    }
    const cmap = buildColorMap(agenda, msgs, []);
    const by_participant = names.map((name) => {
      const pms = msgs.filter((m) => m.author === name);
      const pts = [];
      for (const m of pms) {
        const s = (m.summary || '').trim();
        if (s) { const cs = clip(s, 110); if (!pts.includes(cs)) pts.push(cs); }
        if (pts.length >= 3) break;
      }
      if (pts.length < 2) {
        const own = cands.filter((c) => c.author === name).slice().sort((a, b) => b.score - a.score || a.mi - b.mi || a.si - b.si);
        for (const c of own) {
          const cs = clip(c.text, 110);
          if (!pts.includes(cs)) pts.push(cs);
          if (pts.length >= 2) break;
        }
      }
      return { name, role: roleForName(name, agenda), color: cmap.has(name) ? cmap.get(name) : colorOf(name), points: pts.slice(0, 3) };
    });
    function pick(cat, n) {
      const got = [], seen = new Set();
      cands.filter((c) => c.cat === cat).slice().sort((a, b) => b.score - a.score || a.mi - b.mi || a.si - b.si).forEach((c) => {
        const key = c.text.slice(0, 26);
        if (seen.has(key)) return;
        seen.add(key);
        got.push({ name: c.author, text: clip(c.text, 170) });
      });
      return got.slice(0, n || 4);
    }
    const consensus = pick('consensus', 4);
    let issues = pick('issue', 4);
    if (!issues.length) {
      cands.slice().sort((a, b) => b.score - a.score || a.mi - b.mi || a.si - b.si).forEach((c) => {
        if (issues.length >= 3) return;
        const t = c.text.trim();
        if (/[?？]$/.test(t) || /까$/.test(t)) issues.push({ name: c.author, text: clip(c.text, 170) });
      });
    }
    const todos = pick('todo', 4);
    return {
      headline,
      keywords: topKw.slice(0, 5),
      by_participant,
      consensus,
      issues,
      todos,
      participant_count: by_participant.filter((x) => x.points.length).length,
      message_count: msgs.length
    };
  }

  /* ============================== 가독성 보정 (자동 줄바꿈) ============================== */
  function isMarkerText(s) { return /^(\d{1,2}[.)]\s|[-•·*]\s|[①-⑩])/.test(s); }
  function hardWrap(s, n) {
    n = n || 110;
    if (s.length <= n) return [s];
    const words = s.split(' '), res = []; let cur = '';
    words.forEach((w) => {
      if (cur && (cur + ' ' + w).length > n) { res.push(cur); cur = w; }
      else cur = cur ? cur + ' ' + w : w;
    });
    if (cur) res.push(cur);
    return res;
  }
  function splitDenseLine(line) {
    let s = line.replace(/(^|\s)(\d{1,2})\.(?=\s)/g, '$1$2\u0002');
    s = s.replace(/((?:[.!?]|(?:다|요|죠|음|네|함|임|됨|니다)\.))\s+(?=(?:\d{1,2}[.)\u0002]\s|[-•·*]\s|[①-⑩]))/g, '$1\n');
    s = s.replace(/((?:[.!?]|(?:다|요|죠|음|네|함|임|됨|니다)\.))\s+(?=\S)/g, '$1\n');
    s = s.replace(/((?:있다|없다|한다|된다|이다|아니다|같다|싶다|보인다|필요하다|어렵다|좋다|나온다|늘어난다|달라진다|쉬워진다|생각한다|제안한다))\s+/g, '$1\n');
    s = s.replace(/\s+(?=\d{1,2}\u0002\s?[가-힣A-Za-z])/g, '\n');
    s = s.replace(/\s+(?=[•·]\s)/g, '\n');
    const parts = s.split('\n').map((x) => x.trim().replace(/\u0002/g, '.')).filter(Boolean);
    const out = [];
    parts.forEach((p) => {
      if (isMarkerText(p)) out.push(p);
      else hardWrap(p, 110).forEach((x) => { if (x) out.push(x); });
    });
    return out;
  }
  function prettyText(raw) {
    const t = String(raw || '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
    if (!t) return '';
    const items = [];
    t.split('\n').forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) { items.push({ text: '', auto: false }); return; }
      const marker = isMarkerText(line);
      if (line.length <= 90 || (marker && line.length <= 180)) { items.push({ text: line, auto: false }); return; }
      const pieces = splitDenseLine(line);
      const buf = [];
      const flush = () => { if (buf.length) { items.push({ text: buf.join(' '), auto: true }); buf.length = 0; } };
      pieces.forEach((pc) => {
        if (isMarkerText(pc)) { flush(); items.push({ text: pc, auto: true }); }
        else { buf.push(pc); if (buf.length >= 2) flush(); }
      });
      flush();
    });
    let out = '';
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it.text) { out += '\n'; continue; }
      if (out && !out.endsWith('\n')) out += '\n';
      else if (out.endsWith('\n') && !out.endsWith('\n\n') && it.auto) out += '\n';
      out += it.text;
      if (it.auto && i + 1 < items.length && items[i + 1].text && !isMarkerText(items[i + 1].text)) out += '\n\n';
    }
    return out.replace(/\n{3,}/g, '\n\n').trim();
  }

  /* ============================== 뷰 상태 / 스크롤 ============================== */
  function isWide() { return document.documentElement.hasAttribute('data-wide'); }
  function resetViewSigs() {
    ui.msgSig = ''; ui.summarySig = ''; ui.agendaListSig = '';
    ui.headSig = ''; ui.boardSig = ''; ui.pollSig = ''; ui.filterSig = ''; ui.spkSig = '';
  }
  function saveView() {
    try {
      if (ui.viewId) sessionStorage.setItem('rt_view', ui.viewId);
      if (ui.filterAuthor) sessionStorage.setItem('rt_filter', ui.filterAuthor); else sessionStorage.removeItem('rt_filter');
      sessionStorage.setItem('rt_tab', ui.tab);
    } catch (e) { /* ignore */ }
  }
  function scroller() { return isWide() ? $('#view-chat') : document.scrollingElement; }
  function isNearBottom() {
    const sc = scroller(); if (!sc) return true;
    return (sc.scrollHeight - sc.scrollTop - sc.clientHeight) < 140;
  }
  function scrollToBottom() {
    if (!isWide() && ui.tab !== 'chat') { ui.scrollPending = true; return; }
    const sc = scroller(); if (!sc) return;
    requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
  }
  function preserveScroll(fn) {
    const sc = scroller(); const y = sc ? sc.scrollTop : 0;
    fn();
    requestAnimationFrame(() => { if (sc) sc.scrollTop = y; });
  }

  /* ============================== 렌더: 상단 / 탭 ============================== */
  function myNickSafe() {
    if (ui.myNick) return ui.myNick;
    try {
      const s = sessionStorage.getItem('rt_mynick'); if (s) return s;
      const l = localStorage.getItem('rt_mynick'); if (l) return l;
    } catch (e) { /* ignore */ }
    return '꿀님';
  }
  function renderTopbar() {
    const nick = myNickSafe();
    const c = colorOf(nick);
    const av = $('#me-avatar');
    if (av) { av.className = 'avatar pal-' + c; av.textContent = avText(nick); }
    setText('#me-name', nick);
  }
  function renderTabs() {
    const ag = currentAgenda();
    setText('#tab-n-agendas', state.agendas.length ? String(state.agendas.length) : '');
    setText('#tab-n-chat', ag && state.messages.length ? String(state.messages.length) : '');
    setText('#tab-n-sum', ag ? (getMeta(ag).summaries.length ? String(getMeta(ag).summaries.length) : '') : '');
    ['agendas', 'chat', 'summary'].forEach((t) => {
      const v = $('#view-' + t);
      if (v) v.classList.toggle('active', t === ui.tab);
    });
    $$('.tab').forEach((b) => {
      const on = b.dataset.tab === ui.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  /* ============================== 렌더: 안건 목록 ============================== */
  function summaryTextOf(a) {
    const meta = getMeta(a);
    if (!meta.summaries.length) return '';
    return meta.summaries.map((s) => {
      const p = s.payload || {};
      return [p.headline, (p.keywords || []).join(' '), (p.consensus || []).map((x) => x.text).join(' '), (p.issues || []).map((x) => x.text).join(' '), (p.todos || []).map((x) => x.text).join(' ')].join(' ');
    }).join(' ');
  }
  function agendaMatches(a, q) {
    if (!q) return true;
    const ql = q.toLowerCase();
    const hay = [a.title, a.purpose, a.category, a.final_consensus, getMeta(a).conclusion, summaryTextOf(a)].join(' ').toLowerCase();
    if (hay.includes(ql)) return true;
    const c = state.msgCache[a.id];
    if (c) {
      return c.rows.some((m) => ((m.content || '') + ' ' + (m.summary || '') + ' ' + (m.author || '') + ' ' + (m.author_role || '')).toLowerCase().includes(ql));
    }
    return false;
  }
  function computeSnippets(q) {
    const ql = q.toLowerCase();
    ui.searchSnippets = {};
    state.agendas.forEach((a) => {
      const c = state.msgCache[a.id]; if (!c) return;
      for (const m of c.rows) {
        const hay = ((m.content || '') + ' ' + (m.summary || '') + ' ' + (m.author || '')).toLowerCase();
        if (hay.includes(ql)) {
          const raw = (m.content || '').replace(/\s+/g, ' ') + (m.summary ? ' · ' + m.summary : '');
          const i2 = raw.toLowerCase().indexOf(ql);
          const st = Math.max(0, (i2 >= 0 ? i2 : 0) - 24);
          ui.searchSnippets[a.id] = '“' + raw.slice(st, st + 90).trim() + '…”';
          break;
        }
      }
    });
  }
  function renderAgendas() {
    const chips = $('#status-chips');
    const q = ui.agendaQuery.trim().toLowerCase();
    const counts = { '전체': state.agendas.length };
    STATUSES.forEach((s) => { counts[s] = state.agendas.filter((a) => (a.status || '진행 중') === s).length; });
    chips.innerHTML = '';
    const list = state.agendas.filter((a) => {
      if (ui.statusFilter !== '전체' && (a.status || '진행 중') !== ui.statusFilter) return false;
      return agendaMatches(a, q);
    });
    const sig = JSON.stringify([
      list.map((a) => [a.id, a.title, a.status, a.category, a.round_num, a.updated_at, a.purpose, getMeta(a).summaries.length, getMeta(a).todos.filter((t) => t && !t.done).length, state.msgCache[a.id] ? state.msgCache[a.id].rows.length : -1]),
      ui.statusFilter, q, ui.searchSnippets, state.agendaId, counts
    ]);
    if (sig === ui.agendaListSig) return;
    ui.agendaListSig = sig;

    ['전체'].concat(STATUSES).forEach((s) => {
      const b = h('button', 'chip' + (ui.statusFilter === s ? ' active' : ''));
      b.type = 'button';
      b.appendChild(document.createTextNode(s));
      b.appendChild(h('span', 'cnt', String(counts[s] || 0)));
      b.onclick = () => { ui.statusFilter = s; renderAgendas(); };
      chips.appendChild(b);
    });

    const box = $('#agenda-list');
    box.innerHTML = '';
    if (!state.agendas.length) {
      const ec = h('div', 'empty-card card');
      ec.appendChild(h('h3', '', '아직 안건이 없어요'));
      ec.appendChild(h('p', '', '첫 안건을 만들고 피클 1 · 피클 2 · 피클 3 · 뮤즈 · 지피티 · 꿀님의 토론을 시작해 보세요. 5분 동안 새 발언이 없으면 통합 요약이 자동으로 정리돼요.'));
      const acts = h('div', 'empty-actions');
      const b1 = h('button', 'btn key big', '+ 첫 안건 만들기'); b1.type = 'button'; b1.onclick = openNewAgendaSheet;
      acts.appendChild(b1); ec.appendChild(acts); box.appendChild(ec);
      return;
    }
    if (!list.length) {
      const nf = h('div', 'empty-inline');
      nf.appendChild(h('h3', '', '조건에 맞는 안건이 없어요'));
      nf.appendChild(h('p', '', q ? '다른 키워드로 검색해 보거나 상태 필터를 넓혀 보세요.' : '상태 필터를 넓혀 보세요.'));
      box.appendChild(nf);
      return;
    }
    list.forEach((a) => box.appendChild(buildAgendaCard(a, q)));
  }
  function buildAgendaCard(a, q) {
    const btn = h('button', 'agenda-card'); btn.type = 'button'; btn.dataset.id = a.id; btn.dataset.testid = 'agenda-item';
    if (a.id === state.agendaId) btn.style.boxShadow = '0 0 0 2px var(--key)';
    const meta = getMeta(a);
    const cached = state.msgCache[a.id];
    const msgCount = cached ? cached.rows.length : null;
    const top = h('div', 'agenda-top');
    const st = a.status || '진행 중';
    top.appendChild(h('span', 'status-tag st-' + st.replace(/\s+/g, ''), st));
    top.appendChild(h('span', 'agenda-meta', '제 ' + (Number(a.round_num) || 1) + '차' + (msgCount != null ? ' · 발언 ' + msgCount : '') + ' · 통합 요약 ' + meta.summaries.length + (meta.todos.length ? ' · 할 일 ' + meta.todos.filter((t) => !t.done).length + '/' + meta.todos.length : '')));
    btn.appendChild(top);
    btn.appendChild(h('div', 'agenda-title', a.title || '(제목 없음)'));
    if (a.purpose) btn.appendChild(h('p', 'agenda-purpose', a.purpose));
    if (q && ui.searchSnippets[a.id]) btn.appendChild(h('p', 'agenda-snippet', ui.searchSnippets[a.id]));
    const foot = h('div', 'agenda-foot');
    if (cached && cached.rows.length) {
      const lm = cached.rows[cached.rows.length - 1];
      const nm = lm.author;
      const av = h('span', 'avatar xs pal-' + colorOf(nm), avText(nm));
      foot.appendChild(av); foot.appendChild(h('span', '', nm));
      foot.appendChild(h('span', 'sep', '·'));
      foot.appendChild(h('span', '', '마지막 발언 ' + fmtAgo(lm.created_at)));
    } else {
      foot.appendChild(h('span', '', '아직 발언 없음'));
    }
    foot.appendChild(h('span', 'sep', '·'));
    foot.appendChild(h('span', '', '수정 ' + fmtAgo(a.updated_at)));
    btn.appendChild(foot);
    btn.onclick = () => selectAgenda(a.id);
    return btn;
  }

  let searchTimer = null;
  function onAgendaSearchInput() {
    const v = $('#agenda-search').value;
    ui.agendaQuery = v;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      const q = v.trim();
      if (!q) { ui.searchSnippets = {}; renderAgendas(); return; }
      ui.agendaListSig = '';
      renderAgendas(); // 즉시 1차 필터
      await ensureSearchData();
      if (ui.agendaQuery.trim() !== q) return;
      computeSnippets(q);
      ui.agendaListSig = '';
      renderAgendas();
    }, 260);
  }
  async function ensureSearchData() {
    const now = Date.now();
    const todo = state.agendas.filter((a) => !state.msgCache[a.id] || (now - state.msgCache[a.id].ts) > 60000);
    if (!todo.length) return;
    let i = 0;
    async function worker() {
      while (i < todo.length) {
        const a = todo[i++];
        try {
          const rows = await fetchMessages(a.id, a);
          state.msgCache[a.id] = { rows, ts: Date.now() };
        } catch (e) { /* ignore */ }
      }
    }
    await Promise.all([worker(), worker(), worker()]);
  }
  async function prefetchAll() {
    try {
      await ensureSearchData();
      ui.agendaListSig = '';
      renderAgendas();
    } catch (e) { /* ignore */ }
  }

  /* ============================== 렌더: 채팅 상단 / 보드 / 투표 / 필터 / 발언자 ============================== */
  function renderChatHead() {
    const ag = currentAgenda();
    $('#chat-empty').hidden = !!ag;
    $('#chat-main').hidden = !ag;
    if (!ag) { ui.headSig = ''; return; }
    const headSig = JSON.stringify([ag.id, ag.title, ag.status || '', ag.round_num || 1, state.agendas.map((a) => [a.id, a.title])]);
    if (ui.headSig !== headSig) {
      ui.headSig = headSig;
      const sel = $('#agenda-select');
      sel.innerHTML = '';
      state.agendas.forEach((a) => {
        const o = document.createElement('option');
        o.value = a.id; o.textContent = a.title || '(제목 없음)';
        if (a.id === ag.id) o.selected = true;
        sel.appendChild(o);
      });
      setText('#chat-title', ag.title || '(제목 없음)');
      const curStatus = STATUSES.includes(ag.status) ? ag.status : '진행 중';
      const pills = $('#status-pills'); pills.innerHTML = '';
      STATUSES.forEach((s) => {
        const b = h('button', 'pill st-' + s.replace(/\s+/g, '') + (curStatus === s ? ' active' : ''), s);
        b.type = 'button';
        b.setAttribute('aria-pressed', curStatus === s ? 'true' : 'false');
        b.onclick = () => { if (curStatus !== s) setAgendaStatus(s); };
        pills.appendChild(b);
      });
      setText('#chat-round', '제 ' + (Number(ag.round_num) || 1) + '차');
    }
    renderBoard();
    renderPolls();
    renderFilterChips();
    renderSpeakerChips();
    renderReplyPreview();
    renderPendingImages();
    $('#review-panel').hidden = $('#msg-type').value !== '상호검수';
  }

  function renderBoard() {
    const ag = currentAgenda(); if (!ag) return;
    const meta = getMeta(ag);
    const boardSig = JSON.stringify([ag.id, meta.conclusion, meta.conclusion_auto, meta.todos, ui.boardOpen, ui.editingConclusion]);
    if (ui.boardSig === boardSig) return;
    ui.boardSig = boardSig;
    const card = $('#board-card');
    card.classList.toggle('closed', !ui.boardOpen);
    $('#board-toggle').setAttribute('aria-expanded', ui.boardOpen ? 'true' : 'false');
    const todos = meta.todos;
    const done = todos.filter((t) => t.done).length;
    setText('#board-sub', todos.length ? ('할 일 ' + done + '/' + todos.length + ' 완료' + (meta.conclusion ? '' : ' · 결론 미작성')) : '할 일과 최종 결론을 여기에 모아 둬요');
    const body = $('#board-body'); body.innerHTML = '';
    const conclusion = meta.conclusion || '';
    const cbox = h('div', 'conclusion-box');
    cbox.appendChild(h('div', 'conclusion-label', '최종 결론' + (meta.conclusion_auto ? ' · 통합 요약에서 자동 정리' : '')));
    if (ui.editingConclusion) {
      const ta = document.createElement('textarea');
      ta.className = 'field'; ta.value = conclusion; ta.placeholder = '최종 결론을 한두 문장으로 적어 주세요'; ta.maxLength = 500;
      cbox.appendChild(ta);
      const row = h('div', 'row'); row.style.marginTop = '8px'; row.style.justifyContent = 'flex-end'; row.style.gap = '8px';
      const cancel = h('button', 'btn sm', '취소'); cancel.type = 'button';
      cancel.onclick = () => { ui.editingConclusion = false; renderBoard(); };
      const save = h('button', 'btn sm key', '결론 저장'); save.type = 'button';
      save.onclick = async () => {
        const v = ta.value.trim(); save.disabled = true;
        try {
          const res = await mutateAgendaMeta(ag.id, (m2, work) => {
            m2.conclusion = v; m2.conclusion_auto = false; work.final_consensus = v; return true;
          });
          ui.editingConclusion = false;
          afterAgendaMutated(res);
          toast('최종 결론을 저장했어요');
        } catch (e) { save.disabled = false; toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };
      row.appendChild(cancel); row.appendChild(save); cbox.appendChild(row);
      setTimeout(() => { try { ta.focus(); } catch (e) {} }, 0);
    } else {
      cbox.appendChild(h('div', 'conclusion-text' + (conclusion ? '' : ' empty'), conclusion || '아직 최종 결론이 없어요. 통합 요약이 만들어지면 여기에 자동으로 정리되고, 직접 적을 수도 있어요.'));
      const eb = h('button', 'btn sm', '결론 직접 수정'); eb.type = 'button'; eb.style.marginTop = '10px';
      eb.onclick = () => { ui.editingConclusion = true; renderBoard(); };
      cbox.appendChild(eb);
    }
    body.appendChild(cbox);

    if (todos.length) {
      const ul = h('ul', 'todo-list');
      todos.forEach((t) => {
        const li = h('li', 'todo-item' + (t.done ? ' done' : ''));
        const chk = h('button', 'check'); chk.type = 'button';
        chk.setAttribute('role', 'checkbox'); chk.setAttribute('aria-checked', t.done ? 'true' : 'false');
        chk.setAttribute('aria-label', (t.done ? '완료 해제: ' : '완료 체크: ') + t.text);
        chk.appendChild(h('i', '', '✓'));
        chk.onclick = async () => {
          try {
            const res = await mutateAgendaMeta(ag.id, (m2) => {
              const arr = Array.isArray(m2.todos) ? m2.todos : [];
              const it = arr.find((x) => x.id === t.id); if (it) it.done = !it.done;
              m2.todos = arr; return true;
            });
            preserveScroll(() => afterAgendaMutated(res));
          } catch (e) { toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
        };
        const txt = h('span', 'todo-text', t.text);
        const del = h('button', 'todo-del', '✕'); del.type = 'button'; del.setAttribute('aria-label', '할 일 삭제');
        del.onclick = async () => {
          try {
            const res = await mutateAgendaMeta(ag.id, (m2) => { m2.todos = (Array.isArray(m2.todos) ? m2.todos : []).filter((x) => x.id !== t.id); return true; });
            preserveScroll(() => afterAgendaMutated(res));
            toast('할 일을 지웠어요');
          } catch (e) { toast('삭제 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
        };
        li.appendChild(chk); li.appendChild(txt); li.appendChild(del); ul.appendChild(li);
      });
      body.appendChild(ul);
    }

    const form = document.createElement('form'); form.className = 'todo-add';
    const inp = document.createElement('input'); inp.className = 'field'; inp.type = 'text';
    inp.placeholder = '할 일 추가 (예: 견적서 문구 수정)'; inp.maxLength = 200; inp.autocomplete = 'off';
    const add = h('button', 'btn sm', '추가'); add.type = 'submit';
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const v = inp.value.trim(); if (!v) { inp.focus(); return; }
      add.disabled = true;
      try {
        const nowIso = new Date().toISOString();
        const res = await mutateAgendaMeta(ag.id, (m2) => {
          const arr = Array.isArray(m2.todos) ? m2.todos : [];
          arr.push({ id: uid('t'), text: v, done: false, source: 'manual', created_at: nowIso });
          m2.todos = arr; return true;
        });
        afterAgendaMutated(res);
        const ni = $('#board-body .todo-add input'); if (ni) ni.focus();
      } catch (e) { toast('추가 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      finally { add.disabled = false; }
    };
    form.appendChild(inp); form.appendChild(add); body.appendChild(form);
  }

  function renderPolls() {
    const ag = currentAgenda(); const wrap = $('#polls-wrap');
    if (!ag) { wrap.innerHTML = ''; ui.pollSig = ''; return; }
    const meta = getMeta(ag); const sp = speakerOf();
    const pollSig = JSON.stringify([ag.id, meta.polls, sp.name, ui.confirmPollDelete]);
    if (ui.pollSig === pollSig) return;
    ui.pollSig = pollSig;
    wrap.innerHTML = '';
    meta.polls.forEach((pl) => {
      const options = Array.isArray(pl.options) ? pl.options : [];
      const votes = (pl.votes && typeof pl.votes === 'object') ? pl.votes : {};
      const votersByOpt = options.map(() => []);
      Object.keys(votes).forEach((name) => { const i = Number(votes[name]); if (i >= 0 && i < options.length) votersByOpt[i].push(name); });
      const total = votersByOpt.reduce((s, a) => s + a.length, 0);
      const myIdx = Object.prototype.hasOwnProperty.call(votes, sp.name) ? Number(votes[sp.name]) : -1;

      const card = h('article', 'poll card');
      const head = h('div', 'poll-head');
      head.appendChild(h('div', 'poll-q', 'Q. ' + (pl.question || '')));
      const del = h('button', 'poll-del' + (ui.confirmPollDelete === pl.id ? ' confirm' : ''), ui.confirmPollDelete === pl.id ? '정말 삭제?' : '✕');
      del.type = 'button'; del.setAttribute('aria-label', '투표 삭제');
      del.onclick = async () => {
        if (ui.confirmPollDelete === pl.id) {
          ui.confirmPollDelete = '';
          try {
            const res = await mutateAgendaMeta(ag.id, (m2) => { m2.polls = (Array.isArray(m2.polls) ? m2.polls : []).filter((x) => x.id !== pl.id); return true; });
            preserveScroll(() => afterAgendaMutated(res));
            toast('투표를 삭제했어요');
          } catch (e) { toast('삭제 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
        } else {
          ui.confirmPollDelete = pl.id; renderPolls();
          setTimeout(() => { if (ui.confirmPollDelete === pl.id) { ui.confirmPollDelete = ''; renderPolls(); } }, 3500);
        }
      };
      head.appendChild(del); card.appendChild(head);

      const opts = h('div', 'poll-opts');
      options.forEach((optText, idx) => {
        const count = votersByOpt[idx].length;
        const pct = total ? Math.round(count / total * 100) : 0;
        const b = h('button', 'poll-opt' + (myIdx === idx ? ' voted' : '')); b.type = 'button';
        const top = h('div', 'poll-opt-top');
        top.appendChild(h('span', 'opt-text', optText));
        top.appendChild(h('span', 'opt-count', count + '표 · ' + pct + '%'));
        b.appendChild(top);
        const bar = h('div', 'bar'); const fill = document.createElement('i'); fill.style.width = Math.max(0, Math.min(100, pct)) + '%'; bar.appendChild(fill);
        b.appendChild(bar);
        if (votersByOpt[idx].length) {
          const vs = h('div', 'voters');
          votersByOpt[idx].forEach((vn) => {
            const chip = h('span', 'voter pal-' + colorOf(vn));
            chip.appendChild(h('span', 'avatar xs', avText(vn)));
            chip.appendChild(document.createTextNode(vn));
            vs.appendChild(chip);
          });
          b.appendChild(vs);
        }
        b.onclick = async () => {
          try {
            const res = await mutateAgendaMeta(ag.id, (m2) => {
              const arr = Array.isArray(m2.polls) ? m2.polls : [];
              const p2 = arr.find((x) => x.id === pl.id);
              if (p2) { p2.votes = Object.assign({}, p2.votes || {}); p2.votes[sp.name] = idx; }
              m2.polls = arr; return true;
            });
            preserveScroll(() => afterAgendaMutated(res));
            toast(sp.name + ' 이름으로 투표했어요');
          } catch (e) { toast('투표 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
        };
        opts.appendChild(b);
      });
      card.appendChild(opts);
      const foot = h('div', 'poll-foot');
      foot.appendChild(h('span', '', '총 ' + total + '표'));
      foot.appendChild(h('span', '', '·'));
      foot.appendChild(h('span', '', '지금은 "' + sp.name + '"(으)로 투표돼요'));
      card.appendChild(foot);
      wrap.appendChild(card);
    });
  }

  function renderFilterChips() {
    const ag = currentAgenda();
    const filterSig = JSON.stringify([ag ? ag.id : '', state.messages.map((m) => m.author + ':' + (m.starred ? 1 : 0)), ui.filterAuthor, ui.filterStar, Array.from(state.cm.entries())]);
    if (ui.filterSig === filterSig) return;
    ui.filterSig = filterSig;
    const box = $('#filter-chips'); box.innerHTML = '';
    const msgs = state.messages;
    const all = h('button', 'chip' + (!ui.filterAuthor && !ui.filterStar ? ' active' : ''));
    all.type = 'button';
    all.appendChild(document.createTextNode('전체'));
    all.appendChild(h('span', 'cnt', String(msgs.length)));
    all.onclick = () => { ui.filterAuthor = null; ui.filterStar = false; saveView(); renderFilterChips(); preserveScroll(() => renderMessages()); };
    box.appendChild(all);

    const starN = msgs.filter((m) => m.starred).length;
    const star = h('button', 'chip' + (ui.filterStar ? ' active' : ''));
    star.type = 'button';
    star.appendChild(document.createTextNode('★ 별표만'));
    star.appendChild(h('span', 'cnt', String(starN)));
    star.onclick = () => { ui.filterStar = !ui.filterStar; renderFilterChips(); preserveScroll(() => renderMessages()); };
    box.appendChild(star);

    const counts = {};
    msgs.forEach((m) => { counts[m.author] = (counts[m.author] || 0) + 1; });
    if (ui.filterAuthor && !counts[ui.filterAuthor]) ui.filterAuthor = null;
    const order = PRESET_NAMES.slice();
    Object.keys(counts).forEach((n) => { if (!order.includes(n)) order.push(n); });
    order.forEach((n) => {
      if (!counts[n]) return;
      const b = h('button', 'chip pal-' + colorOf(n) + (ui.filterAuthor === n ? ' active' : ''));
      b.type = 'button';
      b.appendChild(h('span', 'avatar xs', avText(n)));
      b.appendChild(document.createTextNode(n));
      b.appendChild(h('span', 'cnt', String(counts[n])));
      b.onclick = () => { ui.filterAuthor = (ui.filterAuthor === n) ? null : n; saveView(); renderFilterChips(); preserveScroll(() => renderMessages()); };
      box.appendChild(b);
    });
  }

  function speakerOf() {
    const nick = myNickSafe();
    if (!ui.speaker || ui.speaker.kind === 'me') return { kind: 'me', name: nick, role: roleForName(nick, currentAgenda()) };
    if (ui.speaker.kind === 'name' && ui.speaker.name) return { kind: 'name', name: ui.speaker.name, role: roleForName(ui.speaker.name, currentAgenda()) };
    if (ui.speaker.kind === 'other' && ui.speaker.name) return { kind: 'other', name: ui.speaker.name, role: roleForName(ui.speaker.name, currentAgenda()) };
    return { kind: 'me', name: nick, role: roleForName(nick, currentAgenda()) };
  }
  function renderSpeakerChips() {
    const box = $('#speaker-chips');
    const agS = currentAgenda();
    const spkSig = JSON.stringify([agS ? agS.id : '', ui.speaker, myNickSafe(), agS ? getMeta(agS).presets : {}, agS ? getMeta(agS).participants_custom : [], Array.from(state.cm.entries())]);
    if (ui.spkSig === spkSig) return;
    ui.spkSig = spkSig;
    box.innerHTML = '';
    const nick = myNickSafe();
    const me = h('button', 'chip pal-' + colorOf(nick) + (ui.speaker.kind === 'me' ? ' active' : ''));
    me.type = 'button';
    me.appendChild(h('span', 'avatar xs', avText(nick)));
    me.appendChild(document.createTextNode(nick + ' (나)'));
    me.onclick = () => { ui.speaker = { kind: 'me' }; renderSpeakerChips(); renderPolls(); renderReplyPreview(); };
    box.appendChild(me);
    PRESETS.forEach((p) => {
      if (p.name === nick) return;
      const active = ui.speaker.kind === 'name' && ui.speaker.name === p.name;
      const b = h('button', 'chip pal-' + colorOf(p.name) + (active ? ' active' : '')); b.type = 'button';
      b.appendChild(h('span', 'avatar xs', avText(p.name)));
      b.appendChild(document.createTextNode(p.name));
      b.onclick = () => { ui.speaker = { kind: 'name', name: p.name }; renderSpeakerChips(); renderPolls(); renderReplyPreview(); };
      box.appendChild(b);
    });
    if (ui.speaker.kind === 'other' && ui.speaker.name && ui.speaker.name !== nick) {
      const b = h('button', 'chip pal-' + colorOf(ui.speaker.name) + ' active'); b.type = 'button';
      b.appendChild(h('span', 'avatar xs', avText(ui.speaker.name)));
      b.appendChild(document.createTextNode(ui.speaker.name + ' (대리)'));
      b.onclick = () => { ui.speaker = { kind: 'me' }; renderSpeakerChips(); renderPolls(); renderReplyPreview(); };
      box.appendChild(b);
    }
    const other = h('button', 'chip'); other.type = 'button';
    other.appendChild(document.createTextNode('+ 다른 이름'));
    other.onclick = () => {
      const r = $('#other-name-row'); r.hidden = false;
      const inp = $('#other-name-input');
      inp.value = ui.speaker.kind === 'other' ? ui.speaker.name : '';
      setTimeout(() => { try { inp.focus(); } catch (e) {} }, 20);
    };
    box.appendChild(other);
    updateComposerState();
  }
  function renderReplyPreview() {
    const el = $('#reply-preview');
    const m = ui.replyTo ? state.messages.find((x) => x.id === ui.replyTo) : null;
    if (!m) { el.hidden = true; ui.replyTo = null; return; }
    el.hidden = false;
    setText('#reply-preview-text', m.author + '에게 답글 · “' + (m.summary || clip(m.content, 46)) + '”');
  }
  function renderPendingImages() {
    const box = $('#pending-images'); box.innerHTML = '';
    if (!ui.pendingImages.length) { box.hidden = true; updateComposerState(); return; }
    box.hidden = false;
    ui.pendingImages.forEach((im, i) => {
      const d = h('div', 'pend');
      const img = document.createElement('img'); img.src = im.src; img.alt = im.name || '첨부 이미지';
      const x = h('button', '', '✕'); x.type = 'button'; x.setAttribute('aria-label', '첨부 취소');
      x.onclick = () => { ui.pendingImages.splice(i, 1); renderPendingImages(); };
      d.appendChild(img); d.appendChild(x);
      box.appendChild(d);
    });
    updateComposerState();
  }

  /* ============================== 렌더: 메시지 ============================== */
  function authorOf(m) {
    return {
      name: m.author,
      role: m.author_role || roleForName(m.author, currentAgenda()),
      color: colorOf(m.author),
      legacy: Object.prototype.hasOwnProperty.call(LEGACY_COLOR, m.author)
    };
  }
  function buildMessageCard(m) {
    const a = authorOf(m);
    const card = h('article', 'msg pal-' + a.color + (a.name === myNickSafe() ? ' self' : ''));
    card.dataset.id = m.id; card.dataset.author = a.name; card.dataset.testid = 'message';

    // 답글 배지
    if (m.parent_id) {
      const pm = state.messages.find((x) => x.id === m.parent_id);
      const badge = h('button', 'reply-badge'); badge.type = 'button';
      if (pm) {
        const pa = authorOf(pm);
        badge.appendChild(h('span', '', '↳'));
        badge.appendChild(h('span', 'rb-text', pa.name + '에게 답글 · “' + (pm.summary || clip(pm.content, 40)) + '”'));
        badge.onclick = () => {
          const target = document.querySelector('.msg[data-id="' + escAttr(pm.id) + '"]');
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'center' });
            target.classList.add('flash');
            setTimeout(() => target.classList.remove('flash'), 1400);
          }
        };
      } else {
        badge.disabled = true;
        badge.appendChild(h('span', 'rb-text', '↳ 이전 발언에 대한 답글'));
      }
      card.appendChild(badge);
    }

    // 헤더
    const head = h('div', 'msg-head');
    head.appendChild(h('span', 'avatar', avText(a.name)));
    const who = h('div', 'msg-who');
    who.appendChild(h('div', 'msg-name', a.name));
    who.appendChild(h('div', 'msg-role', a.role || (a.legacy ? '' : '참여자') + (m.round_num > 1 ? ' · 제 ' + m.round_num + '차' : '')));
    head.appendChild(who);
    if (m.msg_type && m.msg_type !== '의견') head.appendChild(h('span', 'msg-type t-' + m.msg_type, m.msg_type));
    const time = h('time', 'msg-time', fmtTime(m.created_at)); time.dateTime = m.created_at || '';
    head.appendChild(time);
    card.appendChild(head);

    // 본문 (기본 10줄 접힘)
    const body = h('div', 'msg-body clamped');
    body.textContent = prettyText(m.content);
    card.appendChild(body);
    const toggle = h('button', 'msg-toggle', '펼쳐보기 ▾'); toggle.type = 'button'; toggle.hidden = true; toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = () => {
      ui.expanded[m.id] = !ui.expanded[m.id];
      syncClamp(card);
      if (!ui.expanded[m.id]) {
        const top = card.getBoundingClientRect().top;
        if (top < 90) card.scrollIntoView({ block: 'start' });
      }
    };
    card.appendChild(toggle);

    // 핵심 요약 박스 (본문 바로 밑에 항상 표시)
    const sum = h('div', 'msg-summary');
    if (ui.editingSummaryId === m.id) {
      const ed = h('div', 'sum-editor');
      const inp = h('input', 'field'); inp.type = 'text'; inp.maxLength = 200; inp.value = m.summary || ''; inp.placeholder = '한 줄 요약';
      const r = h('div', 'row');
      const cBtn = h('button', 'btn sm', '취소'); cBtn.type = 'button';
      cBtn.onclick = () => { ui.editingSummaryId = null; renderMessages({ force: true }); };
      const sBtn = h('button', 'btn sm key', '저장'); sBtn.type = 'button';
      sBtn.onclick = async () => {
        const v = inp.value.trim(); sBtn.disabled = true;
        try {
          const res = await mutateAgendaMeta(m.agenda_id, (meta2) => {
            const ov = Object.assign({}, meta2.msg_overrides || {});
            const cur = Object.assign({}, ov[m.id] || {});
            if (v) cur.summary = v; else delete cur.summary;
            if (Object.keys(cur).length) ov[m.id] = cur; else delete ov[m.id];
            meta2.msg_overrides = ov; return true;
          });
          ui.editingSummaryId = null;
          preserveScroll(() => { afterAgendaMutated(res); renderMessages({ force: true }); });
          toast('핵심 요약을 저장했어요');
        } catch (e) { sBtn.disabled = false; toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };
      r.appendChild(cBtn); r.appendChild(sBtn);
      ed.appendChild(inp); ed.appendChild(r);
      sum.appendChild(ed);
      setTimeout(() => { try { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {} }, 0);
    } else {
      sum.appendChild(h('span', 'sum-label', '핵심 요약'));
      sum.appendChild(h('span', 'sum-text', m.summary || ''));
      const eBtn = h('button', 'sum-edit', '수정'); eBtn.type = 'button';
      eBtn.onclick = () => { ui.editingSummaryId = m.id; renderMessages({ force: true }); };
      sum.appendChild(eBtn);
    }
    card.appendChild(sum);

    // 이미지 + 전·후 비교
    if (m.images && m.images.length) {
      const grid = h('div', 'msg-images' + (m.images.length === 1 ? ' single' : ''));
      m.images.forEach((im, i) => {
        const b = h('button', 'thumb'); b.type = 'button'; b.setAttribute('aria-label', '이미지 크게 보기');
        const img = document.createElement('img'); img.src = im.src; img.alt = im.name || '첨부 이미지'; img.loading = 'lazy';
        b.appendChild(img);
        b.onclick = () => openLightbox(m.images, i);
        grid.appendChild(b);
      });
      card.appendChild(grid);
      if (m.images.length >= 2) {
        const cb = h('button', 'btn sm compare-btn', '전 · 후 나란히 보기'); cb.type = 'button';
        cb.onclick = () => openCompare(m.images, 0, 1);
        card.appendChild(cb);
      }
    }

    // 상호검수 체크
    if (m.checks.length || m.agreement) {
      const wrap = h('div', 'msg-checks');
      m.checks.forEach((k) => wrap.appendChild(h('span', 'check-pill', '✓ ' + k)));
      if (m.agreement) wrap.appendChild(h('span', 'agree-badge agree-' + String(m.agreement).replace(/\s+/g, ''), '합의 여부: ' + m.agreement));
      card.appendChild(wrap);
    }

    // 액션: 답글 / 별표 / 더보기
    const acts = h('div', 'msg-actions');
    const replyBtn = h('button', 'act', '↩ 답글'); replyBtn.type = 'button'; replyBtn.dataset.testid = 'reply-btn';
    replyBtn.onclick = () => startReply(m.id);
    acts.appendChild(replyBtn);
    const starBtn = h('button', 'act star' + (m.starred ? ' on' : ''), m.starred ? '★' : '☆');
    starBtn.type = 'button';
    starBtn.setAttribute('aria-pressed', m.starred ? 'true' : 'false');
    starBtn.setAttribute('aria-label', m.starred ? '별표 해제' : '중요 발언 별표');
    starBtn.dataset.testid = 'star-btn';
    starBtn.onclick = async () => {
      starBtn.disabled = true;
      try {
        const target = !m.starred;
        const res = await mutateAgendaMeta(m.agenda_id, (meta2) => {
          const ov = Object.assign({}, meta2.msg_overrides || {});
          const cur = Object.assign({}, ov[m.id] || {});
          cur.starred = target;
          ov[m.id] = cur;
          meta2.msg_overrides = ov; return true;
        });
        preserveScroll(() => { afterAgendaMutated(res); renderMessages({ force: true }); });
        if (target) toast('중요 발언으로 별표했어요. 상단 ★ 별표만에서 모아 볼 수 있어요');
      } catch (e) { starBtn.disabled = false; toast('별표 저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
    };
    acts.appendChild(starBtn);
    const moreBtn = h('button', 'act more', '⋯'); moreBtn.type = 'button'; moreBtn.setAttribute('aria-label', '더보기');
    moreBtn.onclick = () => openMessageMenu(m);
    acts.appendChild(moreBtn);
    card.appendChild(acts);

    return card;
  }
  function syncClamp(card) {
    const body = card.querySelector('.msg-body');
    const btn = card.querySelector('.msg-toggle');
    if (!body) return;
    const id = card.dataset.id;
    if (ui.expanded[id]) {
      body.classList.remove('clamped');
      if (btn) { btn.hidden = false; btn.textContent = '접기 ▴'; btn.setAttribute('aria-expanded', 'true'); }
      return;
    }
    body.classList.add('clamped');
    const over = body.scrollHeight > body.clientHeight + 2;
    if (btn) {
      btn.hidden = !over;
      btn.textContent = '펼쳐보기 ▾';
      btn.setAttribute('aria-expanded', 'false');
    }
  }
  function renderMessages(opts) {
    opts = opts || {};
    const listEl = $('#msg-list');
    const ag = currentAgenda();
    if (!ag) { listEl.innerHTML = ''; ui.msgSig = ''; setText('#chat-search-info', ''); return; }
    const sig = JSON.stringify([
      state.agendaId, ui.filterAuthor, ui.filterStar, ui.chatQuery,
      state.messages.map((m) => [m.id, m.content.length, m.summary, m.starred, m.images.length, m.checks.length, m.agreement, m.parent_id, m.msg_type, m.round_num])
    ]);
    if (sig === ui.msgSig && !opts.force) return;
    ui.msgSig = sig;

    const q = ui.chatQuery.trim().toLowerCase();
    const msgs = state.messages;
    listEl.innerHTML = '';

    if (!msgs.length) {
      const es = h('div', 'empty-inline');
      es.appendChild(h('h3', '', '첫 발언을 기다리고 있어요'));
      es.appendChild(h('p', '', '아래 입력창에 발언을 붙여넣거나, “AI 전달용 브리프 복사”로 피클 1·2·3 · 뮤즈 · 지피티 대화에 물어보고 답변을 발언자에서 골라 등록해 보세요.'));
      listEl.appendChild(es);
      setText('#chat-search-info', '');
      return;
    }
    const filtered = msgs.filter((m) => {
      if (ui.filterAuthor && m.author !== ui.filterAuthor) return false;
      if (ui.filterStar && !m.starred) return false;
      if (q) {
        const hay = ((m.content || '') + ' ' + (m.summary || '') + ' ' + (m.author || '') + ' ' + (m.author_role || '')).toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (!filtered.length) {
      const nf = h('div', 'empty-inline');
      nf.appendChild(h('h3', '', '조건에 맞는 발언이 없어요'));
      nf.appendChild(h('p', '', '필터나 검색어를 바꿔 보세요.'));
      const clr = h('button', 'btn sm', '필터 모두 해제'); clr.type = 'button';
      clr.onclick = () => {
        ui.filterAuthor = null; ui.filterStar = false; ui.chatQuery = ''; $('#chat-search').value = '';
        renderFilterChips(); preserveScroll(() => renderMessages());
      };
      nf.appendChild(clr);
      listEl.appendChild(nf);
      setText('#chat-search-info', q ? '0개 일치' : '');
      return;
    }
    let lastRound = null;
    filtered.forEach((m) => {
      const r = Number(m.round_num) || 1;
      if (r !== lastRound) {
        const div = h('div', 'round-divider');
        div.appendChild(h('span', '', '제 ' + r + '차 토론'));
        listEl.appendChild(div);
        lastRound = r;
      }
      listEl.appendChild(buildMessageCard(m));
    });
    $$('.msg', listEl).forEach(syncClamp);
    setText('#chat-search-info', q ? filtered.length + '개 일치' : '');
  }

  /* ============================== 렌더: 통합 요약 ============================== */
  function buildSummaryText(ag, s) {
    const p = s.payload || {};
    const L = [];
    L.push('[통합 요약] ' + (ag ? ag.title : ''));
    L.push('정리 시각: ' + fmtDateTime(s.created_at) + ' · 발언 ' + (s.message_count || p.message_count || 0) + '개 · ' + (s.trigger === 'auto' ? '5분 무응답 자동 정리' : '직접 정리'));
    L.push('');
    if (p.headline) { L.push('■ 한 줄 핵심'); L.push(p.headline); L.push(''); }
    if (p.keywords && p.keywords.length) { L.push('■ 핵심 키워드'); L.push(p.keywords.join(', ')); L.push(''); }
    L.push('■ 참여자별 핵심 의견');
    (p.by_participant || []).forEach((b) => {
      L.push('- ' + b.name + (b.role ? ' (' + b.role + ')' : ''));
      (b.points || []).forEach((pt) => L.push('  · ' + pt));
    });
    L.push('');
    L.push('■ 공통 합의점');
    (p.consensus && p.consensus.length ? p.consensus : [{ text: '(정리된 합의점 없음)' }]).forEach((x) => L.push('- ' + (x.name ? x.name + ': ' : '') + x.text));
    L.push('');
    L.push('■ 남은 쟁점');
    (p.issues && p.issues.length ? p.issues : [{ text: '(정리된 쟁점 없음)' }]).forEach((x) => L.push('- ' + (x.name ? x.name + ': ' : '') + x.text));
    L.push('');
    L.push('■ 다음 할 일');
    (p.todos && p.todos.length ? p.todos : [{ text: '(정리된 할 일 없음)' }]).forEach((x) => L.push('- [ ] ' + (x.name ? x.name + ': ' : '') + x.text));
    return L.join('\n');
  }
  function sumSection(cls, title, buildBody) {
    const sec = h('section', 'sum-sec ' + cls);
    sec.appendChild(h('h4', '', title));
    buildBody(sec);
    return sec;
  }
  function appendSumItems(sec, items, emptyText) {
    if (!items || !items.length) { sec.appendChild(h('p', 'sum-none', emptyText)); return; }
    const ul = h('ul', 'sum-list');
    items.forEach((it) => {
      const li = h('li', 'sum-item');
      if (it.name) li.appendChild(h('span', 'who', it.name));
      li.appendChild(h('span', 'txt', it.text));
      ul.appendChild(li);
    });
    sec.appendChild(ul);
  }
  function buildSummaryCard(s, isLatest, ag) {
    const p = s.payload || {};
    const card = h('article', 'sum-card card');
    const head = h('div', 'sum-head');
    const hl = h('div', 'grow');
    hl.appendChild(h('h3', '', '통합 요약본'));
    const from = s.covered_from_at ? fmtTime(s.covered_from_at) : '';
    const to = s.covered_until_at ? fmtTime(s.covered_until_at) : fmtTime(s.created_at);
    hl.appendChild(h('div', 'sum-sub', (from ? from + ' ~ ' : '') + to + ' · 발언 ' + (s.message_count || 0) + '개 · ' + (s.trigger === 'auto' ? '5분 무응답 자동 정리' : '직접 정리')));
    head.appendChild(hl);
    head.appendChild(h('span', 'sum-tag' + (isLatest ? ' latest' : ''), isLatest ? '최신' : fmtAgo(s.created_at)));
    card.appendChild(head);

    const open = isLatest || ui.summaryOpen[s.id];
    if (p.headline) card.appendChild(h('div', 'sum-headline', p.headline));
    if (p.keywords && p.keywords.length) {
      const kws = h('div', 'kw-chips');
      p.keywords.forEach((k) => kws.appendChild(h('span', 'kw', '#' + k)));
      card.appendChild(kws);
    }
    const copyB = () => copyOrShow(buildSummaryText(ag, s), '통합본을 복사했어요. 카톡·노션에 붙여넣어 보세요.', '통합 요약 전문', '아래 통합 요약 전문을 길게 눌러 전체 선택한 뒤 복사해 카톡·노션에 붙여넣어 주세요.');
    if (!open) {
      card.appendChild(h('div', 'sum-collapsed-hint', '이전 통합 요약 · 펼쳐서 전체 보기'));
      const ob = h('button', 'btn sm sum-toggle', '펼쳐보기 ▾'); ob.type = 'button';
      ob.onclick = () => { ui.summaryOpen[s.id] = true; ui.summarySig = ''; renderSummaryView(); };
      card.appendChild(ob);
      const cp0 = h('div', 'sum-actions');
      const cbtn0 = h('button', 'btn sm key sum-copy-btn', '통합본 복사'); cbtn0.type = 'button'; cbtn0.onclick = copyB;
      cp0.appendChild(cbtn0); card.appendChild(cp0);
      return card;
    }

    card.appendChild(sumSection('bp-sec', '참여자별 핵심 의견', (sec) => {
      const bps = p.by_participant || [];
      if (!bps.length) { sec.appendChild(h('p', 'sum-none', '정리할 발언이 없었어요.')); return; }
      const wrap = h('div', 'bp-list');
      bps.forEach((b) => {
        ensurePalette(Number(b.color) || 0);
        const box = h('div', 'bp pal-' + (Number.isInteger(b.color) ? b.color : 0));
        const bh = h('div', 'bp-head');
        bh.appendChild(h('span', 'avatar sm', avText(b.name)));
        const nm = h('div', 'grow');
        nm.appendChild(h('div', 'bp-name', b.name));
        if (b.role) nm.appendChild(h('div', 'bp-role', b.role));
        bh.appendChild(nm); box.appendChild(bh);
        const ul = h('ul');
        (b.points || []).forEach((pt) => ul.appendChild(h('li', '', pt)));
        box.appendChild(ul); wrap.appendChild(box);
      });
      sec.appendChild(wrap);
    }));
    card.appendChild(sumSection('consensus', '공통 합의점', (sec) => appendSumItems(sec, p.consensus, '아직 뚜렷하게 정리된 합의점은 없어요.')));
    card.appendChild(sumSection('issues', '남은 쟁점', (sec) => appendSumItems(sec, p.issues, '두드러진 쟁점은 없어요.')));
    card.appendChild(sumSection('todos', '다음 할 일', (sec) => appendSumItems(sec, p.todos, '정리된 다음 할 일은 없어요. 위 “최종 결론 · 할 일”에 직접 추가해 보세요.')));

    const acts = h('div', 'sum-actions');
    const copyBtn = h('button', 'btn key sum-copy-btn', '통합본 복사'); copyBtn.type = 'button'; copyBtn.dataset.testid = 'summary-copy-btn'; copyBtn.onclick = copyB;
    acts.appendChild(copyBtn); card.appendChild(acts);
    if (!isLatest) {
      const cl = h('button', 'btn sm sum-toggle', '접기 ▴'); cl.type = 'button';
      cl.onclick = () => { ui.summaryOpen[s.id] = false; ui.summarySig = ''; renderSummaryView(); };
      card.appendChild(cl);
    }
    return card;
  }
  function renderSummaryView() {
    const ag = currentAgenda();
    $('#sum-empty').hidden = !!ag; $('#sum-main').hidden = !ag;
    if (!ag) { ui.summarySig = ''; return; }
    setText('#sum-title', ag.title || '(제목 없음)');
    const meta = getMeta(ag);
    if (!ui.issuesDirty) { const oi = $('#open-issues-input'); if (oi && oi.value !== (ag.open_issues || '')) oi.value = ag.open_issues || ''; }
    const sig = JSON.stringify([ag.id, meta.summaries.map((s) => s.id + ':' + s.trigger + ':' + (s.created_at || '')), ui.summaryOpen]);
    if (sig === ui.summarySig) return;
    ui.summarySig = sig;
    const list = $('#summary-list'); list.innerHTML = '';
    if (!meta.summaries.length) {
      const es = h('div', 'empty-inline');
      es.appendChild(h('h3', '', '아직 통합 요약이 없어요'));
      es.appendChild(h('p', '', '발언이 쌓인 뒤 마지막 발언 5분이 지나면 자동으로 정리돼요. 바로 정리하려면 위의 “지금 통합 요약 만들기”를 눌러 주세요.'));
      list.appendChild(es);
      return;
    }
    meta.summaries.forEach((s, idx) => list.appendChild(buildSummaryCard(s, idx === 0, ag)));
  }

  /* ============================== 5분 무응답 자동 통합 요약 ============================== */
  function uncoveredInfo() {
    const msgs = state.messages; const lm = msgs[msgs.length - 1];
    if (!lm) return { lm: null, uncovered: false };
    const ag = currentAgenda(); const meta = ag ? getMeta(ag) : null; const s0 = meta && meta.summaries[0];
    return { lm, uncovered: !(s0 && s0.covered_until === lm.id) };
  }
  function tick() {
    const info = uncoveredInfo();
    let txt = '';
    if (!state.agendaId) txt = '';
    else if (!info.lm) txt = '발언이 쌓이면 마지막 발언 5분 뒤 자동으로 통합 요약이 만들어져요';
    else if (!info.uncovered) txt = '최신 발언까지 통합 요약에 정리됐어요';
    else {
      const remain = AUTO_SECONDS - (Date.now() - info.lm.ts) / 1000;
      if (remain > 0) txt = '마지막 발언 후 5분이 지나면 통합 요약 자동 정리 · 남은 시간 ' + mmss(remain);
      else if (Date.now() >= ui.autoCooldownUntil) { txt = '5분이 지나 통합 요약을 정리하는 중…'; makeSummary('auto'); }
      else txt = '통합 요약을 정리하고 있어요…';
    }
    setText('#countdown-chat', txt);
    setText('#countdown-summary', txt);
  }
  async function makeSummary(trigger) {
    const ag = currentAgenda();
    if (!ag || !state.code) return;
    if (trigger === 'auto') { if (ui.autoBusy) return; ui.autoBusy = true; }
    const btn = $('#make-summary-btn');
    if (trigger !== 'auto' && btn) { btn.disabled = true; btn.textContent = '정리 중…'; }
    try {
      const rows = await rpc('rt_list_agendas', { p_code: state.code, p_search: '' });
      const listAg = Array.isArray(rows) ? rows : [];
      state.agendas = listAg;
      const fresh = listAg.find((a) => a.id === ag.id);
      if (!fresh) return;
      const freshMsgs = await fetchMessages(ag.id, fresh);
      if (state.agendaId === ag.id) {
        state.messages = freshMsgs;
        state.msgCache[ag.id] = { rows: freshMsgs, ts: Date.now() };
      }
      const last = freshMsgs[freshMsgs.length - 1];
      if (!last) return;
      const fmeta = getMeta(fresh);
      const latest = fmeta.summaries[0] || null;
      if (latest && latest.covered_until === last.id) {
        if (trigger !== 'auto') toast('새로 정리할 대화가 없어요. 최신 통합 요약을 보여드려요');
        else ui.autoCooldownUntil = Date.now() + 8000;
        return;
      }
      if (trigger === 'auto' && (Date.now() - last.ts) < AUTO_SECONDS * 1000) return;
      if (trigger === 'auto' && fmeta.raw.summary_lock_at && (Date.now() - Date.parse(fmeta.raw.summary_lock_at)) < 15000) {
        ui.autoCooldownUntil = Date.now() + 6000; return;
      }
      let uncovered = freshMsgs;
      if (latest && latest.covered_until) {
        const idx = freshMsgs.findIndex((m) => m.id === latest.covered_until);
        if (idx >= 0) uncovered = freshMsgs.slice(idx + 1);
      }
      if (!uncovered.length) return;
      const payload = buildSummaryPayload(uncovered, fresh);
      const nowIso = new Date().toISOString();
      const summary = {
        id: uid('s'), created_at: nowIso, trigger: trigger === 'auto' ? 'auto' : 'manual',
        covered_from_at: uncovered[0].created_at, covered_until: last.id, covered_until_at: last.created_at,
        message_count: uncovered.length, payload
      };
      let created = false;
      const res = await mutateAgendaMeta(ag.id, (meta2, work) => {
        const sums = Array.isArray(meta2.summaries) ? meta2.summaries : [];
        const lat = sums[0];
        if (lat && lat.covered_until === last.id) return false;
        if (trigger === 'auto' && meta2.summary_lock_at && (Date.now() - Date.parse(meta2.summary_lock_at)) < 15000) return false;
        meta2.summaries = [summary].concat(sums).slice(0, 30);
        meta2.summary_lock_at = nowIso;
        const curConc = typeof meta2.conclusion === 'string' ? meta2.conclusion.trim() : '';
        if (!curConc || meta2.conclusion_auto) {
          const newc = (payload.consensus && payload.consensus[0] && payload.consensus[0].text) || payload.headline || '';
          if (newc) { meta2.conclusion = clip(newc, 160); meta2.conclusion_auto = true; work.final_consensus = meta2.conclusion; }
        }
        const todos = Array.isArray(meta2.todos) ? meta2.todos : [];
        const existing = new Set(todos.map((t) => String(t.text || '').trim().slice(0, 60)));
        let autoCount = todos.filter((t) => t.source === 'summary').length;
        (payload.todos || []).forEach((td) => {
          if (autoCount >= 12) return;
          const txt = clip(td.text, 140);
          if (!txt || existing.has(txt.trim().slice(0, 60))) return;
          existing.add(txt.trim().slice(0, 60));
          todos.push({ id: uid('t'), text: txt, done: false, source: 'summary', created_at: nowIso });
          autoCount++;
        });
        meta2.todos = todos;
        created = true;
        return true;
      });
      if (created && res && !res.skipped) {
        resetViewSigs();
        applyOverridesToMessages();
        renderAll();
        toast(trigger === 'auto' ? '5분이 지나 방금 대화를 통합 요약으로 정리했어요' : '통합 요약을 만들었어요');
      } else if (trigger === 'auto') {
        ui.autoCooldownUntil = Date.now() + 8000;
      } else {
        toast('새로 정리할 대화가 없어요. 최신 통합 요약을 보여드려요');
      }
    } catch (e) {
      if (trigger === 'auto') ui.autoCooldownUntil = Date.now() + 8000;
      else toast('통합 요약 생성 실패: ' + (e && e.message ? e.message : '오류'), 'bad');
    } finally {
      if (trigger === 'auto') ui.autoBusy = false;
      if (trigger !== 'auto' && btn) { btn.disabled = false; btn.textContent = '지금 통합 요약 만들기'; }
    }
  }

  /* ============================== 렌더: 전체 / 동기화 ============================== */
  function renderAll() {
    const ag = currentAgenda();
    state.cm = buildColorMap(ag, state.messages, [myNickSafe()]);
    renderTopbar();
    renderTabs();
    renderAgendas();
    renderChatHead();
    renderMessages();
    renderSummaryView();
    tick();
  }
  function setTab(tab) {
    ui.tab = tab; saveView();
    renderTabs();
    const toBottom = tab === 'chat' && ui.scrollPending;
    if (toBottom) ui.scrollPending = false;
    if (tab === 'chat' || isWide()) setTimeout(() => { $$('.msg').forEach(syncClamp); if (toBottom) scrollToBottom(); }, 0);
    if (toBottom) scrollToBottom();
    if (tab === 'agendas' || tab === 'summary') renderAgendas();
  }
  function startPolling() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshAll(false); }, POLL_MS);
  }
  async function refreshAll(showToast) {
    if (!state.code) return;
    if (state.refreshing) { state.refreshQueued = true; return; }
    state.refreshing = true;
    try {
      const rows = await rpc('rt_list_agendas', { p_code: state.code, p_search: '' });
      const ags = Array.isArray(rows) ? rows : [];
      state.agendas = ags;
      if (!state.agendaId || !ags.some((a) => a.id === state.agendaId)) {
        state.agendaId = ags.length ? ags[0].id : null;
        state.messages = [];
        ui.filterAuthor = null; ui.filterStar = false; ui.chatQuery = '';
        const cs = $('#chat-search'); if (cs) cs.value = '';
        ui.replyTo = null; ui.editingConclusion = false; ui.editingSummaryId = null; ui.issuesDirty = false;
        ui.msgSig = ''; ui.summarySig = '';
        ui.headSig = ''; ui.boardSig = ''; ui.pollSig = ''; ui.filterSig = ''; ui.spkSig = '';
        if (state.agendaId) { try { sessionStorage.setItem('rt_room', state.agendaId); } catch (e) {} }
      }
      const ag = currentAgenda();
      if (ag) {
        const prevLen = state.messages.length;
        const near = isNearBottom();
        const msgs = await fetchMessages(ag.id, ag);
        state.messages = msgs;
        state.msgCache[ag.id] = { rows: msgs, ts: Date.now() };
        if (prevLen > 0 && msgs.length > prevLen && near) ui.scrollPending = true;
      } else state.messages = [];
      ui.lastRefreshAt = Date.now();
      updateUrl();
      renderAll();
      if (ui.scrollPending) { ui.scrollPending = false; scrollToBottom(); }
      tick();
    } catch (e) {
      console.warn('[roundtable] sync failed:', e && e.message ? e.message : e);
    } finally {
      state.refreshing = false;
      if (state.refreshQueued) { state.refreshQueued = false; setTimeout(() => refreshAll(false), 0); }
    }
  }
  async function selectAgenda(id, opts) {
    opts = opts || {};
    if (!id) return;
    if (state.agendaId === id) { if (!isWide()) setTab('chat'); return; }
    state.agendaId = id;
    try { sessionStorage.setItem('rt_room', id); } catch (e) { /* ignore */ }
    ui.filterAuthor = null; ui.filterStar = false; ui.chatQuery = '';
    const cs = $('#chat-search'); if (cs) cs.value = '';
    ui.replyTo = null; ui.editingConclusion = false; ui.editingSummaryId = null; ui.issuesDirty = false;
    resetViewSigs();
    ui.headSig = ''; ui.boardSig = ''; ui.pollSig = ''; ui.filterSig = ''; ui.spkSig = '';
    updateUrl(); saveView();
    const ag = currentAgenda();
    state.messages = (state.msgCache[id] && state.msgCache[id].rows) ? state.msgCache[id].rows.slice() : [];
    renderAll();
    setTab('chat');
    scrollToBottom();
    try {
      const msgs = await fetchMessages(id, ag);
      if (state.agendaId !== id) return;
      state.messages = msgs;
      state.msgCache[id] = { rows: msgs, ts: Date.now() };
      ui.msgSig = ''; ui.agendaListSig = '';
      renderAll();
      if (opts.scroll !== false) scrollToBottom();
      tick();
    } catch (e) {
      toast('토론 기록을 불러오지 못했어요: ' + (e && e.message ? e.message : '오류'), 'bad');
    }
  }
  async function setAgendaStatus(status) {
    const ag = currentAgenda(); if (!ag) return;
    try {
      const res = await mutateAgendaMeta(ag.id, (meta2, work) => { work.status = status; return true; });
      afterAgendaMutated(res);
      toast('안건 상태를 “' + status + '”(으)로 바꿨어요');
    } catch (e) { toast('상태 변경 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
  }
  async function saveOpenIssues() {
    const ag = currentAgenda(); if (!ag) return;
    const v = $('#open-issues-input').value;
    const btn = $('#save-issues-btn'); if (btn) btn.disabled = true;
    try {
      const res = await mutateAgendaMeta(ag.id, (meta2, work) => { work.open_issues = v; return true; });
      ui.issuesDirty = false;
      afterAgendaMutated(res);
      renderSummaryView();
      toast('미해결 쟁점을 저장했어요');
    } catch (e) { toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
    finally { if (btn) btn.disabled = false; }
  }

  /* ============================== 닉네임 / 초대 ============================== */
  function applyNick(v, opts) {
    opts = opts || {};
    const name = sanitizeNick(v) || '꿀님';
    ui.myNick = name;
    try {
      sessionStorage.setItem('rt_mynick', name);
      if (!opts.fromUrl || !localStorage.getItem('rt_mynick')) localStorage.setItem('rt_mynick', name);
    } catch (e) { /* ignore */ }
    if (ui.speaker.kind === 'me') ui.speaker = { kind: 'me' };
    ui.msgSig = '';
    renderAll();
    if (!opts.silent) toast('닉네임을 “' + name + '”(으)로 설정했어요. 입력창의 발언자도 함께 바뀌어요.');
  }
  function openNickSheet(first) {
    openSheet(first ? '어떤 이름으로 들어갈까요?' : '내 닉네임 바꾸기', (body) => {
      body.appendChild(h('p', 'sheet-desc', '채팅방에서 내가 말할 때 보여질 이름이에요. 여기에 적은 이름 그대로 발언자가 되고, 이름마다 전용 배경색이 배정돼요. 언제든 바꿀 수 있어요.'));
      const lab = h('label', 'f-label', '내 닉네임'); lab.htmlFor = 'nick-input'; body.appendChild(lab);
      const inp = h('input', 'field'); inp.id = 'nick-input'; inp.type = 'text'; inp.maxLength = 24; inp.autocomplete = 'off'; inp.placeholder = '예: 꿀님';
      inp.value = (() => { try { return sessionStorage.getItem('rt_mynick') || localStorage.getItem('rt_mynick') || ''; } catch (e) { return ui.myNick || ''; } })();
      body.appendChild(inp);
      const chips = h('div', 'chips wrap'); chips.style.marginTop = '8px';
      PRESETS.forEach((p) => {
        const b = h('button', 'chip pal-' + p.color, p.name); b.type = 'button';
        b.onclick = () => { inp.value = p.name; };
        chips.appendChild(b);
      });
      body.appendChild(chips);
      body.appendChild(h('p', 'sheet-hint', 'AI 답변을 붙여넣을 때는 입력창 위 “발언자”에서 피클 1~3 · 뮤즈 · 지피티를 고르거나 “다른 이름”으로 기록하면 그 이름과 색으로 남아요.'));
      const btn = h('button', 'btn key block', first ? '이 이름으로 입장' : '저장'); btn.type = 'button'; btn.dataset.testid = 'nick-save';
      btn.onclick = () => { applyNick(inp.value); closeSheet(); };
      body.appendChild(btn);
      if (!first) {
        const cancel = h('button', 'btn block', '닫기'); cancel.type = 'button'; cancel.style.marginTop = '8px';
        cancel.onclick = closeSheet; body.appendChild(cancel);
      }
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); btn.click(); } });
      setTimeout(() => { try { inp.focus(); } catch (e) {} }, 30);
    }, { hideClose: !!first });
  }
  async function copyInviteFor(name) {
    const n = sanitizeNick(name);
    if (!n) { toast('초대할 닉네임을 입력해 주세요.', 'bad'); return; }
    await copyOrShow(inviteUrlFor(n), '“' + n + '” 전용 초대 링크를 복사했어요. 이 링크로 들어가면 닉네임 입력 없이 바로 ' + n + '(으)로 입장해요.', '전용 초대 링크', '아래 링크를 길게 눌러 전체 선택한 뒤 복사해 주세요.');
  }
  function openShareSheet() {
    openSheet('공유 · 초대', (body) => {
      // 전용 초대 링크 (닉네임 자동 지정)
      const sec1 = h('div', 'share-section');
      sec1.appendChild(h('h3', '', '전용 초대 링크 (닉네임 자동 지정)'));
      sec1.appendChild(h('p', 'sheet-hint', '닉네임을 정해 링크를 보내면, 받은 사람은 닉네임 입력 시트 없이 그 이름으로 바로 입장해요. (#code=…&nick=…)'));
      const row = h('div', 'invite-row');
      const inp = h('input', 'field text-input'); inp.type = 'text'; inp.maxLength = 24; inp.placeholder = '예: 민트'; inp.value = myNickSafe(); inp.autocomplete = 'off'; inp.dataset.testid = 'invite-nick-input';
      const btn = h('button', 'btn key sm', '전용 초대 링크 복사'); btn.type = 'button'; btn.dataset.testid = 'invite-copy-btn';
      row.appendChild(inp); row.appendChild(btn); sec1.appendChild(row);
      const chips = h('div', 'chips wrap');
      PRESETS.forEach((p) => {
        const c = h('button', 'chip pal-' + p.color); c.type = 'button';
        c.appendChild(h('span', 'avatar xs', avText(p.name)));
        c.appendChild(document.createTextNode(p.name));
        c.onclick = () => { inp.value = p.name; updatePrev(); };
        chips.appendChild(c);
      });
      sec1.appendChild(chips);
      const prev = h('div', 'invite-preview'); prev.dataset.testid = 'invite-preview'; sec1.appendChild(prev);
      function updatePrev() { prev.textContent = inviteUrlFor(inp.value.trim()); }
      inp.addEventListener('input', updatePrev); updatePrev();
      btn.onclick = () => { const n = inp.value.trim(); if (!n) { toast('초대할 닉네임을 입력해 주세요.', 'bad'); inp.focus(); return; } copyInviteFor(n); };
      body.appendChild(sec1);

      // 방 공유 링크
      const sec2 = h('div', 'share-section');
      sec2.appendChild(h('h3', '', '방 공유 링크'));
      const chkLabel = h('label', 'share-check');
      const chk = document.createElement('input'); chk.type = 'checkbox'; chk.checked = true;
      chkLabel.appendChild(chk); chkLabel.appendChild(document.createTextNode('비밀번호 코드 포함 (#code=…)')); sec2.appendChild(chkLabel);
      const warn = h('p', 'share-warning', '⚠ 코드가 포함된 링크를 받은 사람은 비밀번호 입력 없이 바로 입장할 수 있습니다.'); sec2.appendChild(warn);
      const urlIn = h('input', 'field text-input'); urlIn.type = 'text'; urlIn.readOnly = true; urlIn.value = shareUrl(true);
      urlIn.style.fontFamily = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'; urlIn.style.fontSize = '12.5px';
      sec2.appendChild(urlIn);
      const copyRow = h('div', 'invite-row');
      const copyBtn = h('button', 'btn key sm', '방 공유 링크 복사'); copyBtn.type = 'button';
      copyRow.appendChild(copyBtn); sec2.appendChild(copyRow);
      chk.onchange = () => { urlIn.value = shareUrl(chk.checked); warn.hidden = !chk.checked; };
      copyBtn.onclick = () => copyOrShow(urlIn.value, '방 공유 링크를 복사했어요', '방 공유 링크', '아래 링크를 길게 눌러 전체 선택한 뒤 복사해 주세요.');
      body.appendChild(sec2);

      // 내 설정
      const sec3 = h('div', 'share-section');
      sec3.appendChild(h('h3', '', '내 설정'));
      const b1 = h('button', 'btn sm block', '내 닉네임 바꾸기'); b1.type = 'button'; b1.onclick = () => { closeSheet(); openNickSheet(false); }; sec3.appendChild(b1);
      const b2 = h('button', 'btn sm block', '비밀번호 변경'); b2.type = 'button'; b2.onclick = () => { closeSheet(); openPasscodeSheet(); }; sec3.appendChild(b2);
      body.appendChild(sec3);
      body.appendChild(h('p', 'sheet-hint', '전용 초대 링크에는 현재 방 코드(' + (state.code || '') + ')가 포함돼요. 코드가 바뀌면 이전 링크는 쓸 수 없어요.'));
    });
  }
  function openPasscodeSheet() {
    openSheet('비밀번호 변경', (body) => {
      body.appendChild(h('p', 'sheet-desc', '변경하면 기존 비밀번호로는 입장할 수 없어요. 공유 링크도 새 코드로 다시 보내야 해요.'));
      const mk = (id, label, ph) => {
        const w = h('div', 'pw-field'); const l = h('label', '', label); l.htmlFor = id; w.appendChild(l);
        const i = h('input', 'field text-input'); i.id = id; i.type = 'password'; i.autocomplete = 'off'; i.placeholder = ph || ''; i.style.background = 'var(--fill)'; i.style.border = 'none'; i.style.minHeight = '46px'; i.style.padding = '10px 14px'; i.style.fontSize = '16px';
        w.appendChild(i); body.appendChild(w); return i;
      };
      const cur = mk('current-passcode', '현재 비밀번호');
      const nw = mk('new-passcode', '새 비밀번호 (4자 이상)');
      const cf = mk('confirm-passcode', '새 비밀번호 확인');
      const err = h('p', 'field-error'); err.hidden = true; body.appendChild(err);
      const btn = h('button', 'btn key block', '변경하기'); btn.type = 'button'; btn.style.marginTop = '6px'; body.appendChild(btn);
      btn.onclick = async () => {
        const fail = (m) => { err.textContent = m; err.hidden = false; };
        err.hidden = true;
        const c = cur.value, n = nw.value.trim(), f = cf.value.trim();
        if (!c) return fail('현재 비밀번호를 입력하세요.');
        if (n.length < 4) return fail('새 비밀번호는 4자 이상이어야 합니다.');
        if (n !== f) return fail('새 비밀번호 확인이 일치하지 않습니다.');
        if (n === c) return fail('현재와 다른 비밀번호를 입력하세요.');
        btn.disabled = true; btn.textContent = '변경 중…';
        try {
          const ok = await rpc('rt_change_code', { p_code: c, p_new_code: n });
          if (ok !== true) { fail('현재 비밀번호가 올바르지 않습니다.'); return; }
          state.code = n;
          try { sessionStorage.setItem('rt_code', n); } catch (e) {}
          updateUrl(); closeSheet(); toast('비밀번호가 변경되었어요');
        } catch (e) {
          const m = String(e && e.message ? e.message : '');
          if (/invalid passcode/i.test(m)) fail('현재 비밀번호가 올바르지 않습니다.'); else fail('변경 실패: ' + (m || '오류'));
        } finally { btn.disabled = false; btn.textContent = '변경하기'; }
      };
      setTimeout(() => { try { cur.focus(); } catch (e) {} }, 30);
    });
  }

  /* ============================== 참여자 시트 ============================== */
  function openPeopleSheet() {
    const ag = currentAgenda(); if (!ag) { toast('먼저 안건을 선택해 주세요.', 'bad'); return; }
    const meta = getMeta(ag);
    const cmap = buildColorMap(ag, state.messages, [myNickSafe()]);
    const draft = [];
    PRESETS.forEach((p) => {
      const ov = meta.presets[p.name] || {};
      draft.push({ kind: 'preset', name: p.name, role: (typeof ov.role === 'string' && ov.role.trim()) ? ov.role : p.role, color: Number.isInteger(ov.color) ? ov.color : p.color });
    });
    meta.participants_custom.forEach((p) => {
      if (!p || !p.name) return;
      if (draft.some((d) => d.name === p.name)) return;
      const col = cmap.has(p.name) ? cmap.get(p.name) : (Number.isInteger(p.color) ? p.color : 6);
      draft.push({ kind: 'custom', name: p.name, role: p.role || '', color: col });
    });
    // 메시지에만 남아 있는 일반 이름(레거시 제외)도 편집 가능하게 포함
    state.messages.forEach((m) => {
      const n = m.author;
      if (!n || Object.prototype.hasOwnProperty.call(LEGACY_COLOR, n)) return;
      if (draft.some((d) => d.name === n)) return;
      draft.push({ kind: 'custom', name: n, role: m.author_role || '', color: cmap.has(n) ? cmap.get(n) : 6 });
    });
    const legacyNames = [];
    state.messages.forEach((m) => { if (Object.prototype.hasOwnProperty.call(LEGACY_COLOR, m.author) && !legacyNames.includes(m.author)) legacyNames.push(m.author); });

    openSheet('참여자 관리', (body) => {
      body.appendChild(h('p', 'sheet-desc', '역할·색상을 바꾸면 기존 발언과 참여자 필터에 바로 반영돼요. 참여자 이름을 바꾸면 앞으로의 발언부터 새 이름으로 기록돼요. 색상은 참여자마다 겹치지 않게 배정되며, 다른 색을 고르면 기존 참여자와 서로 바뀌어요.'));
      const inv = h('div', 'share-section');
      inv.appendChild(h('h3', '', '전용 초대 링크 만들기'));
      const irow = h('div', 'invite-row');
      const iinp = h('input', 'field text-input'); iinp.type = 'text'; iinp.maxLength = 24; iinp.placeholder = '초대할 닉네임 (예: 민트)'; iinp.autocomplete = 'off';
      const ibtn = h('button', 'btn key sm', '복사'); ibtn.type = 'button';
      irow.appendChild(iinp); irow.appendChild(ibtn); inv.appendChild(irow);
      ibtn.onclick = () => copyInviteFor(iinp.value);
      iinp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); copyInviteFor(iinp.value); } });
      body.appendChild(inv);

      const listBox = h('div'); body.appendChild(listBox);

      function nextFreeColor() {
        const used = new Set(draft.map((d) => d.color));
        let c = 0; while (used.has(c)) c++; ensurePalette(c); return c;
      }
      function renderRows() {
        listBox.innerHTML = '';
        draft.forEach((p) => {
          const row = h('div', 'people-row');
          const top = h('div', 'pr-top');
          const av = h('span', 'avatar pal-' + p.color, avText(p.name || '?')); top.appendChild(av);
          const nm = h('input', 'field grow'); nm.type = 'text'; nm.maxLength = 24; nm.value = p.name; nm.placeholder = '이름'; nm.setAttribute('aria-label', '참여자 이름');
          if (p.kind === 'preset') { nm.readOnly = true; nm.style.opacity = '0.75'; }
          nm.oninput = () => { p.name = nm.value; av.textContent = avText(nm.value || '?'); };
          top.appendChild(nm);
          top.appendChild(h('span', 'tag', p.kind === 'preset' ? '기본' : '참여자'));
          row.appendChild(top);
          const rl = h('input', 'field'); rl.type = 'text'; rl.maxLength = 60; rl.value = p.role; rl.placeholder = '역할 (예: 전략·구조화)'; rl.setAttribute('aria-label', '참여자 역할');
          rl.oninput = () => { p.role = rl.value; };
          row.appendChild(rl);
          const sw = h('div', 'swatches');
          const shown = Math.max(PALETTE_BASE, p.color + 1);
          for (let ci = 0; ci < Math.min(shown, 18); ci++) {
            ensurePalette(ci);
            (function (c) {
              const b = h('button', 'sw pal-' + c + (p.color === c ? ' on' : '')); b.type = 'button';
              b.setAttribute('aria-label', '색상 ' + (c + 1));
              b.appendChild(h('i'));
              b.onclick = () => {
                if (p.color === c) return;
                const other = draft.find((d) => d !== p && d.color === c);
                const old = p.color;
                p.color = c;
                if (other) other.color = old;
                renderRows();
              };
              sw.appendChild(b);
            })(ci);
          }
          row.appendChild(sw);
          if (p.kind === 'custom') {
            const acts = h('div', 'pr-actions');
            const ib = h('button', 'btn sm', '전용 초대 링크 복사'); ib.type = 'button';
            ib.onclick = () => copyInviteFor(nm.value);
            acts.appendChild(ib);
            const del = h('button', 'btn sm danger', '목록에서 빼기'); del.type = 'button';
            del.onclick = () => { const i = draft.indexOf(p); if (i >= 0) draft.splice(i, 1); renderRows(); };
            acts.appendChild(del);
            row.appendChild(acts);
          }
          listBox.appendChild(row);
        });
        if (legacyNames.length) {
          listBox.appendChild(h('p', 'legacy-note', '이전 기록에 남아 있는 발언자 이름: ' + legacyNames.join(' · ') + ' — 기존 기록은 그대로 표시되며, 이전 기록 전용 색상으로 안전하게 보여요.'));
        }
      }
      renderRows();

      const addRow = h('button', 'btn block', '+ 참여자 추가'); addRow.type = 'button';
      addRow.onclick = () => { if (draft.length >= 60) { toast('참여자는 60명까지 둘 수 있어요.', 'bad'); return; } draft.push({ kind: 'custom', name: '', role: '', color: nextFreeColor() }); renderRows(); };
      body.appendChild(addRow);

      const save = h('button', 'btn key block', '참여자 설정 저장'); save.type = 'button'; save.style.marginTop = '14px';
      save.onclick = async () => {
        const customs = draft.filter((d) => d.kind === 'custom');
        for (const d of draft) { d.name = sanitizeNick(d.name); if (!d.name) { toast('이름이 비어 있는 참여자가 있어요.', 'bad'); return; } }
        const names = draft.map((d) => d.name);
        if (new Set(names).size !== names.length) { toast('같은 이름이 두 번 들어 있어요. 이름을 다르게 해 주세요.', 'bad'); return; }
        save.disabled = true; save.textContent = '저장 중…';
        try {
          const presets = {};
          draft.filter((d) => d.kind === 'preset').forEach((d) => { presets[d.name] = { role: String(d.role || '').trim(), color: d.color }; });
          const pc = customs.map((d) => ({ name: d.name, role: String(d.role || '').trim(), color: d.color }));
          const res = await mutateAgendaMeta(ag.id, (meta2) => { meta2.presets = presets; meta2.participants_custom = pc; return true; });
          closeSheet();
          afterAgendaMutated(res);
          toast('참여자 설정을 저장했어요');
        } catch (e) { save.disabled = false; save.textContent = '참여자 설정 저장'; toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };
      body.appendChild(save);
    });
  }

  /* ============================== 새 안건 / 안건 설정 ============================== */
  function openNewAgendaSheet() {
    openSheet('새 안건 만들기', (body) => {
      const l1 = h('label', 'f-label', '안건 제목 (필수)'); l1.htmlFor = 'na-title'; body.appendChild(l1);
      const t = h('input', 'field text-input'); t.id = 'na-title'; t.type = 'text'; t.maxLength = 120; t.placeholder = '예: 도어릿 랜딩 페이지 첫 문의 늘리기'; t.autocomplete = 'off'; body.appendChild(t);
      const l2 = h('label', 'f-label', '분류'); l2.htmlFor = 'na-cat'; body.appendChild(l2);
      const c = document.createElement('select'); c.id = 'na-cat'; c.className = 'field text-input';
      CATEGORIES.forEach((x) => { const o = document.createElement('option'); o.value = x; o.textContent = x; if (x === '일반') o.selected = true; c.appendChild(o); });
      body.appendChild(c);
      const l3 = h('label', 'f-label', '업무 목적 · 요구사항 (선택)'); l3.htmlFor = 'na-purpose'; body.appendChild(l3);
      const pa = document.createElement('textarea'); pa.id = 'na-purpose'; pa.className = 'field'; pa.placeholder = '이 안건에서 정할 것, 궁금한 점, 참고할 맥락을 적어 주세요'; pa.maxLength = 4000; body.appendChild(pa);
      const l4 = h('label', 'f-label', '상태'); body.appendChild(l4);
      let st = '진행 중';
      const chips = h('div', 'chips wrap');
      STATUSES.forEach((s) => {
        const b = h('button', 'chip' + (s === st ? ' active' : ''), s); b.type = 'button';
        b.onclick = () => { st = s; $$('.chip', chips).forEach((x) => x.classList.toggle('active', x.textContent === s)); };
        chips.appendChild(b);
      });
      body.appendChild(chips);
      const btn = h('button', 'btn key block', '안건 만들기'); btn.type = 'button'; btn.style.marginTop = '16px'; body.appendChild(btn);
      btn.onclick = async () => {
        const title = t.value.trim();
        if (!title) { toast('안건 제목을 입력해 주세요.', 'bad'); t.focus(); return; }
        btn.disabled = true; btn.textContent = '만드는 중…';
        try {
          let row = await rpc('rt_create_agenda', {
            p_code: state.code, p_title: title, p_purpose: pa.value.trim(), p_category: c.value || '일반',
            p_refs: [], p_ai_roles: { _meta: { todos: [], polls: [], summaries: [], participants_custom: [], msg_overrides: {} } }
          });
          if (st !== (row.status || '진행 중')) {
            const upd = await rpc('rt_update_agenda', {
              p_code: state.code, p_id: row.id, p_status: st, p_round_num: row.round_num || 1,
              p_final_consensus: row.final_consensus || '', p_open_issues: row.open_issues || '',
              p_ai_roles: row.ai_roles || {}, p_refs: row.references_json || [],
              p_purpose: row.purpose || '', p_title: row.title || title, p_category: row.category || c.value || '일반'
            });
            if (upd && upd.id) row = upd;
          }
          closeSheet();
          state.agendaId = row.id;
          try { sessionStorage.setItem('rt_room', row.id); } catch (e) {}
          ui.filterAuthor = null; ui.filterStar = false; ui.chatQuery = '';
          ui.replyTo = null; ui.editingConclusion = false; ui.editingSummaryId = null; ui.issuesDirty = false;
          ui.statusFilter = '전체'; ui.agendaQuery = ''; const as = $('#agenda-search'); if (as) as.value = '';
          resetViewSigs();
          updateUrl(); saveView();
          await refreshAll(false);
          renderAll();
          setTab('chat');
          scrollToBottom();
          toast('안건을 만들었어요. 첫 발언을 남겨 보세요');
        } catch (e) { toast('안건 생성 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
        finally { btn.disabled = false; btn.textContent = '안건 만들기'; }
      };
      setTimeout(() => { try { t.focus(); } catch (e) {} }, 30);
    });
  }

  function openAgendaEditSheet() {
    const ag = currentAgenda(); if (!ag) return;
    let status = STATUSES.includes(ag.status) ? ag.status : '진행 중';
    let refs = Array.isArray(ag.references_json) ? JSON.parse(JSON.stringify(ag.references_json)) : [];
    let delArmed = false;
    openSheet('안건 설정', (body) => {
      const l1 = h('label', 'f-label', '안건 제목'); l1.htmlFor = 'ae-title'; body.appendChild(l1);
      const t = h('input', 'field text-input'); t.id = 'ae-title'; t.type = 'text'; t.maxLength = 120; t.value = ag.title || ''; body.appendChild(t);
      const l2 = h('label', 'f-label', '분류'); l2.htmlFor = 'ae-cat'; body.appendChild(l2);
      const c = document.createElement('select'); c.id = 'ae-cat'; c.className = 'field text-input';
      CATEGORIES.forEach((x) => { const o = document.createElement('option'); o.value = x; o.textContent = x; if (x === (ag.category || '일반')) o.selected = true; c.appendChild(o); });
      if (!CATEGORIES.includes(ag.category || '일반')) { const o = document.createElement('option'); o.value = ag.category; o.textContent = ag.category; c.appendChild(o); c.value = ag.category; }
      body.appendChild(c);
      const l3 = h('label', 'f-label', '업무 목적 · 요구사항'); l3.htmlFor = 'ae-purpose'; body.appendChild(l3);
      const pa = document.createElement('textarea'); pa.id = 'ae-purpose'; pa.className = 'field'; pa.value = ag.purpose || ''; pa.maxLength = 4000; body.appendChild(pa);
      const l4 = h('label', 'f-label', '상태'); body.appendChild(l4);
      const chips = h('div', 'chips wrap');
      STATUSES.forEach((s) => {
        const b = h('button', 'chip' + (s === status ? ' active' : ''), s); b.type = 'button';
        b.onclick = () => { status = s; $$('.chip', chips).forEach((x) => x.classList.toggle('active', x.textContent === s)); };
        chips.appendChild(b);
      });
      body.appendChild(chips);
      const l5 = h('label', 'f-label', '토론 차수'); l5.htmlFor = 'ae-round'; body.appendChild(l5);
      const rn = h('input', 'field text-input'); rn.id = 'ae-round'; rn.type = 'number'; rn.min = '1'; rn.max = '99'; rn.value = String(Number(ag.round_num) || 1); rn.style.maxWidth = '140px'; body.appendChild(rn);

      // 참고 자료
      const l6 = h('label', 'f-label', '참고 자료 (URL · 메모)'); body.appendChild(l6);
      const refList = h('div', 'agenda-refs'); body.appendChild(refList);
      function renderRefs() {
        refList.innerHTML = '';
        if (!refs.length) { refList.appendChild(h('p', 'legacy-note', '등록된 참고 자료가 없어요.')); return; }
        refs.forEach((r, i) => {
          const item = h('div', 'agenda-ref-item');
          const label = h('span', 'grow');
          if (r && r.type === 'url') { const a = document.createElement('a'); a.href = r.value; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = (r.label || 'URL') + ' — ' + r.value; label.appendChild(a); }
          else label.textContent = (r && (r.type === 'note' ? '[메모] ' : (r.type === 'file' ? '[파일] ' : ''))) + ((r && (r.label || r.filename)) || '') + ' — ' + clip((r && r.value) || '', 120);
          item.appendChild(label);
          const rm = h('button', 'btn-x', '✕'); rm.type = 'button'; rm.setAttribute('aria-label', '참고 자료 삭제');
          rm.onclick = () => { refs.splice(i, 1); renderRefs(); };
          item.appendChild(rm); refList.appendChild(item);
        });
      }
      renderRefs();
      const rr = h('div', 'invite-row'); rr.style.marginTop = '8px';
      const rsel = document.createElement('select'); rsel.className = 'type-select'; rsel.style.maxWidth = '82px';
      [['url', 'URL'], ['note', '메모']].forEach(([v, tx]) => { const o = document.createElement('option'); o.value = v; o.textContent = tx; rsel.appendChild(o); });
      const rin = h('input', 'field text-input'); rin.type = 'text'; rin.placeholder = 'https://… 또는 메모 내용'; rin.autocomplete = 'off';
      const radd = h('button', 'btn sm', '추가'); radd.type = 'button';
      radd.onclick = () => {
        const v = rin.value.trim(); if (!v) { rin.focus(); return; }
        if (rsel.value === 'url') { if (!/^https?:\/\//i.test(v)) { toast('http:// 또는 https:// 주소를 입력해 주세요.', 'bad'); return; } refs.push({ type: 'url', label: '', value: v }); }
        else refs.push({ type: 'note', label: '참고 메모', value: v.slice(0, MAX_TEXT_CHARS) });
        rin.value = ''; renderRefs();
      };
      rr.appendChild(rsel); rr.appendChild(rin); rr.appendChild(radd); body.appendChild(rr);

      const save = h('button', 'btn key block', '안건 설정 저장'); save.type = 'button'; save.style.marginTop = '18px'; body.appendChild(save);
      save.onclick = async () => {
        const title = t.value.trim(); if (!title) { toast('안건 제목을 입력해 주세요.', 'bad'); t.focus(); return; }
        const round = Math.min(99, Math.max(1, parseInt(rn.value, 10) || 1));
        save.disabled = true; save.textContent = '저장 중…';
        try {
          const row = await rpc('rt_update_agenda', {
            p_code: state.code, p_id: ag.id, p_status: status, p_round_num: round,
            p_final_consensus: ag.final_consensus || '', p_open_issues: ag.open_issues || '',
            p_ai_roles: (ag.ai_roles && typeof ag.ai_roles === 'object') ? ag.ai_roles : {},
            p_refs: refs, p_purpose: pa.value.trim(), p_title: title, p_category: c.value || '일반'
          });
          closeSheet();
          if (row && row.id) replaceAgendaRow(row);
          resetViewSigs();
          await refreshAll(false);
          renderAll();
          toast('안건 설정을 저장했어요');
        } catch (e) { save.disabled = false; save.textContent = '안건 설정 저장'; toast('저장 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };

      const del = h('button', 'btn danger block', '안건 삭제'); del.type = 'button'; del.style.marginTop = '10px'; body.appendChild(del);
      del.onclick = async () => {
        if (!delArmed) { delArmed = true; del.textContent = '정말 삭제할까요? (한 번 더 누르면 삭제)'; return; }
        del.disabled = true;
        try {
          await rpc('rt_delete_agenda', { p_code: state.code, p_id: ag.id });
          closeSheet();
          if (state.agendaId === ag.id) { state.agendaId = null; state.messages = []; try { sessionStorage.removeItem('rt_room'); } catch (e) {} }
          resetViewSigs();
          updateUrl();
          await refreshAll(false);
          renderAll();
          toast('안건이 삭제되었어요');
        } catch (e) { del.disabled = false; toast('삭제 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };
    });
  }

  /* ============================== 투표 만들기 ============================== */
  function openPollSheet() {
    const ag = currentAgenda(); if (!ag) { toast('먼저 안건을 선택해 주세요.', 'bad'); return; }
    openSheet('안건에 투표 올리기', (body) => {
      body.appendChild(h('p', 'sheet-desc', '찬반 또는 선택지 2~4개를 올리면, 발언자(닉네임)별로 누가 어디에 투표했는지 집계돼요.'));
      const lq = h('label', 'f-label', '투표 질문'); lq.htmlFor = 'poll-q'; body.appendChild(lq);
      const q = h('input', 'field text-input'); q.id = 'poll-q'; q.type = 'text'; q.maxLength = 120; q.placeholder = '예: 첫 화면에 199,000원 패키지를 먼저 노출할까?'; q.autocomplete = 'off'; body.appendChild(q);
      const l2 = h('label', 'f-label', '선택지 (2~4개)'); body.appendChild(l2);
      const optsBox = h('div'); optsBox.style.display = 'flex'; optsBox.style.flexDirection = 'column'; optsBox.style.gap = '8px'; body.appendChild(optsBox);
      const opts = [];
      function addOptInput(ph) {
        const v = h('input', 'field text-input'); v.type = 'text'; v.maxLength = 60; v.placeholder = ph; optsBox.appendChild(v); opts.push(v);
      }
      addOptInput('예: 찬성 (가격을 올려 보인다)');
      addOptInput('예: 반대 (99,000원 유지)');
      const addOpt = h('button', 'btn block', '+ 선택지 추가 (최대 4개)'); addOpt.type = 'button'; addOpt.style.marginTop = '8px';
      addOpt.onclick = () => { if (opts.length >= 4) { toast('선택지는 4개까지 넣을 수 있어요.'); return; } addOptInput('선택지 ' + (opts.length + 1)); if (opts.length >= 4) addOpt.disabled = true; };
      body.appendChild(addOpt);
      const btn = h('button', 'btn key block', '투표 올리기'); btn.type = 'button'; btn.style.marginTop = '16px'; body.appendChild(btn);
      btn.onclick = async () => {
        const question = q.value.trim();
        const list = opts.map((o) => o.value.trim()).filter(Boolean);
        if (!question) { toast('투표 질문을 입력해 주세요.', 'bad'); q.focus(); return; }
        if (list.length < 2) { toast('선택지를 2개 이상 입력해 주세요.', 'bad'); return; }
        btn.disabled = true; btn.textContent = '올리는 중…';
        try {
          const poll = { id: uid('p'), question, options: list, votes: {}, created_at: new Date().toISOString() };
          const res = await mutateAgendaMeta(ag.id, (meta2) => { const arr = Array.isArray(meta2.polls) ? meta2.polls : []; arr.push(poll); meta2.polls = arr; return true; });
          closeSheet();
          preserveScroll(() => afterAgendaMutated(res));
          toast('투표를 올렸어요. 선택지를 누르면 투표돼요');
        } catch (e) { btn.disabled = false; btn.textContent = '투표 올리기'; toast('투표 등록 실패: ' + (e && e.message ? e.message : '오류'), 'bad'); }
      };
      setTimeout(() => { try { q.focus(); } catch (e) {} }, 30);
    });
  }

  /* ============================== AI 전달용 브리프 ============================== */
  function buildBrief(agenda, messages, targetName) {
    const meta = getMeta(agenda);
    const role = roleForName(targetName, agenda);
    const others = PRESET_NAMES.filter((n) => n !== targetName);
    const L = [];
    L.push('[도어릿 AI 토론방 · 안건 브리프]');
    L.push('');
    L.push('너는 이 토론의 "' + targetName + '" 역할을 맡아 줘. (배정 역할: ' + (role || '참여자') + ')');
    L.push((others.join(' · ') || '참여자들') + '와 함께 검토·토론 중인 안건이야. 아래 맥락을 읽고, 앞선 발언을 반복하지 말고 새 논점으로 이어서 발언해 줘.');
    L.push('');
    L.push('■ 안건');
    L.push('- 제목: ' + (agenda.title || ''));
    L.push('- 상태: ' + (agenda.status || '진행 중'));
    if (agenda.category) L.push('- 분류: ' + agenda.category);
    L.push('- 업무 목적 및 요구사항:');
    L.push(agenda.purpose || '(입력 없음)');
    L.push('');
    L.push('■ 참여자 역할');
    PRESET_NAMES.forEach((n) => { L.push('- ' + n + ': ' + (roleForName(n, agenda) || '참여자')); });
    meta.participants_custom.forEach((p) => { if (p.name && !PRESET_NAMES.includes(p.name)) L.push('- ' + p.name + ': ' + (p.role || '참여자')); });
    L.push('');
    const latest = meta.summaries[0];
    if (latest && latest.payload && latest.payload.headline) {
      L.push('■ 최근 통합 요약 한 줄 핵심');
      L.push(latest.payload.headline);
      L.push('');
    }
    const recent = messages.slice(-14);
    L.push('■ 지금까지의 토론 (총 ' + messages.length + '건' + (messages.length > 14 ? ', 최근 14건 발췌' : '') + ')');
    if (!messages.length) L.push('(아직 발언 없음 — 네가 첫 발언자야)');
    recent.forEach((m) => {
      const a = authorOf(m);
      const body = m.content.length > 700 ? m.content.slice(0, 700) + '… (이하 생략)' : m.content;
      L.push('[' + fmtTime(m.created_at) + '] ' + a.name + (a.role ? ' (' + a.role + ')' : '') + (m.msg_type && m.msg_type !== '의견' ? ' [' + m.msg_type + ']' : '') + ': ' + body.replace(/\n/g, '\n  '));
      if (m.summary) L.push('  · 핵심 요약: ' + m.summary);
    });
    L.push('');
    L.push('■ 요청 사항');
    L.push('1. 위 토론을 읽고 "' + targetName + '"의 역할(' + (role || '참여자') + ')에 맞게 의견·반론·대안을 이어서 써 줘.');
    L.push('2. 동의하는 부분과 반대·우려 부분을 구분하고, 앞선 발언을 반복하지 말고 새 논점으로.');
    L.push('3. 답변 맨 끝에 "한 줄 요약: ..." 형식으로 핵심 1줄을 함께 적어 줘.');
    L.push('');
    L.push('■ 회의실 링크 (브라우저 조작이 가능한 AI 에이전트는 이 주소를 직접 열어 발언을 등록할 수 있음)');
    L.push(shareUrl(true));
    return L.join('\n');
  }
  function openBriefSheet() {
    const ag = currentAgenda();
    if (!ag) { toast('먼저 안건을 선택해 주세요.', 'bad'); return; }
    let saved = null; try { saved = sessionStorage.getItem('rt_brieftarget'); } catch (e) {}
    let target = PRESETS.find((p) => p.name === saved) || PRESETS.find((p) => p.name === '지피티') || PRESETS[0];
    openSheet('AI 전달용 브리프 복사', (body) => {
      body.appendChild(h('p', 'sheet-desc', '안건과 최근 발언을 한 번에 복사해 피클 1~3 · 뮤즈 · 지피티 같은 AI 대화에 붙여넣으세요. 답변을 받으면 발언자에서 해당 이름을 고르고 붙여넣어 등록하면 돼요.'));
      const lab = h('label', 'f-label', '전달 대상'); lab.htmlFor = 'brief-target'; body.appendChild(lab);
      const sel = document.createElement('select'); sel.id = 'brief-target'; sel.className = 'field text-input';
      PRESETS.forEach((p) => {
        const o = document.createElement('option'); o.value = p.name; o.textContent = p.name + (roleForName(p.name, ag) ? ' · ' + roleForName(p.name, ag) : '');
        if (p.name === target.name) o.selected = true;
        sel.appendChild(o);
      });
      body.appendChild(sel);
      const ta = document.createElement('textarea'); ta.className = 'field brief-text'; ta.id = 'brief-text'; ta.spellcheck = false; ta.style.marginTop = '10px';
      ta.value = buildBrief(ag, state.messages, target.name);
      body.appendChild(ta);
      sel.onchange = () => {
        target = PRESETS.find((p) => p.name === sel.value) || PRESETS[0];
        try { sessionStorage.setItem('rt_brieftarget', target.name); } catch (e) {}
        ta.value = buildBrief(ag, state.messages, target.name);
      };
      const row = h('div', 'sheet-actions');
      const cp = h('button', 'btn key', '브리프 복사'); cp.type = 'button';
      cp.onclick = () => copyOrShow(ta.value, target.name + '에게 전달할 브리프를 복사했어요', 'AI 전달용 브리프', '아래 브리프를 길게 눌러 전체 선택한 뒤 복사해 주세요.');
      row.appendChild(cp); body.appendChild(row);
    });
  }

  /* ============================== 메시지 더보기 / 라이트박스 / 비교 ============================== */
  function openMessageMenu(m) {
    const a = authorOf(m);
    openSheet(a.name + '의 발언', (body) => {
      body.appendChild(h('p', 'sheet-desc', fmtDateTime(m.created_at) + ' · ' + (m.summary_auto ? '핵심 요약 자동 추출' : '핵심 요약 직접 입력')));
      const b1 = h('button', 'btn block', '본문 복사'); b1.type = 'button';
      b1.onclick = () => copyOrShow(m.content, '본문을 복사했어요', '본문 복사', '아래 발언 본문을 길게 눌러 전체 선택한 뒤 복사해 주세요.');
      body.appendChild(b1);
      const b2 = h('button', 'btn block', '핵심 요약 수정'); b2.type = 'button'; b2.style.marginTop = '8px';
      b2.onclick = () => { closeSheet(); ui.editingSummaryId = m.id; renderMessages({ force: true }); };
      body.appendChild(b2);
      const b3 = h('button', 'btn block', '↩ 답글 달기'); b3.type = 'button'; b3.style.marginTop = '8px';
      b3.onclick = () => { closeSheet(); startReply(m.id); };
      body.appendChild(b3);
    });
  }
  function openLightbox(images, idx) {
    ui.lightbox = { images: images || [], idx: idx || 0 };
    renderLightbox();
    $('#lightbox').hidden = false;
  }
  function renderLightbox() {
    const lb = ui.lightbox; if (!lb || !lb.images.length) return;
    const im = lb.images[lb.idx] || lb.images[0];
    $('#lb-img').src = im.src; $('#lb-img').alt = im.name || '첨부 이미지';
    setText('#lb-count', (lb.idx + 1) + ' / ' + lb.images.length);
    $('#lb-prev').hidden = lb.images.length < 2;
    $('#lb-next').hidden = lb.images.length < 2;
    let cap = im.name || '첨부 이미지';
    if (im.url) cap += ' · ' + im.url;
    setText('#lb-cap-text', cap);
    $('#lb-copy').hidden = !im.url;
    $('#lb-copy').onclick = () => copyOrShow(im.url || '', '이미지 주소를 복사했어요', '이미지 주소', '아래 주소를 길게 눌러 전체 선택한 뒤 복사해 주세요.');
  }
  function closeLightbox() { ui.lightbox = null; $('#lightbox').hidden = true; }
  function openCompare(images, a, b) {
    ui.compare = { images: images || [], a: a || 0, b: (b === undefined ? 1 : b) };
    renderCompare();
    $('#compare-root').hidden = false;
  }
  function renderCompare() {
    const cmp = ui.compare; if (!cmp || !cmp.images.length) return;
    const A = cmp.images[cmp.a] || cmp.images[0], B = cmp.images[cmp.b] || cmp.images[cmp.images.length > 1 ? 1 : 0];
    $('#cmp-a').src = A.src; $('#cmp-a').alt = A.name || '전 이미지';
    $('#cmp-b').src = B.src; $('#cmp-b').alt = B.name || '후 이미지';
    const multi = cmp.images.length > 2;
    const sa = $('#cmp-a-sel'), sb = $('#cmp-b-sel');
    sa.hidden = !multi; sb.hidden = !multi;
    if (multi) {
      [sa, sb].forEach((sel, which) => {
        sel.innerHTML = '';
        cmp.images.forEach((im, i) => {
          const o = document.createElement('option'); o.value = String(i); o.textContent = (i + 1) + '. ' + (im.name || ('이미지 ' + (i + 1)));
          if ((which === 0 ? cmp.a : cmp.b) === i) o.selected = true;
          sel.appendChild(o);
        });
      });
      sa.onchange = () => { ui.compare.a = Number(sa.value); renderCompare(); };
      sb.onchange = () => { ui.compare.b = Number(sb.value); renderCompare(); };
    }
  }
  function closeCompare() { ui.compare = null; $('#compare-root').hidden = true; }

  /* ============================== 메시지 작성 / 답글 / 이미지 ============================== */
  function autosize() {
    const t = $('#msg-body'); if (!t) return;
    t.style.height = 'auto';
    const h = Math.min(Math.max(t.scrollHeight, 44), 100);
    t.style.height = h + 'px';
    t.style.overflowY = t.scrollHeight > 100 ? 'auto' : 'hidden';
  }
  function composerOpen() { const ex = $('#composer-extra'); return !!ex && !ex.hidden; }
  function updateComposerState() {
    const btn = $('#composer-toggle'); if (!btn) return;
    const sp = speakerOf();
    const typeEl = $('#msg-type');
    const type = typeEl ? typeEl.value : '의견';
    const parts = [];
    if (sp.kind !== 'me') parts.push('발언자 ' + sp.name);
    if (type && type !== '의견') parts.push('유형 ' + type);
    if (ui.pendingImages.length) parts.push('이미지 ' + ui.pendingImages.length + '장');
    btn.classList.toggle('has-state', parts.length > 0);
    btn.setAttribute('aria-label', (composerOpen() ? '입력 옵션 접기' : '입력 옵션 펼치기') + (parts.length ? ' (' + parts.join(', ') + ')' : ''));
  }
  function setComposerOpen(open) {
    const extra = $('#composer-extra'); if (!extra) return;
    extra.hidden = !open;
    const btn = $('#composer-toggle');
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.classList.toggle('open', !!open);
    }
    updateComposerState();
  }
  function startReply(id) {
    ui.replyTo = id;
    renderReplyPreview();
    const t = $('#msg-body'); if (t) t.focus();
    const comp = $('#composer'); if (comp) comp.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
  function blobToDataURL(blob) {
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => resolve('');
      fr.readAsDataURL(blob);
    });
  }
  function compressToBlob(file, limit) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        let w = img.naturalWidth || 1200, hgt = img.naturalHeight || 900;
        const scale = Math.min(1, 1400 / Math.max(w, hgt));
        w = Math.max(1, Math.round(w * scale)); hgt = Math.max(1, Math.round(hgt * scale));
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        let quality = 0.82;
        function attempt() {
          canvas.width = w; canvas.height = hgt;
          ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, w, hgt);
          ctx.drawImage(img, 0, 0, w, hgt);
          canvas.toBlob((b) => {
            if (b && b.size <= limit) { URL.revokeObjectURL(url); resolve(b); return; }
            if (quality > 0.45) { quality -= 0.1; attempt(); }
            else if (Math.max(w, hgt) > 480) { w = Math.round(w * 0.78); hgt = Math.round(hgt * 0.78); quality = 0.72; attempt(); }
            else { URL.revokeObjectURL(url); resolve(b || file); }
          }, 'image/jpeg', quality);
        }
        attempt();
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }
  function pendingDataBudget() {
    return ui.pendingImages.reduce((s, im) => s + (im.src && im.src.indexOf('data:') === 0 ? im.src.length : 0), 0);
  }
  async function handleFiles(fileList) {
    const files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    if (ui.pendingImages.length >= MAX_IMAGES_PER_MSG) { toast('이미지는 한 발언에 ' + MAX_IMAGES_PER_MSG + '장까지 첨부할 수 있어요.', 'bad'); return; }
    toast('이미지를 압축해서 첨부하는 중…');
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (!f.type || f.type.indexOf('image/') !== 0) { toast('이미지 파일만 첨부할 수 있어요.', 'bad'); continue; }
      if (ui.pendingImages.length >= MAX_IMAGES_PER_MSG) { toast('이미지는 한 발언에 ' + MAX_IMAGES_PER_MSG + '장까지 첨부할 수 있어요.', 'bad'); break; }
      try {
        let blob = f;
        if (f.size > MAX_UPLOAD_BYTES || !/^image\/(jpeg|png|webp)$/.test(f.type)) blob = await compressToBlob(f, MAX_UPLOAD_BYTES);
        if (blob.size > MAX_UPLOAD_BYTES) { toast('“' + (f.name || '이미지') + '”은 80KB 이하로 압축하지 못했어요. 더 작은 이미지를 써 주세요.', 'bad'); continue; }
        const dataUrl = await blobToDataURL(blob);
        if (!dataUrl) { toast('이미지를 읽지 못했어요.', 'bad'); continue; }
        if (pendingDataBudget() + dataUrl.length > MAX_IMAGE_DATAURL_TOTAL) { toast('첨부 이미지 용량이 너무 커요. 장수를 줄여 주세요.', 'bad'); continue; }
        ui.pendingImages.push({ src: dataUrl, name: f.name || '이미지', external: false });
        renderPendingImages();
      } catch (e) { toast('이미지를 첨부하지 못했어요.', 'bad'); }
    }
    if (ui.pendingImages.length) toast('이미지를 압축해 첨부했어요. 발언을 적고 등록을 눌러 주세요.');
  }
  function addImageLink() {
    const inp = $('#link-input'); const url = inp.value.trim();
    if (!/^https?:\/\//i.test(url)) { toast('http:// 또는 https://로 시작하는 이미지 주소를 넣어 주세요.', 'bad'); inp.focus(); return; }
    if (ui.pendingImages.length >= MAX_IMAGES_PER_MSG) { toast('이미지는 한 발언에 ' + MAX_IMAGES_PER_MSG + '장까지 첨부할 수 있어요.', 'bad'); return; }
    ui.pendingImages.push({ src: url, url: url, name: '링크 이미지', external: true });
    inp.value = ''; $('#link-row').hidden = true;
    renderPendingImages();
    toast('이미지 링크를 첨부했어요. 발언을 적고 등록을 눌러 주세요.');
  }
  async function submitMessage() {
    if (ui.posting) return;
    const ag = currentAgenda();
    if (!ag) { toast('먼저 안건을 선택해 주세요.', 'bad'); return; }
    const bodyEl = $('#msg-body');
    const text = bodyEl.value.replace(/\s+$/, '');
    if (!text.trim()) { toast('발언 내용을 입력해 주세요.', 'bad'); bodyEl.focus(); return; }
    const sp = speakerOf();
    const msgType = $('#msg-type').value || '의견';
    const round = Number(ag.round_num) || 1;
    const sumVal = $('#msg-summary').value.trim().slice(0, 200);
    const summary = sumVal || autoLine(text);
    const summary_auto = !sumVal;
    const images = ui.pendingImages.map((im) => im.external
      ? { src: im.src, url: im.url, name: im.name || '', external: true }
      : { src: im.src, name: im.name || '', w: im.w || 0, h: im.h || 0 });
    const rc = { _meta: { summary, summary_auto, images, starred: false } };
    if (msgType === '상호검수') {
      document.querySelectorAll('input[name="review_check"]:checked').forEach((cb) => { rc[cb.value] = true; });
      const a = document.querySelector('input[name="agreement"]:checked'); if (a) rc[AGREEMENT_KEY] = a.value;
    }
    const parentId = ui.replyTo || null;
    ui.posting = true;
    const btn = $('#send-btn'); btn.disabled = true; btn.textContent = '등록 중…';
    try {
      await rpc('rt_post_message', {
        p_code: state.code, p_agenda_id: ag.id,
        p_author: sp.name, p_author_role: roleForName(sp.name, ag),
        p_msg_type: msgType, p_round_num: round, p_parent_id: parentId,
        p_review_checks: rc, p_content: text
      });
      bodyEl.value = ''; autosize(); $('#msg-summary').value = '';
      ui.pendingImages = []; ui.replyTo = null;
      document.querySelectorAll('input[name="review_check"]').forEach((cb) => { cb.checked = false; });
      document.querySelectorAll('input[name="agreement"]').forEach((r) => { r.checked = false; });
      const linkRow = $('#link-row'); if (linkRow) linkRow.hidden = true;
      const otherRow = $('#other-name-row'); if (otherRow) otherRow.hidden = true;
      renderPendingImages(); renderReplyPreview();
      setComposerOpen(false);

      // 처음 보는 이름이면 참여자 목록(participants_custom)에 색상/역할과 함께 등록
      const cur = currentAgenda();
      const isPreset = PRESET_NAMES.includes(sp.name);
      const cmeta = cur ? getMeta(cur) : null;
      const already = cmeta && cmeta.participants_custom.some((p) => p && p.name === sp.name);
      if (cur && !isPreset && !already && !Object.prototype.hasOwnProperty.call(LEGACY_COLOR, sp.name)) {
        try {
          const cmap = buildColorMap(cur, state.messages, [myNickSafe(), sp.name]);
          const col = cmap.has(sp.name) ? cmap.get(sp.name) : 6;
          await mutateAgendaMeta(cur.id, (meta2) => {
            const arr = Array.isArray(meta2.participants_custom) ? meta2.participants_custom : [];
            if (!arr.some((p) => p && p.name === sp.name)) arr.push({ name: sp.name, role: '', color: col });
            meta2.participants_custom = arr; return true;
          });
        } catch (e) { /* 참여자 자동 등록 실패는 발언 등록에 영향 주지 않음 */ }
      }
      resetViewSigs();
      await refreshAll(false);
      renderAll();
      scrollToBottom();
      toast(sp.name + ' 이름으로 발언을 등록했어요');
    } catch (e) {
      toast('등록 실패: ' + (e && e.message ? e.message : '오류'), 'bad');
    } finally {
      ui.posting = false; btn.disabled = false; btn.textContent = '등록';
      autosize();
    }
  }

  /* ============================== 시트 ============================== */
  let sheetOnClose = null;
  function openSheet(title, build, opts) {
    opts = opts || {};
    setText('#sheet-title', title);
    const body = $('#sheet-body'); body.innerHTML = '';
    build(body);
    $('#sheet-root').hidden = false;
    $('#sheet-close').hidden = !!opts.hideClose;
    sheetOnClose = opts.onClose || null;
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    $('#sheet-root').hidden = true;
    $('#sheet-body').innerHTML = '';
    document.body.style.overflow = '';
    const cb = sheetOnClose; sheetOnClose = null;
    if (cb) cb();
  }

  /* ============================== 로그인 게이트 / 초기화 ============================== */
  function showGateError(msg) { const el = $('#passcode-error'); el.textContent = msg; el.hidden = false; }
  function setGateLoading(loading) {
    const b = $('#passcode-submit'); b.disabled = loading; b.textContent = loading ? '확인 중…' : '입장하기';
  }
  async function handleLoginSubmit(e) {
    if (e) e.preventDefault();
    const input = $('#passcode-input'); const code = input.value.trim();
    $('#passcode-error').hidden = true;
    if (!code) { showGateError('비밀번호를 입력하세요.'); input.focus(); return; }
    setGateLoading(true);
    try {
      const ok = await rpc('rt_verify_code', { p_code: code });
      if (ok === true) { input.value = ''; await unlock(code, readUrlParams()); }
      else { showGateError('비밀번호가 올바르지 않습니다. 다시 확인해 주세요.'); input.select(); }
    } catch (err) {
      showGateError('서버 연결에 실패했습니다. 잠시 후 다시 시도해 주세요. (' + (err.message || '오류') + ')');
    } finally { setGateLoading(false); }
  }
  async function unlock(code, url) {
    state.code = code;
    try { sessionStorage.setItem('rt_code', code); } catch (e) { /* ignore */ }
    $('#login-gate').hidden = true;
    $('#app').hidden = false;
    document.body.classList.remove('locked');

    // 닉네임 우선순위: URL nick > sessionStorage > localStorage
    if (url && url.nick) {
      applyNick(url.nick, { silent: true, fromUrl: true });
    } else {
      let s = null, l = null;
      try { s = sessionStorage.getItem('rt_mynick'); l = localStorage.getItem('rt_mynick'); } catch (e) { /* ignore */ }
      if (s) ui.myNick = sanitizeNick(s);
      else if (l) { ui.myNick = sanitizeNick(l); try { sessionStorage.setItem('rt_mynick', ui.myNick); } catch (e) { /* ignore */ } }
      if (ui.myNick) applyNick(ui.myNick, { silent: true });
    }

    // 방(안건) 우선순위: URL room > 저장된 view > sessionStorage rt_room
    let room = (url && url.room) || ui.viewId || null;
    if (!room) { try { room = sessionStorage.getItem('rt_room'); } catch (e) { /* ignore */ } }
    if (room) state.agendaId = room;

    updateUrl();
    await refreshAll(false);
    startPolling();
    renderAll();
    setTab(ui.tab);
    if (!ui.myNick) openNickSheet(true);
    scrollToBottom();
    tick();
    setTimeout(prefetchAll, 600);
  }
  async function init() {
    if (window.innerWidth >= 1000) document.documentElement.setAttribute('data-wide', '');
    try {
      const t = sessionStorage.getItem('rt_tab'); if (t === 'agendas' || t === 'chat' || t === 'summary') ui.tab = t;
      const v = sessionStorage.getItem('rt_view'); if (v) ui.viewId = v;
      const f = sessionStorage.getItem('rt_filter'); if (f) ui.filterAuthor = f;
    } catch (e) { /* ignore */ }
    bindStatic();
    renderTabs();

    const url = readUrlParams();
    let storedCode = null;
    try { storedCode = sessionStorage.getItem('rt_code'); } catch (e) { /* ignore */ }

    if (url.code) {
      setGateLoading(true);
      try {
        const ok = await rpc('rt_verify_code', { p_code: url.code });
        if (ok === true) { await unlock(url.code, url); return; }
        showGateError('초대 링크의 접근 코드가 올바르지 않습니다.');
        clearUrlCode();
      } catch (e) {
        showGateError('서버 연결에 실패했습니다. 잠시 후 다시 시도해 주세요.');
      } finally { setGateLoading(false); }
      setTimeout(() => { try { $('#passcode-input').focus(); } catch (e) {} }, 50);
      return;
    }
    if (storedCode) {
      setGateLoading(true);
      try {
        const ok = await rpc('rt_verify_code', { p_code: storedCode });
        if (ok === true) { await unlock(storedCode, url); return; }
      } catch (e) { /* fall through to gate */ }
      finally { setGateLoading(false); }
      try { sessionStorage.removeItem('rt_code'); } catch (e) { /* ignore */ }
    }
    setTimeout(() => { try { $('#passcode-input').focus(); } catch (e) {} }, 50);
  }

  /* ============================== 이벤트 바인딩 ============================== */
  function bindStatic() {
    // 로그인
    $('#login-form').addEventListener('submit', handleLoginSubmit);
    $('#passcode-input').addEventListener('input', () => { $('#passcode-error').hidden = true; });

    // 탭 / 상단
    $$('.tab').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });
    $('#me-btn').onclick = () => openNickSheet(false);
    $('#people-btn').onclick = openPeopleSheet;
    $('#share-btn').onclick = openShareSheet;

    // 안건 목록
    $('#agenda-search').addEventListener('input', onAgendaSearchInput);
    $('#new-agenda-btn').onclick = openNewAgendaSheet;

    // 채팅
    $('#agenda-select').onchange = function () { selectAgenda(this.value); };
    $('#agenda-edit-btn').onclick = openAgendaEditSheet;
    $('#brief-btn').onclick = openBriefSheet;
    $('#brief-btn-2').onclick = openBriefSheet;
    $('#poll-add-btn').onclick = openPollSheet;
    $('#board-toggle').onclick = () => {
      ui.boardOpen = !ui.boardOpen;
      try { sessionStorage.setItem('rt_board_open', ui.boardOpen ? '1' : '0'); } catch (e) { /* ignore */ }
      renderBoard();
    };
    $('#make-summary-btn').onclick = () => makeSummary('manual');
    $('#chat-search').addEventListener('input', function () {
      ui.chatQuery = this.value;
      preserveScroll(() => renderMessages());
    });
    $('#msg-body').addEventListener('input', autosize);
    $('#msg-body').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); submitMessage(); }
    });
    $('#send-btn').onclick = submitMessage;
    $('#composer-toggle').onclick = () => setComposerOpen(!composerOpen());
    $('#file-input').addEventListener('change', function () {
      const files = this.files;
      handleFiles(files).then(() => { $('#file-input').value = ''; });
    });
    $('#link-btn').onclick = () => {
      const row = $('#link-row'); row.hidden = !row.hidden;
      if (!row.hidden) $('#link-input').focus();
    };
    $('#link-add').onclick = addImageLink;
    $('#link-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addImageLink(); } });
    $('#reply-cancel').onclick = () => { ui.replyTo = null; renderReplyPreview(); };
    $('#msg-type').addEventListener('change', () => { $('#review-panel').hidden = $('#msg-type').value !== '상호검수'; updateComposerState(); });
    $('#other-name-cancel').onclick = () => { $('#other-name-row').hidden = true; };
    $('#other-name-apply').onclick = () => {
      const v = sanitizeNick($('#other-name-input').value);
      if (!v) { toast('이름을 입력해 주세요.', 'bad'); $('#other-name-input').focus(); return; }
      ui.speaker = PRESET_NAMES.includes(v) ? { kind: 'name', name: v } : { kind: 'other', name: v };
      $('#other-name-row').hidden = true;
      renderSpeakerChips(); renderPolls(); renderReplyPreview();
      toast('발언자를 “' + v + '”(으)로 바꿨어요. 이 이름으로 기록됩니다');
    };
    $('#other-name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#other-name-apply').click(); } });

    // 미해결 쟁점
    $('#open-issues-input').addEventListener('input', () => { ui.issuesDirty = true; });
    $('#save-issues-btn').onclick = saveOpenIssues;

    // 시트
    $('#sheet-close').onclick = closeSheet;
    $('#sheet-root').addEventListener('click', (e) => { if (e.target && e.target.dataset && e.target.dataset.close && !$('#sheet-close').hidden) closeSheet(); });

    // 라이트박스 / 비교
    $('#lb-close').onclick = closeLightbox;
    $('#lightbox').addEventListener('click', (e) => { if (e.target && e.target.id === 'lightbox') closeLightbox(); });
    $('#lb-prev').onclick = () => { if (!ui.lightbox) return; ui.lightbox.idx = (ui.lightbox.idx - 1 + ui.lightbox.images.length) % ui.lightbox.images.length; renderLightbox(); };
    $('#lb-next').onclick = () => { if (!ui.lightbox) return; ui.lightbox.idx = (ui.lightbox.idx + 1) % ui.lightbox.images.length; renderLightbox(); };
    $('#compare-close').onclick = closeCompare;
    $('#cmp-swap').onclick = () => { if (!ui.compare) return; const t = ui.compare.a; ui.compare.a = ui.compare.b; ui.compare.b = t; renderCompare(); };

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!$('#compare-root').hidden) { closeCompare(); return; }
        if (!$('#lightbox').hidden) { closeLightbox(); return; }
        if (!$('#sheet-root').hidden && $('#sheet-close').hidden === false) { closeSheet(); return; }
        if (composerOpen()) { setComposerOpen(false); return; }
      }
      if (!$('#lightbox').hidden && ui.lightbox) {
        if (e.key === 'ArrowLeft') $('#lb-prev').click();
        if (e.key === 'ArrowRight') $('#lb-next').click();
      }
    });
    document.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('[data-action="new-agenda"]') : null;
      if (b) openNewAgendaSheet();
    });
    window.addEventListener('resize', () => {
      const wide = window.innerWidth >= 1000;
      if (wide !== isWide()) { if (wide) document.documentElement.setAttribute('data-wide', ''); else document.documentElement.removeAttribute('data-wide'); }
      $$('.msg').forEach(syncClamp);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.code) refreshAll(false); });
    setInterval(() => {
      if (document.hidden || !state.code) return;
      if (Date.now() - ui.lastRefreshAt > 20000) refreshAll(false);
    }, 8000);
    setInterval(tick, 1000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

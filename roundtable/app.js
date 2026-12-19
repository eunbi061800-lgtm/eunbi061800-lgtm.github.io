/* =========================================================
   AI ROUND TABLE — app.js
   전 데이터(Supabase RPC) 기반 · 폴링 동기화 · 3열/모바일 탭 UI
   ========================================================= */
(() => {
  'use strict';

  /* ============================== Config ============================== */
  const SUPABASE_URL = 'https://uctrnyphgfychzoopahn.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_iMVLuvA7ijyZMq14Lf-SqQ_bIO-SB_r';
  const RPC_URL = (fn) => `${SUPABASE_URL}/rest/v1/rpc/${fn}`;
  const POLL_MS = 8000;

  const PARTICIPANTS = ['ChatGPT', 'Claude', 'Gemini', 'User'];
  const REVIEW_ITEMS = ['사실관계 오류 확인', '논리적 문제점 지적', '누락 사항 확인', '실현 가능성 검토', '개선 방향 제안'];
  const AGREEMENT_KEY = '합의 여부';
  const AGREE_CLASS = { '합의': 'agree-합의', '조건부 합의': 'agree-조건부합의', '미합의': 'agree-미합의' };
  const DEFAULT_ROLES = { ChatGPT: '전략·구조화 및 종합', Claude: '비판적 검토·리스크 점검', Gemini: '대안 제시·실행 검증' };
  const AVATAR = { ChatGPT: 'CG', Claude: 'CL', Gemini: 'GM', User: 'US' };
  const PARTICIPANT_COLOR = { ChatGPT: '#10A37F', Claude: '#D97757', Gemini: '#2563EB', User: '#1E293B' };
  const MAX_TEXT_CHARS = 12000;
  const MAX_IMAGE_DATAURL = 160000; // dataURL 문자열 길이 기준(대략 120KB 원본)

  /* ============================== State ============================== */
  const state = {
    code: null,
    agendas: [],
    agendaId: null,
    messages: [],
    search: '',
    statusFilter: '전체',
    categoryFilter: '전체',
    roundFilter: 'all',
    authorFilter: 'all',
    replyTo: null,
    modalMode: 'create',
    editingId: null,
    refsDraft: [],
    draft: { consensus: false, issues: false },
    refreshing: false,
    refreshQueued: false,
    savingAgenda: false,
    pollTimer: null,
    scrollBottom: true,
    nearBottom: true,
    lastMsgCount: 0,
    seq: 0,
    detailsOpen: false,
    composerOpen: false,
    mobileTab: 'agendas',
    shareIncludeCode: true,
    roundSynced: { agendaId: null, round: null },
    lastKeys: { list: '', header: '', messages: '' },
  };

  const els = {};
  const $ = (id) => document.getElementById(id);

  /* ============================== Utils ============================== */
  function kstParts(date) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    const parts = {};
    fmt.formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
    return parts;
  }
  function fmtDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso); if (isNaN(d)) return '';
    const p = kstParts(d);
    return `${p.month}.${p.day} ${p.hour}:${p.minute}`;
  }
  function fmtFullDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso); if (isNaN(d)) return '';
    const p = kstParts(d);
    return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}`;
  }
  function fmtDateShort(iso) {
    if (!iso) return '';
    const d = new Date(iso); if (isNaN(d)) return '';
    const p = kstParts(d);
    return `${p.month}.${p.day}`;
  }
  function fmtTime(d) {
    const p = kstParts(d);
    return `${p.hour}:${p.minute}:${p.second}`;
  }
  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
    return `${(n / 1024 / 1024).toFixed(1)}MB`;
  }
  function statusClass(status) {
    if (status === '검토 중') return 'status-검토중';
    if (status === '완료') return 'status-완료';
    return 'status-진행중';
  }
  function refTypeLabel(r) {
    if (r.type === 'url') return 'URL';
    if (r.type === 'note') return '메모';
    if (r.type === 'file') return r.kind === 'image' ? 'IMG' : 'FILE';
    return String(r.type || '자료').toUpperCase();
  }
  function isMobile() { return window.matchMedia('(max-width: 1023px)').matches; }
  function normalizeChecks(rc) {
    if (!rc || typeof rc !== 'object') return {};
    const out = {};
    if (rc.checks && typeof rc.checks === 'object') Object.assign(out, rc.checks);
    if (rc.items && typeof rc.items === 'object') Object.assign(out, rc.items);
    for (const [k, v] of Object.entries(rc)) {
      if (k === 'checks' || k === 'items') continue;
      if (k === 'agreement' || k === 'agreement_status') out[AGREEMENT_KEY] = v;
      else out[k] = v;
    }
    return out;
  }

  function toast(msg, type = 'ok') {
    const c = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'error' ? 'error' : 'ok');
    el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity .25s';
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 280);
    }, 2600);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fall through */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  /* ============================== RPC ============================== */
  async function rpc(fn, body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetch(RPC_URL(fn), {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_KEY,
          'Authorization': `Bearer ${SUPABASE_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: ctrl.signal,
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
    } finally {
      clearTimeout(timer);
    }
  }

  /* ============================== Helpers ============================== */
  function currentAgenda() {
    return state.agendas.find((a) => a.id === state.agendaId) || null;
  }
  function getRoleFor(agenda, author) {
    if (author === 'User') return '사용자';
    const roles = agenda && agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    return (roles[author] && String(roles[author]).trim()) || DEFAULT_ROLES[author] || '';
  }
  function updateAgendaLocal(row) {
    if (!row || !row.id) return;
    const idx = state.agendas.findIndex((a) => a.id === row.id);
    if (idx >= 0) state.agendas[idx] = row;
    state.lastKeys.header = '';
    state.lastKeys.list = '';
  }
  function appBaseUrl() {
    return location.origin + location.pathname.replace(/index\.html$/, '');
  }
  // 초대 코드는 해시(#code=...)로 넣어 서버 요청 로그에 남지 않게 한다.
  function codeHash(code) {
    return '#code=' + encodeURIComponent(code);
  }
  function shareUrl(includeCode, includeRoom = true) {
    const url = new URL(appBaseUrl());
    if (includeRoom && state.agendaId) url.searchParams.set('room', state.agendaId);
    if (includeCode && state.code) url.hash = codeHash(state.code).slice(1);
    return url.toString();
  }
  function inviteUrl() {
    return appBaseUrl() + (state.code ? codeHash(state.code) : '');
  }
  function updateUrl() {
    try {
      const url = new URL(location.href);
      url.search = '';
      url.hash = '';
      if (state.agendaId) url.searchParams.set('room', state.agendaId);
      if (state.code) url.hash = codeHash(state.code).slice(1);
      history.replaceState(null, '', url.toString());
    } catch (e) { /* ignore */ }
  }
  // 초대 코드는 해시(#code=...)를 우선 읽고, 쿼리스트링(?code=...)도 지원한다.
  function readUrlCode() {
    const rawHash = String(location.hash || '').replace(/^#/, '').replace(/^\?/, '');
    if (rawHash) {
      try {
        const hc = new URLSearchParams(rawHash).get('code');
        if (hc && hc.trim()) return hc.trim();
      } catch (e) { /* ignore */ }
    }
    try {
      const qc = new URLSearchParams(location.search).get('code');
      if (qc && qc.trim()) return qc.trim();
    } catch (e) { /* ignore */ }
    return null;
  }
  function clearUrlCode() {
    try {
      const u = new URL(location.href);
      u.searchParams.delete('code');
      if (String(location.hash || '').indexOf('code=') >= 0) u.hash = '';
      history.replaceState(null, '', u.toString());
    } catch (e) { /* ignore */ }
  }

  /* ============================== Login / Unlock ============================== */
  function showGateError(msg) {
    const el = els.passcodeError;
    el.textContent = msg;
    el.hidden = false;
  }
  function setGateLoading(loading) {
    els.passcodeSubmit.disabled = loading;
    els.passcodeSubmit.textContent = loading ? '확인 중…' : '입장하기';
  }

  async function handleLoginSubmit(e) {
    if (e) e.preventDefault();
    const code = els.passcodeInput.value.trim();
    els.passcodeError.hidden = true;
    if (!code) { showGateError('비밀번호를 입력하세요.'); els.passcodeInput.focus(); return; }
    setGateLoading(true);
    try {
      const ok = await rpc('rt_verify_code', { p_code: code });
      if (ok === true) {
        els.passcodeInput.value = '';
        await unlock(code);
      } else {
        showGateError('비밀번호가 올바르지 않습니다. 다시 확인해 주세요.');
        els.passcodeInput.select();
      }
    } catch (err) {
      showGateError('서버 연결에 실패했습니다. 잠시 후 다시 시도해 주세요. (' + (err.message || '오류') + ')');
    } finally {
      setGateLoading(false);
    }
  }

  async function unlock(code) {
    state.code = code;
    try { sessionStorage.setItem('rt_code', code); } catch (e) { /* ignore */ }

    $('login-gate').hidden = true;
    $('app').hidden = false;
    document.body.classList.remove('locked');

    const params = new URLSearchParams(location.search);
    const room = params.get('room') || (() => { try { return sessionStorage.getItem('rt_room'); } catch (e) { return null; } })();
    if (room) state.agendaId = room;

    state.scrollBottom = true;
    state.lastKeys.list = '';
    state.lastKeys.header = '';
    state.lastKeys.messages = '';
    updateUrl();
    await refreshAll();
    startPolling();
  }

  /* ============================== Sync ============================== */
  function markSync(ok, errMsg) {
    const el = $('sync-status');
    const txt = $('sync-status-text');
    if (ok) {
      el.classList.remove('err');
      txt.textContent = `자동 새로고침 8초 · 마지막 동기화 ${fmtTime(new Date())}`;
    } else {
      el.classList.add('err');
      txt.textContent = `동기화 실패: ${errMsg || '연결 오류'}`;
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshAll();
    }, POLL_MS);
  }
  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  function setAgenda(nextId) {
    if (state.agendaId === nextId) return false;
    state.agendaId = nextId;
    state.messages = [];
    state.lastMsgCount = 0;
    state.lastKeys.messages = '';
    state.lastKeys.header = '';
    state.replyTo = null;
    state.roundFilter = 'all';
    state.authorFilter = 'all';
    state.draft.consensus = false;
    state.draft.issues = false;
    state.scrollBottom = true;
    if (state.composerOpen) setComposerOpen(false);
    try {
      if (nextId) sessionStorage.setItem('rt_room', nextId);
      else sessionStorage.removeItem('rt_room');
    } catch (e) { /* ignore */ }
    const agenda = currentAgenda();
    if (agenda) els.msgRound.value = String(Number(agenda.round_num) || 1);
    updateUrl();
    return true;
  }

  async function refreshAll() {
    if (!state.code) return;
    if (state.refreshing) { state.refreshQueued = true; return; }
    state.refreshing = true;
    const mySeq = state.seq;
    try {
      const rows = await rpc('rt_list_agendas', { p_code: state.code, p_search: state.search || '' });
      if (mySeq !== state.seq) return;
      state.agendas = Array.isArray(rows) ? rows : [];

      let agenda = currentAgenda();
      if (!agenda && state.agendas.length) {
        setAgenda(state.agendas[0].id);
      } else if (!agenda && !state.agendas.length) {
        if (state.agendaId !== null) setAgenda(null);
      }
      agenda = currentAgenda();

      if (agenda) {
        const msgs = await rpc('rt_list_messages', { p_code: state.code, p_agenda_id: agenda.id });
        if (mySeq !== state.seq) return;
        const newMsgs = Array.isArray(msgs) ? msgs : [];
        if (state.lastMsgCount > 0 && newMsgs.length > state.lastMsgCount && state.nearBottom) {
          state.scrollBottom = true;
        }
        state.messages = newMsgs;
        state.lastMsgCount = newMsgs.length;
      }
      markSync(true);
      renderAll();
      if (state.scrollBottom && scrollToBottom()) state.scrollBottom = false;
    } catch (err) {
      markSync(false, err && err.message ? err.message : '연결 오류');
    } finally {
      state.refreshing = false;
      if (state.refreshQueued) {
        state.refreshQueued = false;
        setTimeout(() => { refreshAll(); }, 0);
      }
    }
  }

  async function selectAgenda(id) {
    if (state.agendaId === id) {
      if (isMobile()) setMobileTab('room');
      return;
    }
    const mySeq = ++state.seq;
    setAgenda(id);
    renderAll();
    try {
      const msgs = await rpc('rt_list_messages', { p_code: state.code, p_agenda_id: id });
      if (mySeq !== state.seq) return;
      state.messages = Array.isArray(msgs) ? msgs : [];
      state.lastMsgCount = state.messages.length;
    } catch (err) {
      toast('토론 기록을 불러오지 못했습니다: ' + (err.message || '오류'), 'error');
    }
    renderAll();
    if (state.scrollBottom && scrollToBottom()) state.scrollBottom = false;
    if (isMobile()) setMobileTab('room');
  }

  // 모바일에서는 토론방 패널 전체가 스크롤 컨테이너(상단 메타·필터도 함께 스크롤), 데스크톱은 메시지 영역만 스크롤.
  function activeScroller() {
    if (isMobile() && els.panelRoom) return els.panelRoom;
    return els.messagesScroll || null;
  }
  function scrollToBottom() {
    const el = activeScroller();
    if (!el) return false;
    // 숨겨진 패널(다른 모바일 탭)에서는 스크롤할 수 없으므로 false를 반환해 요청을 보류한다.
    if (el.offsetParent === null) return false;
    el.scrollTop = el.scrollHeight;
    return true;
  }

  // 모바일 작성 폼 접기/펼치기 (데스크톱에서는 CSS 미디어 쿼리 밖이라 영향 없음)
  function setComposerOpen(open, opts) {
    const next = !!open;
    const changed = state.composerOpen !== next;
    state.composerOpen = next;
    document.body.classList.toggle('composer-open', next);
    if (els.composerOpenBtn) els.composerOpenBtn.setAttribute('aria-expanded', next ? 'true' : 'false');
    if (next && opts && opts.scrollBottom) scrollToBottom();
    if (next && opts && opts.focus && changed) {
      setTimeout(() => { try { els.messageContent.focus({ preventScroll: true }); } catch (e) { els.messageContent.focus(); } }, 40);
    }
  }

  /* ============================== Render: agenda list ============================== */
  function renderAgendaList() {
    const sorted = [...state.agendas].sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    const filtered = sorted.filter((a) => {
      if (state.statusFilter !== '전체' && a.status !== state.statusFilter) return false;
      if (state.categoryFilter !== '전체' && a.category !== state.categoryFilter) return false;
      return true;
    });
    els.agendaCount.textContent = String(filtered.length);
    const key = JSON.stringify([filtered.map((a) => [a.id, a.title, a.status, a.category, a.round_num, a.updated_at]), state.agendaId]);
    if (key === state.lastKeys.list) return;
    state.lastKeys.list = key;

    els.agendaList.innerHTML = '';
    els.agendaEmpty.hidden = filtered.length > 0;
    for (const a of filtered) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agenda-item' + (a.id === state.agendaId ? ' selected' : '');
      btn.dataset.agendaId = a.id;
      btn.dataset.testid = 'agenda-item';
      btn.setAttribute('aria-current', a.id === state.agendaId ? 'true' : 'false');

      const top = document.createElement('div');
      top.className = 'agenda-item-top';
      const cat = document.createElement('span');
      cat.className = 'cat-chip'; cat.textContent = a.category || '일반';
      const st = document.createElement('span');
      st.className = 'status-badge ' + statusClass(a.status); st.textContent = a.status || '진행 중';
      top.appendChild(cat); top.appendChild(st);

      const title = document.createElement('div');
      title.className = 'agenda-item-title'; title.textContent = a.title || '(제목 없음)';

      const meta = document.createElement('div');
      meta.className = 'agenda-item-meta';
      const rnd = document.createElement('span');
      rnd.className = 'mini-round'; rnd.textContent = `제 ${Number(a.round_num) || 1}차`;
      const upd = document.createElement('span');
      upd.textContent = fmtDateShort(a.updated_at);
      meta.appendChild(rnd); meta.appendChild(upd);

      btn.appendChild(top); btn.appendChild(title); btn.appendChild(meta);
      li.appendChild(btn);
      els.agendaList.appendChild(li);
    }
  }

  /* ============================== Render: center visibility ============================== */
  function renderCenterVisibility() {
    const has = !!currentAgenda();
    $('room-empty').hidden = has;
    els.agendaHeader.hidden = !has;
    $('thread-toolbar').hidden = !has;
    els.messagesScroll.hidden = !has;
    els.messageForm.hidden = !has;
    if (els.composerBar) els.composerBar.hidden = !has;
    if (!has && state.composerOpen) setComposerOpen(false);
  }

  /* ============================== Render: agenda header ============================== */
  function buildRefView(r) {
    const item = document.createElement('div');
    item.className = 'ref-view-item';
    const t = document.createElement('span');
    t.className = 'ref-view-type';
    t.textContent = refTypeLabel(r);
    item.appendChild(t);
    const main = document.createElement('div');
    main.className = 'ref-view-main';
    const label = document.createElement('div');
    label.className = 'ref-view-label';
    label.textContent = r.label || (r.type === 'url' ? r.value : (r.type === 'file' ? '첨부 파일' : '메모'));
    main.appendChild(label);
    if (r.type === 'url' && r.value) {
      const v = document.createElement('div');
      v.className = 'ref-view-value';
      const a = document.createElement('a');
      a.href = r.value; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = r.value;
      v.appendChild(a); main.appendChild(v);
    } else if (r.type === 'file' && r.kind === 'image' && typeof r.value === 'string' && r.value.startsWith('data:image')) {
      const img = document.createElement('img');
      img.src = r.value; img.alt = r.label || '첨부 이미지'; main.appendChild(img);
    } else if (r.type === 'file') {
      const pre = document.createElement('pre');
      pre.className = 'ref-view-pre'; pre.textContent = r.value || ''; main.appendChild(pre);
    } else if (r.type === 'note') {
      const v = document.createElement('div');
      v.className = 'ref-view-value'; v.style.whiteSpace = 'pre-wrap'; v.textContent = r.value || ''; main.appendChild(v);
    } else {
      const v = document.createElement('div');
      v.className = 'ref-view-value'; v.textContent = String(r.value == null ? '' : r.value); main.appendChild(v);
    }
    item.appendChild(main);
    return item;
  }

  function renderAgendaHeader() {
    const agenda = currentAgenda();
    if (!agenda) return;

    // 입력란의 "차수"를 현재 안건 차수와 동기화 (사용자가 직접 바꾼 값은 덮지 않음)
    const rn = Number(agenda.round_num) || 1;
    if (state.roundSynced.agendaId !== agenda.id) {
      els.msgRound.value = String(rn);
      state.roundSynced = { agendaId: agenda.id, round: rn };
    } else if (state.roundSynced.round !== rn) {
      if (String(els.msgRound.value) === String(state.roundSynced.round)) els.msgRound.value = String(rn);
      state.roundSynced.round = rn;
    }

    const key = JSON.stringify(agenda);
    if (key === state.lastKeys.header) return;
    state.lastKeys.header = key;

    $('ah-category').textContent = agenda.category || '일반';
    const st = $('ah-status');
    st.textContent = agenda.status || '진행 중';
    st.className = 'status-badge ' + statusClass(agenda.status);
    $('ah-round').textContent = `제 ${Number(agenda.round_num) || 1}차 토론`;
    $('ah-title').textContent = agenda.title || '(제목 없음)';

    const purpose = $('ah-purpose');
    if (agenda.purpose) {
      purpose.textContent = agenda.purpose;
      purpose.style.color = '';
    } else {
      purpose.textContent = '업무 목적이 입력되지 않았습니다.';
      purpose.style.color = 'var(--muted-2)';
    }

    const refs = Array.isArray(agenda.references_json) ? agenda.references_json : [];
    $('ah-refs-count').textContent = String(refs.length);
    const refsEl = $('ah-refs');
    refsEl.innerHTML = '';
    if (!refs.length) {
      const p = document.createElement('p');
      p.className = 'field-hint'; p.textContent = '등록된 참고 자료가 없습니다.';
      refsEl.appendChild(p);
    } else {
      refs.forEach((r) => refsEl.appendChild(buildRefView(r || {})));
    }

    const roles = agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    const rolesEl = $('ah-roles');
    rolesEl.innerHTML = '';
    ['ChatGPT', 'Claude', 'Gemini'].forEach((p) => {
      const card = document.createElement('div');
      card.className = 'role-card';
      const pill = document.createElement('span');
      pill.className = 'author-pill';
      pill.style.setProperty('--p', PARTICIPANT_COLOR[p]);
      pill.textContent = p;
      const txt = document.createElement('div');
      const roleVal = roles[p] ? String(roles[p]).trim() : '';
      txt.className = 'role-text' + (roleVal ? '' : ' unset');
      txt.textContent = roleVal || '미지정';
      card.appendChild(pill); card.appendChild(txt);
      rolesEl.appendChild(card);
    });

    $('ah-details-summary').textContent = `참고 자료 ${refs.length}개 · AI 역할 배정`;
    const det = $('agenda-details');
    if (det.open !== state.detailsOpen) det.open = state.detailsOpen;
    refreshPurposeClamp();
  }

  // 모바일에서 업무 목적이 2줄을 넘으면 접어 두고, 탭하면 펼친다.
  function refreshPurposeClamp() {
    const el = $('ah-purpose');
    if (!el) return;
    el.classList.remove('expanded', 'can-expand');
    if (!isMobile()) return;
    if (el.scrollHeight > el.clientHeight + 2) el.classList.add('can-expand');
  }

  /* ============================== Render: thread filters ============================== */
  function renderThreadFilters() {
    const agenda = currentAgenda();
    const rounds = new Set();
    if (agenda) rounds.add(Number(agenda.round_num) || 1);
    state.messages.forEach((m) => rounds.add(Number(m.round_num) || 1));
    const sorted = [...rounds].sort((a, b) => a - b);
    const sel = els.roundFilter;
    const sig = sorted.join(',');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = '';
      const all = document.createElement('option');
      all.value = 'all'; all.textContent = '전체 차수';
      sel.appendChild(all);
      sorted.forEach((r) => {
        const o = document.createElement('option');
        o.value = String(r); o.textContent = `${r}차`;
        sel.appendChild(o);
      });
    }
    if (state.roundFilter !== 'all' && !sorted.includes(Number(state.roundFilter))) state.roundFilter = 'all';
    sel.value = state.roundFilter;

    const authors = new Set(PARTICIPANTS);
    state.messages.forEach((m) => { if (m.author) authors.add(m.author); });
    const list = [...authors];
    const aSig = list.join(',');
    const af = els.authorFilter;
    if (af.dataset.sig !== aSig) {
      af.dataset.sig = aSig;
      af.innerHTML = '';
      const all = document.createElement('option');
      all.value = 'all'; all.textContent = '전체 참여자';
      af.appendChild(all);
      list.forEach((a) => {
        const o = document.createElement('option');
        o.value = a; o.textContent = a === 'User' ? 'User (사용자)' : a;
        af.appendChild(o);
      });
    }
    if (state.authorFilter !== 'all' && !authors.has(state.authorFilter)) state.authorFilter = 'all';
    af.value = state.authorFilter;
  }

  /* ============================== Render: messages ============================== */
  function renderChecksNode(rc) {
    const norm = normalizeChecks(rc);
    const entries = Object.entries(norm).filter(([, v]) => v === true || (typeof v === 'string' && v.trim()));
    if (!entries.length) return null;
    const wrap = document.createElement('div');
    wrap.className = 'msg-checks';
    for (const [k, v] of entries) {
      if (v === true) {
        const c = document.createElement('span');
        c.className = 'check-chip'; c.textContent = '✓ ' + k;
        wrap.appendChild(c);
      } else if (k === AGREEMENT_KEY || /합의/.test(k)) {
        const b = document.createElement('span');
        b.className = 'agree-badge ' + (AGREE_CLASS[v] || '');
        b.textContent = `합의 여부: ${v}`;
        wrap.appendChild(b);
      } else {
        const c = document.createElement('span');
        c.className = 'check-chip'; c.textContent = `${k}: ${v}`;
        wrap.appendChild(c);
      }
    }
    return wrap.childNodes.length ? wrap : null;
  }

  function buildMessageEl(m, byId) {
    const author = m.author || 'User';
    const art = document.createElement('article');
    art.className = 'msg';
    art.dataset.author = author;
    art.dataset.msgId = m.id;
    art.dataset.testid = 'message';
    art.dataset.type = m.msg_type || '';
    art.dataset.round = String(Number(m.round_num) || 1);
    if (m.parent_id) art.dataset.parentId = m.parent_id;

    const avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = AVATAR[author] || String(author).slice(0, 2).toUpperCase();
    art.appendChild(avatar);

    const body = document.createElement('div');
    body.className = 'msg-body';

    const head = document.createElement('header');
    head.className = 'msg-head';

    const pill = document.createElement('span');
    pill.className = 'author-pill';
    pill.style.setProperty('--p', PARTICIPANT_COLOR[author] || '#1E293B');
    pill.textContent = author;
    head.appendChild(pill);

    if (m.author_role) {
      const role = document.createElement('span');
      role.className = 'msg-role';
      role.textContent = m.author_role;
      role.title = m.author_role;
      head.appendChild(role);
    }

    const type = document.createElement('span');
    type.className = 'type-badge type-' + (m.msg_type || '의견');
    type.textContent = m.msg_type || '의견';
    head.appendChild(type);

    const rb = document.createElement('span');
    rb.className = 'round-badge';
    rb.textContent = `${Number(m.round_num) || 1}차`;
    head.appendChild(rb);

    const time = document.createElement('time');
    time.className = 'msg-time';
    time.dateTime = m.created_at || '';
    time.textContent = fmtDateTime(m.created_at);
    head.appendChild(time);

    const replyBtn = document.createElement('button');
    replyBtn.type = 'button';
    replyBtn.className = 'btn-reply';
    replyBtn.textContent = '답변';
    replyBtn.dataset.replyId = m.id;
    replyBtn.setAttribute('aria-label', `${author} ${m.msg_type || ''} 메시지에 답변`);
    head.appendChild(replyBtn);

    body.appendChild(head);

    if (m.parent_id && byId.has(m.parent_id)) {
      const p = byId.get(m.parent_id);
      const q = document.createElement('blockquote');
      q.className = 'msg-quote';
      const qh = document.createElement('div');
      qh.className = 'msg-quote-head';
      qh.textContent = `↳ ${p.author} · ${p.msg_type || '의견'} 메시지에 답변`;
      const qb = document.createElement('div');
      qb.className = 'msg-quote-body';
      qb.textContent = String(p.content || '').replace(/\s+/g, ' ').slice(0, 160);
      q.appendChild(qh); q.appendChild(qb);
      body.appendChild(q);
    }

    const content = document.createElement('div');
    content.className = 'msg-content';
    content.textContent = m.content || '';
    body.appendChild(content);

    const checks = renderChecksNode(m.review_checks);
    if (checks) body.appendChild(checks);

    art.appendChild(body);
    return art;
  }

  function renderMessages() {
    const agenda = currentAgenda();
    const listEl = els.messagesList;
    if (!agenda) {
      listEl.innerHTML = '';
      state.lastKeys.messages = '';
      return;
    }
    const key = JSON.stringify([state.agendaId, state.messages, state.roundFilter, state.authorFilter]);
    if (key === state.lastKeys.messages) return;
    state.lastKeys.messages = key;

    const filtered = state.messages.filter((m) => {
      if (state.roundFilter !== 'all' && Number(m.round_num) !== Number(state.roundFilter)) return false;
      if (state.authorFilter !== 'all' && m.author !== state.authorFilter) return false;
      return true;
    });
    const byId = new Map(state.messages.map((m) => [m.id, m]));

    listEl.innerHTML = '';
    const emptyEl = els.messagesEmpty;
    if (!filtered.length) {
      emptyEl.hidden = false;
      const t = emptyEl.querySelector('.empty-title');
      const d = emptyEl.querySelector('.empty-desc');
      if (state.messages.length > 0) {
        t.textContent = '선택한 필터에 해당하는 발언이 없습니다';
        d.textContent = '차수나 참여자 필터를 "전체"로 바꿔 보세요.';
      } else {
        t.textContent = '아직 토론 기록이 없습니다';
        d.innerHTML = '아래 입력란에서 첫 발언을 등록하거나,<br><strong>AI 전달용 브리프 복사</strong>로 ChatGPT·Claude·Gemini 대화에 붙여넣어 보세요.';
      }
    } else {
      emptyEl.hidden = true;
    }

    let lastRound = null;
    for (const m of filtered) {
      const r = Number(m.round_num) || 1;
      if (r !== lastRound) {
        const div = document.createElement('div');
        div.className = 'round-divider';
        const span = document.createElement('span');
        span.textContent = `제 ${r}차 토론`;
        div.appendChild(span);
        listEl.appendChild(div);
        lastRound = r;
      }
      listEl.appendChild(buildMessageEl(m, byId));
    }
  }

  /* ============================== Render: composer dynamic ============================== */
  function renderComposerDynamic() {
    const agenda = currentAgenda();
    const author = els.msgAuthor.value;
    const type = els.msgType.value;
    els.reviewPanel.hidden = type !== '상호검수';
    els.composerHint.textContent = author === 'User'
      ? '사용자 직접 지시(사용자지시)로 등록됩니다'
      : `역할: ${getRoleFor(agenda, author)}`;

    if (state.replyTo) {
      els.replyIndicator.hidden = false;
      els.replyIndicatorText.textContent = '';
      els.replyIndicatorText.appendChild(document.createTextNode('↳ '));
      const strong = document.createElement('strong');
      strong.textContent = `${state.replyTo.author} · ${state.replyTo.msg_type || '의견'}`;
      els.replyIndicatorText.appendChild(strong);
      const raw = String(state.replyTo.content || '').replace(/\s+/g, ' ');
      const snip = raw.slice(0, 60) + (raw.length > 60 ? '…' : '');
      els.replyIndicatorText.appendChild(document.createTextNode(` 메시지에 답변: "${snip}"`));
    } else {
      els.replyIndicator.hidden = true;
      els.replyIndicatorText.textContent = '';
    }
  }

  /* ============================== Render: participation ============================== */
  function renderParticipation() {
    const agenda = currentAgenda();
    const box = els.participationSummary;
    box.innerHTML = '';
    if (!agenda) { $('participation-round').textContent = ''; return; }
    const round = Number(agenda.round_num) || 1;
    $('participation-round').textContent = `제 ${round}차 기준`;
    const all = state.messages;
    if (!all.length) {
      const p = document.createElement('p');
      p.className = 'part-empty'; p.textContent = '아직 등록된 발언이 없습니다.';
      box.appendChild(p);
      return;
    }
    const participants = [...PARTICIPANTS];
    all.forEach((m) => { if (m.author && !participants.includes(m.author)) participants.push(m.author); });

    for (const p of participants) {
      const mine = all.filter((m) => m.author === p);
      const inRound = mine.filter((m) => Number(m.round_num) === round);
      const row = document.createElement('div');
      row.className = 'part-row' + (inRound.length ? ' active' : '');
      row.dataset.participant = p;
      row.style.setProperty('--p', PARTICIPANT_COLOR[p] || '#64748B');

      const dot = document.createElement('span');
      dot.className = 'part-dot'; row.appendChild(dot);

      const main = document.createElement('div');
      main.className = 'part-main';
      const name = document.createElement('span');
      name.className = 'part-name';
      name.textContent = p === 'User' ? 'User (사용자)' : p;
      const types = [...new Set(inRound.map((m) => m.msg_type).filter(Boolean))];
      const meta = document.createElement('span');
      meta.className = 'part-meta';
      meta.textContent = `이번 차수 ${inRound.length}건 · 전체 ${mine.length}건` + (types.length ? ` · ${types.join('·')}` : '');
      main.appendChild(name); main.appendChild(meta);
      row.appendChild(main);

      const tags = document.createElement('div');
      tags.className = 'part-tags';
      const reviews = mine.filter((m) => m.msg_type === '상호검수' || (m.review_checks && Object.keys(normalizeChecks(m.review_checks)).length));
      if (reviews.length) {
        const last = reviews[reviews.length - 1];
        const rc = normalizeChecks(last.review_checks);
        const ag = rc[AGREEMENT_KEY];
        const b = document.createElement('span');
        if (ag) { b.className = 'agree-badge ' + (AGREE_CLASS[ag] || ''); b.textContent = ag; }
        else { b.className = 'check-chip'; b.textContent = '검수 완료'; }
        tags.appendChild(b);
      }
      row.appendChild(tags);
      box.appendChild(row);
    }
  }

  /* ============================== Render: consensus ============================== */
  function renderConsensus() {
    const agenda = currentAgenda();
    const cons = els.finalConsensus, iss = els.openIssues;
    const cv = agenda ? (agenda.final_consensus || '') : '';
    const iv = agenda ? (agenda.open_issues || '') : '';
    if (!state.draft.consensus && cons.value !== cv) cons.value = cv;
    if (!state.draft.issues && iss.value !== iv) iss.value = iv;
    els.saveConsensusBtn.disabled = !agenda;
    els.copyResultBtn.disabled = !agenda;
    els.downloadMdBtn.disabled = !agenda;
    els.downloadTxtBtn.disabled = !agenda;
    els.briefCopyBtn.disabled = !agenda;
    els.nextRoundBtn.disabled = !agenda;
    els.editAgendaBtn.disabled = !agenda;
  }

  function renderAll() {
    renderAgendaList();
    renderCenterVisibility();
    renderAgendaHeader();
    renderThreadFilters();
    renderMessages();
    renderComposerDynamic();
    renderParticipation();
    renderConsensus();
  }

  /* ============================== Message actions ============================== */
  function setReply(id) {
    const m = state.messages.find((x) => x.id === id);
    if (!m) return;
    state.replyTo = m;
    if (els.msgType.value === '사용자지시') els.msgType.value = '반론';
    if (isMobile() && !state.composerOpen) setComposerOpen(true);
    renderComposerDynamic();
    els.messageContent.focus();
    els.messageContent.scrollIntoView({ block: 'nearest' });
  }
  function clearReply() {
    state.replyTo = null;
    renderComposerDynamic();
  }

  async function handlePostMessage(e) {
    if (e) e.preventDefault();
    const agenda = currentAgenda();
    if (!agenda || !state.code) { toast('먼저 안건을 선택하세요', 'error'); return; }
    const author = els.msgAuthor.value;
    const msgType = els.msgType.value;
    const round = Math.min(99, Math.max(1, parseInt(els.msgRound.value, 10) || 1));
    const content = els.messageContent.value.trim();
    if (!content) { toast('토론 내용을 입력하세요', 'error'); els.messageContent.focus(); return; }

    const reviewChecks = {};
    if (msgType === '상호검수') {
      document.querySelectorAll('input[name="review_check"]:checked').forEach((cb) => { reviewChecks[cb.value] = true; });
      const ag = document.querySelector('input[name="agreement"]:checked');
      if (ag) reviewChecks[AGREEMENT_KEY] = ag.value;
    }
    const role = author === 'User' ? '사용자' : getRoleFor(agenda, author);
    const parentId = state.replyTo ? state.replyTo.id : null;

    els.submitMessageBtn.disabled = true;
    const orig = els.submitMessageBtn.textContent;
    els.submitMessageBtn.textContent = '등록 중…';
    try {
      await rpc('rt_post_message', {
        p_code: state.code,
        p_agenda_id: agenda.id,
        p_author: author,
        p_author_role: role,
        p_msg_type: msgType,
        p_round_num: round,
        p_parent_id: parentId,
        p_review_checks: reviewChecks,
        p_content: content,
      });
      els.messageContent.value = '';
      state.replyTo = null;
      if (msgType === '상호검수') {
        document.querySelectorAll('input[name="review_check"]').forEach((cb) => { cb.checked = false; });
        document.querySelectorAll('input[name="agreement"]').forEach((r) => { r.checked = false; });
      }
      state.scrollBottom = true;
      await refreshAll();
      scrollToBottom();
      if (isMobile()) setComposerOpen(false);
      toast('의견을 등록했습니다', 'ok');
    } catch (err) {
      toast('등록 실패: ' + (err && err.message ? err.message : '오류'), 'error');
    } finally {
      els.submitMessageBtn.disabled = false;
      els.submitMessageBtn.textContent = orig;
      renderComposerDynamic();
    }
  }

  /* ============================== Agenda CRUD ============================== */
  async function nextRound() {
    const agenda = currentAgenda();
    if (!agenda) return;
    const next = (Number(agenda.round_num) || 1) + 1;
    els.nextRoundBtn.disabled = true;
    try {
      const row = await rpc('rt_update_agenda', {
        p_code: state.code, p_id: agenda.id,
        p_status: null, p_round_num: next,
        p_final_consensus: null, p_open_issues: null,
        p_ai_roles: null, p_refs: null, p_purpose: null, p_title: null, p_category: null,
      });
      updateAgendaLocal(row);
      els.msgRound.value = String(next);
      await refreshAll();
      toast(`제 ${next}차 토론으로 올렸습니다`, 'ok');
    } catch (err) {
      toast('차수 변경 실패: ' + (err && err.message ? err.message : '오류'), 'error');
    } finally {
      els.nextRoundBtn.disabled = false;
    }
  }

  function updateRefRows() {
    const t = $('ref-type').value;
    $('ref-url-row').hidden = t !== 'url';
    $('ref-note-row').hidden = t !== 'note';
    $('ref-file-row').hidden = t !== 'file';
  }
  function showRefError(msg) {
    const el = $('ref-error');
    el.textContent = msg; el.hidden = false;
  }
  function hideRefError() { $('ref-error').hidden = true; }

  function renderRefDraft() {
    const list = $('ref-draft-list');
    list.innerHTML = '';
    state.refsDraft.forEach((r, i) => {
      const li = document.createElement('li');
      li.className = 'ref-draft-item';
      if (r.type === 'file' && r.kind === 'image' && typeof r.value === 'string' && r.value.startsWith('data:image')) {
        const img = document.createElement('img');
        img.src = r.value; img.alt = '';
        li.appendChild(img);
      }
      const main = document.createElement('div');
      main.className = 'ref-draft-main';
      const lab = document.createElement('div');
      lab.className = 'ref-draft-label';
      lab.textContent = `[${refTypeLabel(r)}] ${r.label || ''}`;
      const val = document.createElement('div');
      val.className = 'ref-draft-value';
      if (r.type === 'url') val.textContent = r.value || '';
      else if (r.type === 'file') {
        val.textContent = `${r.filename || r.label || '파일'} · ${formatBytes(r.size || 0)}`
          + (r.kind === 'image' ? ' · 이미지 미리보기' : (r.truncated ? ' · 앞 12,000자만 저장' : ' · 텍스트 본문'));
      } else val.textContent = String(r.value || '').slice(0, 160);
      main.appendChild(lab); main.appendChild(val);
      li.appendChild(main);
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'btn-x'; rm.dataset.refRemove = String(i);
      rm.textContent = '✕'; rm.setAttribute('aria-label', `${r.label || '자료'} 삭제`);
      li.appendChild(rm);
      list.appendChild(li);
    });
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('파일 읽기 오류'));
      fr.readAsText(file);
    });
  }
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result || ''));
      fr.onerror = () => reject(new Error('파일 읽기 오류'));
      fr.readAsDataURL(file);
    });
  }

  function addUrlRef() {
    const url = $('ref-value-input').value.trim();
    if (!url) { showRefError('URL을 입력하세요.'); return; }
    if (!/^https?:\/\//i.test(url)) { showRefError('http:// 또는 https://로 시작하는 URL을 입력하세요.'); return; }
    const label = $('ref-label-input').value.trim() || url.replace(/^https?:\/\//i, '').slice(0, 60);
    state.refsDraft.push({ type: 'url', label, value: url });
    $('ref-label-input').value = ''; $('ref-value-input').value = '';
    hideRefError(); renderRefDraft();
  }
  function addNoteRef() {
    const note = $('ref-note-input').value.trim();
    if (!note) { showRefError('메모 내용을 입력하세요.'); return; }
    const label = $('ref-label-input').value.trim() || '참고 메모';
    state.refsDraft.push({ type: 'note', label, value: note.slice(0, MAX_TEXT_CHARS) });
    $('ref-label-input').value = ''; $('ref-note-input').value = '';
    hideRefError(); renderRefDraft();
  }
  async function addFileRef() {
    const input = $('ref-file-input');
    const file = input.files && input.files[0];
    if (!file) { showRefError('첨부할 파일을 선택하세요.'); return; }
    const label = $('ref-label-input').value.trim() || file.name;
    try {
      if (file.type && file.type.startsWith('image/')) {
        const dataUrl = await readFileAsDataURL(file);
        if (dataUrl.length > MAX_IMAGE_DATAURL) { showRefError('이미지가 너무 큽니다. 120KB 이하 이미지만 첨부할 수 있습니다.'); return; }
        state.refsDraft.push({ type: 'file', kind: 'image', label, value: dataUrl, size: file.size, filename: file.name });
      } else {
        const text = await readFileAsText(file);
        const truncated = text.length > MAX_TEXT_CHARS;
        state.refsDraft.push({ type: 'file', kind: 'text', label, value: text.slice(0, MAX_TEXT_CHARS), size: file.size, filename: file.name, truncated });
        if (truncated) toast('파일이 커서 앞 12,000자만 담았습니다', 'ok');
      }
      input.value = ''; $('ref-label-input').value = '';
      hideRefError(); renderRefDraft();
    } catch (err) {
      showRefError('파일을 읽지 못했습니다: ' + (err && err.message ? err.message : '오류'));
    }
  }

  function openAgendaModal(mode, agenda) {
    state.modalMode = mode;
    state.editingId = agenda ? agenda.id : null;
    state.refsDraft = agenda && Array.isArray(agenda.references_json) ? JSON.parse(JSON.stringify(agenda.references_json)) : [];
    $('agenda-modal-title').textContent = mode === 'edit' ? '안건 수정' : '새 안건 등록';
    els.agendaSaveBtn.textContent = mode === 'edit' ? '수정 저장' : '등록';
    $('agenda-delete-btn').hidden = mode !== 'edit';
    $('agenda-status-field').hidden = mode !== 'edit';
    $('agenda-round-field').hidden = mode !== 'edit';

    $('agenda-title-input').value = agenda ? (agenda.title || '') : '';
    $('agenda-category-input').value = agenda ? (agenda.category || '일반') : '일반';
    $('agenda-purpose-input').value = agenda ? (agenda.purpose || '') : '';
    $('agenda-status-input').value = agenda ? (agenda.status || '진행 중') : '진행 중';
    $('agenda-round-input').value = agenda ? String(Number(agenda.round_num) || 1) : '1';
    const roles = agenda && agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    $('role-chatgpt-input').value = roles.ChatGPT || '';
    $('role-claude-input').value = roles.Claude || '';
    $('role-gemini-input').value = roles.Gemini || '';

    $('agenda-modal-error').hidden = true;
    hideRefError();
    $('ref-type').value = 'url';
    $('ref-label-input').value = '';
    $('ref-value-input').value = '';
    $('ref-note-input').value = '';
    $('ref-file-input').value = '';
    updateRefRows();
    renderRefDraft();
    openModal('agenda-modal');
    setTimeout(() => $('agenda-title-input').focus(), 30);
  }

  async function saveAgenda() {
    if (state.savingAgenda) return;
    const title = $('agenda-title-input').value.trim();
    const category = $('agenda-category-input').value;
    const purpose = $('agenda-purpose-input').value.trim();
    const status = $('agenda-status-input').value;
    const round = Math.min(99, Math.max(1, parseInt($('agenda-round-input').value, 10) || 1));
    const roles = {
      ChatGPT: $('role-chatgpt-input').value.trim(),
      Claude: $('role-claude-input').value.trim(),
      Gemini: $('role-gemini-input').value.trim(),
    };
    const modalErr = $('agenda-modal-error');
    modalErr.hidden = true;
    if (!title) {
      modalErr.textContent = '안건 제목을 입력하세요.';
      modalErr.hidden = false;
      $('agenda-title-input').focus();
      return;
    }
    state.savingAgenda = true;
    els.agendaSaveBtn.disabled = true;
    try {
      if (state.modalMode === 'create') {
        let row = await rpc('rt_create_agenda', {
          p_code: state.code, p_title: title, p_purpose: purpose, p_category: category,
          p_refs: state.refsDraft, p_ai_roles: roles,
        });
        if (status !== '진행 중' || round !== 1) {
          row = await rpc('rt_update_agenda', {
            p_code: state.code, p_id: row.id, p_status: status, p_round_num: round,
            p_final_consensus: null, p_open_issues: null, p_ai_roles: null, p_refs: null,
            p_purpose: null, p_title: null, p_category: null,
          });
        }
        closeModal('agenda-modal');
        // 새 안건이 필터에 가려지지 않도록 필터 초기화
        state.search = ''; els.agendaSearch.value = '';
        state.statusFilter = '전체'; updateStatusChips();
        state.categoryFilter = '전체'; els.categoryFilter.value = '전체';
        state.lastKeys.list = '';
        state.lastKeys.messages = '';
        state.lastKeys.header = '';
        state.agendaId = row.id;
        state.messages = [];
        state.roundFilter = 'all';
        state.authorFilter = 'all';
        state.replyTo = null;
        state.draft.consensus = false;
        state.draft.issues = false;
        state.lastMsgCount = 0;
        state.scrollBottom = true;
        try { sessionStorage.setItem('rt_room', row.id); } catch (e) { /* ignore */ }
        updateUrl();
        els.msgRound.value = String(Number(row.round_num) || 1);
        await refreshAll();
        renderAll();
        toast('새 안건이 등록되었습니다', 'ok');
        if (isMobile()) setMobileTab('room');
      } else {
        const row = await rpc('rt_update_agenda', {
          p_code: state.code, p_id: state.editingId,
          p_status: status, p_round_num: round,
          p_final_consensus: null, p_open_issues: null,
          p_ai_roles: roles, p_refs: state.refsDraft, p_purpose: purpose,
          p_title: title, p_category: category,
        });
        closeModal('agenda-modal');
        updateAgendaLocal(row);
        const cur = currentAgenda();
        if (cur) els.msgRound.value = String(Number(cur.round_num) || 1);
        await refreshAll();
        renderAll();
        toast('안건이 수정되었습니다', 'ok');
      }
    } catch (err) {
      modalErr.textContent = '저장 실패: ' + (err && err.message ? err.message : '오류');
      modalErr.hidden = false;
    } finally {
      state.savingAgenda = false;
      els.agendaSaveBtn.disabled = false;
    }
  }

  async function deleteAgenda() {
    const id = state.editingId || state.agendaId;
    if (!id) return;
    const agenda = state.agendas.find((a) => a.id === id);
    const title = agenda ? agenda.title : '이 안건';
    if (!window.confirm(`"${title}" 안건과 모든 토론 기록이 영구 삭제됩니다.\n계속할까요?`)) return;
    els.agendaDeleteBtn.disabled = true;
    try {
      await rpc('rt_delete_agenda', { p_code: state.code, p_id: id });
      closeModal('agenda-modal');
      if (state.agendaId === id) {
        state.agendaId = null;
        state.messages = [];
        state.lastKeys.messages = '';
        state.lastKeys.header = '';
        state.lastKeys.list = '';
        try { sessionStorage.removeItem('rt_room'); } catch (e) { /* ignore */ }
        updateUrl();
      }
      state.lastKeys.list = '';
      await refreshAll();
      renderAll();
      toast('안건이 삭제되었습니다', 'ok');
    } catch (err) {
      toast('삭제 실패: ' + (err && err.message ? err.message : '오류'), 'error');
    } finally {
      els.agendaDeleteBtn.disabled = false;
    }
  }

  /* ============================== Consensus & reports ============================== */
  async function saveConsensus() {
    const agenda = currentAgenda();
    if (!agenda) return;
    els.saveConsensusBtn.disabled = true;
    try {
      const row = await rpc('rt_update_agenda', {
        p_code: state.code, p_id: agenda.id,
        p_status: null, p_round_num: null,
        p_final_consensus: els.finalConsensus.value,
        p_open_issues: els.openIssues.value,
        p_ai_roles: null, p_refs: null, p_purpose: null, p_title: null, p_category: null,
      });
      state.draft.consensus = false;
      state.draft.issues = false;
      if (row && row.id) updateAgendaLocal(row);
      else { agenda.final_consensus = els.finalConsensus.value; agenda.open_issues = els.openIssues.value; }
      renderAll();
      toast('합의안이 저장되었습니다', 'ok');
    } catch (err) {
      toast('저장 실패: ' + (err && err.message ? err.message : '오류'), 'error');
    } finally {
      els.saveConsensusBtn.disabled = false;
    }
  }

  function buildMarkdown(agenda, messages) {
    const L = [];
    const refs = Array.isArray(agenda.references_json) ? agenda.references_json : [];
    const roles = agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    const byId = new Map(messages.map((m) => [m.id, m]));

    L.push(`# AI ROUND TABLE — ${agenda.title || '(제목 없음)'}`);
    L.push('');
    L.push(`- 카테고리: ${agenda.category || '일반'}`);
    L.push(`- 상태: ${agenda.status || '진행 중'}`);
    L.push(`- 토론 차수: 제 ${Number(agenda.round_num) || 1}차`);
    L.push(`- 생성일: ${fmtFullDateTime(agenda.created_at)} (KST)`);
    L.push(`- 최종 수정: ${fmtFullDateTime(agenda.updated_at)} (KST)`);
    L.push(`- 회의실 링크: ${shareUrl(true, true)}`);
    L.push('');
    L.push('## 1. 업무 목적 및 요구사항');
    L.push('');
    L.push(agenda.purpose || '(입력 없음)');
    L.push('');
    L.push('## 2. 참고 자료');
    L.push('');
    if (!refs.length) L.push('(등록된 참고 자료 없음)');
    refs.forEach((r, i) => {
      const lab = r.label || '';
      if (r.type === 'url') {
        L.push(`${i + 1}. **[URL] ${lab}** — ${r.value}`);
      } else if (r.type === 'file' && r.kind === 'image') {
        L.push(`${i + 1}. **[이미지 파일] ${lab}** — ${r.filename || ''} (${formatBytes(r.size || 0)})`);
      } else if (r.type === 'file') {
        L.push(`${i + 1}. **[파일] ${lab}** — ${r.filename || ''} (${formatBytes(r.size || 0)}${r.truncated ? ', 앞 12,000자 발췌' : ''})`);
        L.push('');
        L.push('```text');
        L.push(String(r.value || ''));
        L.push('```');
      } else {
        L.push(`${i + 1}. **[메모] ${lab}**`);
        L.push('');
        L.push('> ' + String(r.value || '').split('\n').join('\n> '));
      }
      L.push('');
    });
    L.push('## 3. AI 역할 배정');
    L.push('');
    L.push('| AI | 역할 |');
    L.push('| --- | --- |');
    ['ChatGPT', 'Claude', 'Gemini'].forEach((p) => {
      const rv = roles[p] && String(roles[p]).trim() ? String(roles[p]).trim() : '미지정';
      L.push(`| ${p} | ${rv} |`);
    });
    L.push('');
    L.push(`## 4. 토론 기록 (총 ${messages.length}건)`);
    L.push('');
    if (!messages.length) L.push('(등록된 토론 기록 없음)');
    let lastRound = null;
    messages.forEach((m) => {
      const r = Number(m.round_num) || 1;
      if (r !== lastRound) {
        L.push(`### 제 ${r}차 토론`);
        L.push('');
        lastRound = r;
      }
      const roleTxt = m.author_role ? ` · ${m.author_role}` : '';
      L.push(`#### [${m.author}${roleTxt}] ${m.msg_type || '의견'} — ${fmtFullDateTime(m.created_at)}`);
      L.push('');
      if (m.parent_id && byId.has(m.parent_id)) {
        const p = byId.get(m.parent_id);
        L.push(`> ↳ 답변 대상: **${p.author} (${p.msg_type || '의견'})** — ${String(p.content || '').replace(/\s+/g, ' ').slice(0, 140)}`);
        L.push('');
      }
      L.push(String(m.content || ''));
      const rc = normalizeChecks(m.review_checks);
      const rcEntries = Object.entries(rc).filter(([, v]) => v === true || (typeof v === 'string' && v.trim()));
      if (rcEntries.length) {
        L.push('');
        const chips = [];
        rcEntries.forEach(([k, v]) => {
          if (v === true) chips.push(`✓ ${k}`);
          else if (k === AGREEMENT_KEY || /합의/.test(k)) chips.push(`**합의 여부: ${v}**`);
          else chips.push(`${k}: ${v}`);
        });
        L.push(`- 상호검수: ${chips.join(' / ')}`);
      }
      L.push('');
    });
    L.push('## 5. 최종 합의안');
    L.push('');
    L.push(agenda.final_consensus || '(미작성)');
    L.push('');
    L.push('## 6. 미해결 쟁점');
    L.push('');
    L.push(agenda.open_issues || '(없음)');
    L.push('');
    L.push('---');
    L.push(`_AI ROUND TABLE (doorlit.kr/roundtable) · 내보낸 시각 ${fmtFullDateTime(new Date().toISOString())} KST_`);
    return L.join('\n');
  }

  function buildText(agenda, messages) {
    const L = [];
    const bar = '='.repeat(56);
    const sub = '-'.repeat(56);
    const refs = Array.isArray(agenda.references_json) ? agenda.references_json : [];
    const roles = agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    const byId = new Map(messages.map((m) => [m.id, m]));

    L.push(bar);
    L.push(`AI ROUND TABLE — ${agenda.title || '(제목 없음)'}`);
    L.push(bar);
    L.push(`카테고리  : ${agenda.category || '일반'}`);
    L.push(`상태      : ${agenda.status || '진행 중'}`);
    L.push(`토론 차수 : 제 ${Number(agenda.round_num) || 1}차`);
    L.push(`생성일    : ${fmtFullDateTime(agenda.created_at)} (KST)`);
    L.push(`최종 수정 : ${fmtFullDateTime(agenda.updated_at)} (KST)`);
    L.push(`회의실 링크: ${shareUrl(true, true)}`);
    L.push('');
    L.push('[1. 업무 목적 및 요구사항]');
    L.push(sub);
    L.push(agenda.purpose || '(입력 없음)');
    L.push('');
    L.push('[2. 참고 자료]');
    L.push(sub);
    if (!refs.length) L.push('(등록된 참고 자료 없음)');
    refs.forEach((r, i) => {
      if (r.type === 'url') L.push(`${i + 1}. [URL] ${r.label || ''} — ${r.value}`);
      else if (r.type === 'file' && r.kind === 'image') L.push(`${i + 1}. [이미지 파일] ${r.label || ''} — ${r.filename || ''} (${formatBytes(r.size || 0)})`);
      else if (r.type === 'file') {
        L.push(`${i + 1}. [파일] ${r.label || ''} — ${r.filename || ''} (${formatBytes(r.size || 0)}${r.truncated ? ', 앞 12,000자 발췌' : ''})`);
        L.push(String(r.value || ''));
      } else {
        L.push(`${i + 1}. [메모] ${r.label || ''}`);
        L.push(String(r.value || ''));
      }
      L.push('');
    });
    L.push('[3. AI 역할 배정]');
    L.push(sub);
    ['ChatGPT', 'Claude', 'Gemini'].forEach((p) => {
      const rv = roles[p] && String(roles[p]).trim() ? String(roles[p]).trim() : '미지정';
      L.push(`- ${p}: ${rv}`);
    });
    L.push('');
    L.push(`[4. 토론 기록 (총 ${messages.length}건)]`);
    L.push(sub);
    if (!messages.length) L.push('(등록된 토론 기록 없음)');
    let lastRound = null;
    messages.forEach((m) => {
      const r = Number(m.round_num) || 1;
      if (r !== lastRound) {
        L.push('');
        L.push(`---------- 제 ${r}차 토론 ----------`);
        lastRound = r;
      }
      L.push('');
      L.push(`[${m.author}${m.author_role ? ' · ' + m.author_role : ''}] ${m.msg_type || '의견'} (제 ${r}차) — ${fmtFullDateTime(m.created_at)}`);
      if (m.parent_id && byId.has(m.parent_id)) {
        const p = byId.get(m.parent_id);
        L.push(`  ↳ 답변 대상: ${p.author} (${p.msg_type || '의견'}) — ${String(p.content || '').replace(/\s+/g, ' ').slice(0, 140)}`);
      }
      L.push(String(m.content || ''));
      const rc = normalizeChecks(m.review_checks);
      const rcEntries = Object.entries(rc).filter(([, v]) => v === true || (typeof v === 'string' && v.trim()));
      if (rcEntries.length) {
        const chips = rcEntries.map(([k, v]) => (v === true ? `✓ ${k}` : (k === AGREEMENT_KEY || /합의/.test(k) ? `합의 여부: ${v}` : `${k}: ${v}`)));
        L.push(`  - 상호검수: ${chips.join(' / ')}`);
      }
    });
    L.push('');
    L.push('[5. 최종 합의안]');
    L.push(sub);
    L.push(agenda.final_consensus || '(미작성)');
    L.push('');
    L.push('[6. 미해결 쟁점]');
    L.push(sub);
    L.push(agenda.open_issues || '(없음)');
    L.push('');
    L.push(bar);
    L.push(`AI ROUND TABLE (doorlit.kr/roundtable) · 내보낸 시각 ${fmtFullDateTime(new Date().toISOString())} KST`);
    return L.join('\n');
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function reportFilename(agenda, ext) {
    const safeTitle = String(agenda.title || '안건').replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '안건';
    const p = kstParts(new Date());
    return `AI_ROUND_TABLE_${safeTitle}_${p.year}${p.month}${p.day}.${ext}`;
  }

  function downloadReport(kind) {
    const agenda = currentAgenda();
    if (!agenda) return;
    if (kind === 'md') downloadFile(reportFilename(agenda, 'md'), buildMarkdown(agenda, state.messages), 'text/markdown');
    else downloadFile(reportFilename(agenda, 'txt'), buildText(agenda, state.messages), 'text/plain');
    toast(kind === 'md' ? '.md 파일로 다운로드했습니다' : '.txt 파일로 다운로드했습니다', 'ok');
  }

  async function copyResult() {
    const agenda = currentAgenda();
    if (!agenda) return;
    const ok = await copyText(buildMarkdown(agenda, state.messages));
    toast(ok ? '최종 결과(Markdown)를 복사했습니다' : '복사에 실패했습니다', ok ? 'ok' : 'error');
  }

  function buildBrief(agenda, messages, author) {
    const L = [];
    const refs = Array.isArray(agenda.references_json) ? agenda.references_json : [];
    const roles = agenda.ai_roles && typeof agenda.ai_roles === 'object' ? agenda.ai_roles : {};
    const role = getRoleFor(agenda, author);
    L.push('[AI ROUND TABLE · 공동 토론 참여 브리프]');
    L.push('');
    L.push(`너는 이 토론의 "${author}" 역할을 맡아 줘. (배정 역할: ${role})`);
    L.push('ChatGPT · Claude · Gemini가 함께 검토·토론 중인 안건이야. 아래 맥락을 읽고, 앞선 발언을 반복하지 말고 새 논점으로 이어서 발언해 줘.');
    L.push('');
    L.push('■ 안건');
    L.push(`- 제목: ${agenda.title || ''}`);
    L.push(`- 카테고리: ${agenda.category || '일반'}`);
    L.push(`- 현재 차수: 제 ${Number(agenda.round_num) || 1}차`);
    L.push(`- 상태: ${agenda.status || '진행 중'}`);
    L.push('- 업무 목적 및 요구사항:');
    L.push(agenda.purpose || '(입력 없음)');
    L.push('');
    L.push('■ 참고 자료');
    if (!refs.length) L.push('(없음)');
    refs.forEach((r, i) => {
      if (r.type === 'url') L.push(`${i + 1}. [URL] ${r.label || ''} — ${r.value}`);
      else if (r.type === 'file' && r.kind === 'image') L.push(`${i + 1}. [이미지 파일] ${r.label || ''} (${r.filename || ''}, ${formatBytes(r.size || 0)}) — 회의실에 첨부되어 있음`);
      else if (r.type === 'file') {
        L.push(`${i + 1}. [파일] ${r.label || ''} (${r.filename || ''})`);
        L.push(String(r.value || '').slice(0, 2500));
        if (String(r.value || '').length > 2500) L.push('… (이하 생략, 전체는 회의실 참고 자료에 있음)');
      } else {
        L.push(`${i + 1}. [메모] ${r.label || ''}`);
        L.push(String(r.value || ''));
      }
    });
    L.push('');
    L.push('■ AI별 역할 배정');
    ['ChatGPT', 'Claude', 'Gemini'].forEach((p) => {
      const rv = roles[p] && String(roles[p]).trim() ? String(roles[p]).trim() : DEFAULT_ROLES[p];
      L.push(`- ${p}: ${rv}`);
    });
    L.push('');
    L.push(`■ 지금까지의 토론 (총 ${messages.length}건` + (messages.length > 14 ? `, 최근 14건 발췌` : '') + ')');
    if (!messages.length) L.push('(아직 발언 없음 — 네가 첫 발언자야)');
    const recent = messages.slice(-14);
    const byId = new Map(messages.map((m) => [m.id, m]));
    let lastRound = null;
    recent.forEach((m) => {
      const r = Number(m.round_num) || 1;
      if (r !== lastRound) { L.push(`[제 ${r}차]`); lastRound = r; }
      const body = String(m.content || '');
      const clipped = body.length > 600 ? body.slice(0, 600) + '… (이하 생략)' : body;
      L.push(`- ${m.author} (${m.msg_type || '의견'}${m.author_role ? ', ' + m.author_role : ''}): ${clipped.replace(/\n/g, '\n  ')}`);
      if (m.parent_id && byId.has(m.parent_id)) {
        L.push(`  ↳ ${byId.get(m.parent_id).author}의 ${byId.get(m.parent_id).msg_type || '의견'}에 대한 답변`);
      }
      const rc = normalizeChecks(m.review_checks);
      const rcEntries = Object.entries(rc).filter(([, v]) => v === true || (typeof v === 'string' && v.trim()));
      if (rcEntries.length) {
        L.push('  ↳ 상호검수: ' + rcEntries.map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(', '));
      }
    });
    L.push('');
    L.push('■ 요청 사항');
    L.push(`1. 위 토론을 모두 읽고, "${author}"의 역할(${role})에 맞게 ${author === 'User' ? '사용자 관점의 지시·정리' : '의견·반론·상호검수'}를 작성해 줘.`);
    L.push('2. 상대 주장의 사실관계 오류·논리적 문제점·누락 사항·실현 가능성·개선 방향을 점검하고, 동의하는 부분과 반대하는 부분을 구분해 줘.');
    L.push('3. 같은 말을 반복하지 말고, 결론·근거·실행안이 드러나게 간결하게 써 줘.');
    L.push('4. 답변 맨 끝에 아래 형식의 JSON 블록을 붙여 줘. 사람이 그대로 회의실에 붙여넣어 등록할 수 있게.');
    L.push('```json');
    L.push(`{"author":"${author}","msg_type":"의견|반론|재반론|상호검수|합의제안","round_num":${Number(agenda.round_num) || 1},"content":"(답변 본문)","review_checks":{"사실관계 오류 확인":true,"합의 여부":"합의|조건부 합의|미합의"}}`);
    L.push('```');
    L.push('');
    L.push('■ 회의실 링크 (브라우저 조작이 가능한 AI 에이전트는 이 주소를 직접 열어 발언을 등록할 수 있음)');
    L.push(shareUrl(true, true));
    return L.join('\n');
  }

  async function copyBrief() {
    const agenda = currentAgenda();
    if (!agenda) return;
    const author = els.msgAuthor.value;
    const ok = await copyText(buildBrief(agenda, state.messages, author));
    toast(ok
      ? `AI 전달용 브리프를 복사했습니다 (${author} 기준)`
      : '복사에 실패했습니다', ok ? 'ok' : 'error');
  }

  /* ============================== Modals ============================== */
  function openModal(id) {
    $(id).hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeModal(id) {
    $(id).hidden = true;
    if (!document.querySelector('.modal-backdrop:not([hidden])')) document.body.classList.remove('modal-open');
  }
  function closeTopModal() {
    const open = [...document.querySelectorAll('.modal-backdrop:not([hidden])')];
    if (open.length) closeModal(open[open.length - 1].id);
  }

  function updateSharePreview() {
    $('share-url').value = shareUrl(state.shareIncludeCode, true);
    $('share-warning').hidden = !state.shareIncludeCode;
    $('share-no-room').hidden = !!state.agendaId;
  }
  function openShareModal() {
    state.shareIncludeCode = true;
    $('share-include-code').checked = true;
    updateSharePreview();
    openModal('share-modal');
    setTimeout(() => { $('share-url').focus(); $('share-url').select(); }, 30);
  }
  async function copyShareLink() {
    const ok = await copyText($('share-url').value);
    toast(ok ? '공유 링크를 복사했습니다' : '복사에 실패했습니다. 링크를 직접 선택해 복사하세요', ok ? 'ok' : 'error');
  }
  async function copyInviteLink() {
    if (!state.code) { toast('초대 링크를 만들 수 없습니다', 'error'); return; }
    const ok = await copyText(inviteUrl());
    toast(ok ? '초대 링크를 복사했습니다.' : '복사에 실패했습니다. 링크를 직접 선택해 복사하세요', ok ? 'ok' : 'error');
  }

  function openPasscodeModal() {
    $('current-passcode').value = '';
    $('new-passcode').value = '';
    $('confirm-passcode').value = '';
    $('passcode-modal-error').hidden = true;
    openModal('passcode-modal');
    setTimeout(() => $('current-passcode').focus(), 30);
  }
  async function changePasscode() {
    const cur = $('current-passcode').value;
    const nw = $('new-passcode').value.trim();
    const cf = $('confirm-passcode').value.trim();
    const err = $('passcode-modal-error');
    const fail = (m) => { err.textContent = m; err.hidden = false; };
    err.hidden = true;
    if (!cur) return fail('현재 비밀번호를 입력하세요.');
    if (nw.length < 4) return fail('새 비밀번호는 4자 이상이어야 합니다.');
    if (nw !== cf) return fail('새 비밀번호 확인이 일치하지 않습니다.');
    if (nw === cur) return fail('현재와 다른 비밀번호를 입력하세요.');
    els.passcodeChangeSubmit.disabled = true;
    try {
      const ok = await rpc('rt_change_code', { p_code: cur, p_new_code: nw });
      if (ok !== true) { fail('현재 비밀번호가 올바르지 않습니다.'); return; }
      state.code = nw;
      try { sessionStorage.setItem('rt_code', nw); } catch (e) { /* ignore */ }
      updateUrl();
      closeModal('passcode-modal');
      toast('비밀번호가 변경되었습니다', 'ok');
    } catch (e) {
      const m = String(e && e.message ? e.message : '');
      if (/invalid passcode/i.test(m)) fail('현재 비밀번호가 올바르지 않습니다.');
      else fail('변경 실패: ' + (m || '오류'));
    } finally {
      els.passcodeChangeSubmit.disabled = false;
    }
  }

  /* ============================== Mobile tabs ============================== */
  function setMobileTab(tab) {
    state.mobileTab = tab;
    document.body.classList.remove('mobile-tab-agendas', 'mobile-tab-room', 'mobile-tab-result');
    document.body.classList.add('mobile-tab-' + tab);
    // 탭이 숨겨진 동안 보류된 "최신 발언으로 스크롤" 요청을 이제 실행
    if (tab === 'room' && state.scrollBottom && scrollToBottom()) state.scrollBottom = false;
  }

  function updateStatusChips() {
    document.querySelectorAll('#status-filters .chip').forEach((c) => {
      c.classList.toggle('active', c.dataset.status === state.statusFilter);
    });
  }

  /* ============================== Bindings ============================== */
  function cacheEls() {
    ['login-gate', 'login-form', 'passcode-input', 'passcode-submit', 'passcode-error',
      'app', 'sync-status', 'sync-status-text', 'refresh-btn', 'share-btn', 'change-passcode-btn',
      'agenda-count', 'new-agenda-btn', 'agenda-search', 'status-filters', 'category-filter', 'agenda-list', 'agenda-empty',
      'room-empty', 'room-empty-new-btn', 'agenda-header', 'ah-category', 'ah-status', 'ah-round', 'ah-title', 'ah-purpose',
      'agenda-details', 'ah-details-summary', 'ah-refs-count', 'ah-refs', 'ah-roles', 'next-round-btn', 'edit-agenda-btn',
      'thread-toolbar', 'round-filter', 'author-filter', 'brief-copy-btn', 'messages-scroll', 'messages-list', 'messages-empty',
      'panel-room', 'composer-bar', 'composer-open-btn', 'composer-close-btn',
      'message-form', 'reply-indicator', 'reply-indicator-text', 'reply-cancel-btn', 'msg-author', 'msg-type', 'msg-round',
      'review-panel', 'message-content', 'composer-hint', 'submit-message-btn',
      'participation-round', 'participation-summary', 'final-consensus', 'open-issues', 'save-consensus-btn',
      'copy-result-btn', 'download-md-btn', 'download-txt-btn',
      'agenda-modal', 'agenda-modal-title', 'agenda-form', 'agenda-title-input', 'agenda-category-input',
      'agenda-status-field', 'agenda-status-input', 'agenda-round-field', 'agenda-round-input', 'agenda-purpose-input',
      'ref-type', 'ref-label-input', 'ref-url-row', 'ref-value-input', 'ref-add-btn', 'ref-note-row', 'ref-note-input', 'ref-add-note-btn',
      'ref-file-row', 'ref-file-input', 'ref-add-file-btn', 'ref-error', 'ref-draft-list', 'role-chatgpt-input', 'role-claude-input',
      'role-gemini-input', 'agenda-modal-error', 'agenda-delete-btn', 'agenda-save-btn',
      'share-modal', 'share-include-code', 'share-warning', 'share-url', 'share-no-room', 'share-copy-btn',
      'passcode-modal', 'current-passcode', 'new-passcode', 'confirm-passcode', 'passcode-modal-error', 'passcode-change-submit',
      'toast-container'].forEach((id) => {
      const key = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      els[key] = $(id);
    });
    // alias
    els.agendaSearch = $('agenda-search');
    els.nextRoundBtn = $('next-round-btn');
    els.editAgendaBtn = $('edit-agenda-btn');
    els.saveConsensusBtn = $('save-consensus-btn');
    els.briefCopyBtn = $('brief-copy-btn');
    els.copyResultBtn = $('copy-result-btn');
    els.downloadMdBtn = $('download-md-btn');
    els.downloadTxtBtn = $('download-txt-btn');
    els.agendaSaveBtn = $('agenda-save-btn');
    els.agendaDeleteBtn = $('agenda-delete-btn');
    els.passcodeChangeSubmit = $('passcode-change-submit');
    els.messagesScroll = $('messages-scroll');
    els.messagesList = $('messages-list');
    els.messagesEmpty = $('messages-empty');
    els.messageForm = $('message-form');
    els.messageContent = $('message-content');
    els.messageContent; // noop
    els.submitMessageBtn = $('submit-message-btn');
    els.msgAuthor = $('msg-author');
    els.msgType = $('msg-type');
    els.msgRound = $('msg-round');
    els.reviewPanel = $('review-panel');
    els.replyIndicator = $('reply-indicator');
    els.replyIndicatorText = $('reply-indicator-text');
    els.composerHint = $('composer-hint');
    els.roundFilter = $('round-filter');
    els.authorFilter = $('author-filter');
    els.participationSummary = $('participation-summary');
    els.finalConsensus = $('final-consensus');
    els.openIssues = $('open-issues');
    els.agendaCount = $('agenda-count');
    els.agendaList = $('agenda-list');
    els.agendaEmpty = $('agenda-empty');
    els.agendaHeader = $('agenda-header');
    els.passcodeInput = $('passcode-input');
    els.passcodeSubmit = $('passcode-submit');
    els.passcodeError = $('passcode-error');
    els.agendaModal = $('agenda-modal');
  }

  function bindEvents() {
    // Login
    els.loginForm.addEventListener('submit', handleLoginSubmit);
    els.passcodeInput.addEventListener('input', () => { els.passcodeError.hidden = true; });

    // Topbar
    $('refresh-btn').addEventListener('click', async () => {
      await refreshAll();
      toast('서버에서 최신 상태를 불러왔습니다', 'ok');
    });
    $('share-btn').addEventListener('click', openShareModal);
    $('invite-copy-btn').addEventListener('click', copyInviteLink);
    $('change-passcode-btn').addEventListener('click', openPasscodeModal);

    // Left filters
    let searchTimer = null;
    $('agenda-search').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        state.search = e.target.value.trim();
        state.lastKeys.list = '';
        await refreshAll();
        renderAll();
      }, 250);
    });
    $('status-filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      state.statusFilter = chip.dataset.status;
      updateStatusChips();
      renderAgendaList();
    });
    $('category-filter').addEventListener('change', (e) => {
      state.categoryFilter = e.target.value;
      renderAgendaList();
    });
    els.agendaList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-agenda-id]');
      if (btn) selectAgenda(btn.dataset.agendaId);
    });

    // New / edit agenda
    $('new-agenda-btn').addEventListener('click', () => openAgendaModal('create', null));
    $('room-empty-new-btn').addEventListener('click', () => openAgendaModal('create', null));
    $('edit-agenda-btn').addEventListener('click', () => {
      const a = currentAgenda();
      if (a) openAgendaModal('edit', a);
    });
    $('next-round-btn').addEventListener('click', nextRound);

    // Details toggle persist
    $('agenda-details').addEventListener('toggle', (e) => { state.detailsOpen = e.target.open; });

    // Thread filters
    $('round-filter').addEventListener('change', (e) => {
      state.roundFilter = e.target.value;
      renderMessages();
    });
    $('author-filter').addEventListener('change', (e) => {
      state.authorFilter = e.target.value;
      renderMessages();
    });
    $('brief-copy-btn').addEventListener('click', copyBrief);

    // Messages area (모바일에서는 panel-room 전체가 스크롤 컨테이너)
    const onThreadScroll = () => {
      const el = activeScroller();
      if (!el) return;
      state.nearBottom = (el.scrollHeight - el.scrollTop - el.clientHeight) < 90;
    };
    els.messagesScroll.addEventListener('scroll', onThreadScroll, { passive: true });
    if (els.panelRoom) els.panelRoom.addEventListener('scroll', onThreadScroll, { passive: true });

    // 모바일 의견 작성 바 접기/펼치기
    if (els.composerOpenBtn) els.composerOpenBtn.addEventListener('click', () => setComposerOpen(true, { focus: true, scrollBottom: true }));
    if (els.composerCloseBtn) els.composerCloseBtn.addEventListener('click', () => setComposerOpen(false));
    $('ah-purpose').addEventListener('click', () => {
      const el = $('ah-purpose');
      if (el.classList.contains('can-expand')) el.classList.toggle('expanded');
    });
    els.messagesList.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-reply-id]');
      if (btn) setReply(btn.dataset.replyId);
    });

    // Composer
    els.messageForm.addEventListener('submit', handlePostMessage);
    els.messageContent.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        els.messageForm.requestSubmit();
      }
    });
    els.msgAuthor.addEventListener('change', () => {
      if (els.msgAuthor.value === 'User' && els.msgType.value === '의견') els.msgType.value = '사용자지시';
      if (els.msgAuthor.value !== 'User' && els.msgType.value === '사용자지시') els.msgType.value = '의견';
      renderComposerDynamic();
    });
    els.msgType.addEventListener('change', renderComposerDynamic);
    $('reply-cancel-btn').addEventListener('click', clearReply);

    // Consensus & export
    els.finalConsensus.addEventListener('input', () => { state.draft.consensus = true; });
    els.openIssues.addEventListener('input', () => { state.draft.issues = true; });
    $('save-consensus-btn').addEventListener('click', saveConsensus);
    $('copy-result-btn').addEventListener('click', copyResult);
    $('download-md-btn').addEventListener('click', () => downloadReport('md'));
    $('download-txt-btn').addEventListener('click', () => downloadReport('txt'));

    // Mobile tabs
    document.querySelectorAll('.mobile-tab').forEach((b) => {
      b.addEventListener('click', () => setMobileTab(b.dataset.tab));
    });

    // Modals: close buttons & backdrop
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => closeModal(b.dataset.close));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('mousedown', (e) => { if (e.target === bd) closeModal(bd.id); });
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeTopModal(); });

    // Agenda modal
    els.agendaForm.addEventListener('submit', (e) => { e.preventDefault(); saveAgenda(); });
    els.agendaSaveBtn.addEventListener('click', saveAgenda);
    els.agendaDeleteBtn.addEventListener('click', deleteAgenda);
    $('ref-type').addEventListener('change', updateRefRows);
    $('ref-add-btn').addEventListener('click', addUrlRef);
    $('ref-add-note-btn').addEventListener('click', addNoteRef);
    $('ref-add-file-btn').addEventListener('click', addFileRef);
    $('ref-draft-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ref-remove]');
      if (!btn) return;
      const idx = Number(btn.dataset.refRemove);
      if (!Number.isNaN(idx)) {
        state.refsDraft.splice(idx, 1);
        renderRefDraft();
      }
    });

    // Share modal
    $('share-include-code').addEventListener('change', (e) => {
      state.shareIncludeCode = e.target.checked;
      updateSharePreview();
    });
    $('share-copy-btn').addEventListener('click', copyShareLink);

    // Passcode modal
    $('passcode-change-submit').addEventListener('click', changePasscode);
    $('passcode-form').addEventListener('submit', (e) => { e.preventDefault(); changePasscode(); });

    // Visibility → immediate sync
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.code) refreshAll();
    });

    // 화면 폭 변경 시 업무 목적 접기 상태 재계산
    window.addEventListener('resize', () => { refreshPurposeClamp(); });
  }

  /* ============================== Init ============================== */
  async function init() {
    cacheEls();
    bindEvents();

    const urlCode = readUrlCode();
    if (urlCode) {
      setGateLoading(true);
      try {
        const ok = await rpc('rt_verify_code', { p_code: urlCode });
        if (ok === true) {
          await unlock(urlCode);
          return;
        }
        showGateError('초대 링크의 접근 코드가 올바르지 않습니다.');
        // 잘못된 코드를 주소에서 제거
        clearUrlCode();
      } catch (err) {
        showGateError('서버 연결에 실패했습니다. 비밀번호를 입력해 다시 시도해 주세요.');
      } finally {
        setGateLoading(false);
      }
      setTimeout(() => { try { els.passcodeInput.focus(); } catch (e) { /* ignore */ } }, 50);
      return;
    }

    // 저장된 세션 코드가 있으면 자동 입장 시도
    let saved = null;
    try { saved = sessionStorage.getItem('rt_code'); } catch (e) { /* ignore */ }
    if (saved) {
      setGateLoading(true);
      try {
        const ok = await rpc('rt_verify_code', { p_code: saved });
        if (ok === true) { await unlock(saved); return; }
      } catch (err) { /* fall through to gate */ }
      finally { setGateLoading(false); }
      try { sessionStorage.removeItem('rt_code'); } catch (e) { /* ignore */ }
    }
    setTimeout(() => { try { els.passcodeInput.focus(); } catch (e) { /* ignore */ } }, 50);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

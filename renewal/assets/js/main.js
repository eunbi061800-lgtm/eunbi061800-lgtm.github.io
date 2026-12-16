/* ============================================================
   DOORLIT renewal proposal — main.js (vanilla JS, no libraries)
   ============================================================ */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const fmt = (n) => Number(n).toLocaleString('ko-KR');

  /* ---------- header + mobile drawer ---------- */
  const header = $('#siteHeader');
  const menuBtn = $('#menuBtn');
  const drawer = $('#mobileDrawer');

  function onScrollHeader() {
    if (!header) return;
    header.classList.toggle('is-scrolled', window.scrollY > 20);
  }
  window.addEventListener('scroll', onScrollHeader, { passive: true });
  onScrollHeader();

  if (menuBtn && drawer) {
    const closeDrawer = () => {
      drawer.classList.remove('is-open');
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.setAttribute('aria-label', '메뉴 열기');
    };
    menuBtn.addEventListener('click', () => {
      const open = !drawer.classList.contains('is-open');
      drawer.classList.toggle('is-open', open);
      menuBtn.setAttribute('aria-expanded', String(open));
      menuBtn.setAttribute('aria-label', open ? '메뉴 닫기' : '메뉴 열기');
    });
    $$('a', drawer).forEach((a) => a.addEventListener('click', closeDrawer));
    document.addEventListener('click', (e) => {
      if (!drawer.classList.contains('is-open')) return;
      if (drawer.contains(e.target) || menuBtn.contains(e.target)) return;
      closeDrawer();
    });
  }

  /* ---------- reveal on scroll ---------- */
  const revealTargets = $$('.sec-head, .yellow-head, .stat-card, .price-card, .price-note, .calc, .tri-card, .ai-sim, .check-panel, .proof-card, .biz-card, .contact-copy, .contact-form, .pf-head, .geo-copy, .geo-form, .faq-item, .pf-page-cta');
  if ('IntersectionObserver' in window && revealTargets.length) {
    revealTargets.forEach((el) => el.classList.add('reveal'));
    const revealObs = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          revealObs.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
    revealTargets.forEach((el) => revealObs.observe(el));
  }

  /* ---------- yellow stats count-up ---------- */
  const numbersSection = $('#numbers');
  if (numbersSection && 'IntersectionObserver' in window) {
    const cards = $$('.stat-card', numbersSection);
    let statsDone = false;
    const easeOut = (t) => 1 - Math.pow(1 - t, 3);

    function runCount(card, duration = 1300) {
      const countEl = $('.count', card);
      if (card.hasAttribute('data-stamp')) {
        card.classList.add('counted');
        return;
      }
      if (!countEl) return;
      const target = Number(card.dataset.count || 0);
      const isComma = card.dataset.format === 'comma';
      const range = card.dataset.range;
      const start = performance.now();

      if (range) {
        const [from, to] = range.split(',').map(Number);
        function tick(now) {
          const p = Math.min(1, (now - start) / duration);
          const current = Math.round(from + (to - from) * easeOut(p));
          countEl.textContent = `${from}~${current}`;
          if (p < 1) requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
        return;
      }

      function tick(now) {
        const p = Math.min(1, (now - start) / duration);
        const current = Math.round(target * easeOut(p));
        countEl.textContent = isComma ? fmt(current) : String(current);
        if (p < 1) requestAnimationFrame(tick);
        else countEl.textContent = isComma ? fmt(target) : String(target);
      }
      requestAnimationFrame(tick);
    }

    const statsObs = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting && !statsDone) {
          statsDone = true;
          cards.forEach((card, i) => setTimeout(() => runCount(card), i * 130));
          statsObs.disconnect();
        }
      });
    }, { threshold: 0.28 });
    statsObs.observe(numbersSection);
  }

  /* ---------- portfolio scroll → dark transition ---------- */
  const pfStage = $('.pf-stage');
  if (pfStage) {
    const mqMobile = window.matchMedia('(max-width: 860px)');
    let pfTicking = false;

    function updatePfProgress() {
      pfTicking = false;
      if (mqMobile.matches) {
        pfStage.style.removeProperty('--p');
        pfStage.style.removeProperty('--d');
        pfStage.classList.add('is-dark');
        return;
      }
      const rect = pfStage.getBoundingClientRect();
      const total = pfStage.offsetHeight - window.innerHeight;
      if (total <= 0) return;
      const raw = (-rect.top) / total;
      const p = Math.max(0, Math.min(1, raw));
      const d = Math.min(1, p * 1.45);
      pfStage.style.setProperty('--p', p.toFixed(3));
      pfStage.style.setProperty('--d', d.toFixed(3));
      pfStage.classList.toggle('is-dark', d > 0.55);
    }

    function requestPfUpdate() {
      if (pfTicking) return;
      pfTicking = true;
      requestAnimationFrame(updatePfProgress);
    }

    window.addEventListener('scroll', requestPfUpdate, { passive: true });
    window.addEventListener('resize', requestPfUpdate);
    if (mqMobile.addEventListener) mqMobile.addEventListener('change', requestPfUpdate);
    updatePfProgress();
  }

  /* ---------- process steps ---------- */
  const stepBlocks = $$('.step-block');
  const stepBtns = $$('.step-nav [data-step-btn]');
  let activeStep = 0;
  let typeTimer = null;
  let demoTimers = [];

  const CODE_TOKENS = [
    [{ t: '// custom.js — 도어릿 자체 코딩', c: 'cm' }],
    [{ t: 'const ', c: 'kw' }, { t: 'cta', c: 'fn' }, { t: ' = document.querySelector(', c: 'pl' }, { t: "'.cta'", c: 'str' }, { t: ');', c: 'pl' }],
    [{ t: 'cta', c: 'fn' }, { t: '.addEventListener(', c: 'pl' }, { t: "'click'", c: 'str' }, { t: ', () => {', c: 'pl' }],
    [{ t: '  document.querySelector(', c: 'pl' }, { t: "'#contact'", c: 'str' }, { t: ')', c: 'pl' }],
    [{ t: '    .scrollIntoView({ behavior: ', c: 'pl' }, { t: "'smooth'", c: 'str' }, { t: ' });', c: 'pl' }],
    [{ t: '});', c: 'pl' }]
  ];

  function clearDemoTimers() {
    demoTimers.forEach((t) => clearTimeout(t));
    demoTimers = [];
  }

  function stopTyping() {
    if (typeTimer) {
      clearInterval(typeTimer);
      typeTimer = null;
    }
  }

  function startTyping() {
    const codeEl = $('#codeType');
    if (!codeEl) return;
    stopTyping();
    codeEl.innerHTML = '';
    const flat = [];
    CODE_TOKENS.forEach((line, li) => {
      line.forEach((tok) => {
        for (let i = 0; i < tok.t.length; i++) flat.push({ ch: tok.t[i], cls: tok.c || 'pl', spanKey: `${li}-${tok.t}-${flat.length}` });
      });
      flat.push({ ch: '\n', cls: 'pl', spanKey: `nl-${li}` });
    });

    let idx = 0;
    let currentKey = null;
    let currentSpan = null;

    typeTimer = setInterval(() => {
      if (idx >= flat.length) {
        stopTyping();
        runDevButtonDemo();
        return;
      }
      const item = flat[idx++];
      if (item.ch === '\n') {
        codeEl.appendChild(document.createTextNode('\n'));
        currentKey = null;
        currentSpan = null;
        return;
      }
      if (item.spanKey !== currentKey) {
        currentSpan = document.createElement('span');
        currentSpan.className = item.cls;
        codeEl.appendChild(currentSpan);
        currentKey = item.spanKey;
      }
      currentSpan.textContent += item.ch;
    }, 22);
  }

  function runDevButtonDemo() {
    const btn = $('#devBtn');
    const toast = $('#devToast');
    if (!btn || !toast) return;
    clearDemoTimers();
    btn.classList.remove('is-hovered', 'is-clicked');
    toast.classList.remove('show');
    demoTimers.push(setTimeout(() => btn.classList.add('is-hovered'), 350));
    demoTimers.push(setTimeout(() => {
      btn.classList.add('is-clicked');
      toast.classList.add('show');
    }, 900));
    demoTimers.push(setTimeout(() => {
      btn.classList.remove('is-hovered', 'is-clicked');
      toast.classList.remove('show');
    }, 2800));
  }

  const devBtn = $('#devBtn');
  if (devBtn) {
    devBtn.addEventListener('click', () => {
      const toast = $('#devToast');
      devBtn.classList.add('is-hovered', 'is-clicked');
      if (toast) toast.classList.add('show');
      clearDemoTimers();
      demoTimers.push(setTimeout(() => {
        devBtn.classList.remove('is-hovered', 'is-clicked');
        if (toast) toast.classList.remove('show');
      }, 1600));
    });
  }

  function setActiveStep(num) {
    if (activeStep === num) return;
    activeStep = num;
    stepBlocks.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.step) === num));
    stepBtns.forEach((b) => b.classList.toggle('is-active', Number(b.dataset.stepBtn) === num));
    if (num === 3) {
      startTyping();
    } else {
      stopTyping();
      clearDemoTimers();
      const btn = $('#devBtn');
      const toast = $('#devToast');
      if (btn) btn.classList.remove('is-hovered', 'is-clicked');
      if (toast) toast.classList.remove('show');
    }
  }

  if (stepBlocks.length) {
    // Initialize typing state for step 1
    if ('IntersectionObserver' in window) {
      const stepObs = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) setActiveStep(Number(entry.target.dataset.step));
        });
      }, { rootMargin: '-42% 0px -42% 0px', threshold: 0 });
      stepBlocks.forEach((b) => stepObs.observe(b));
    }
    stepBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const num = Number(btn.dataset.stepBtn);
        const target = $(`#step-${num}`);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setActiveStep(num);
        }
      });
    });
  }

  /* ---------- calculator ---------- */
  const PACKAGES = {
    mini: { name: '1섹션 랜딩', price: 30000, select: '1섹션 랜딩 (30,000원)' },
    onepage: { name: '원페이지 랜딩', price: 59000, select: '원페이지 랜딩 (59,000원)' },
    standard: { name: 'STANDARD 랜딩페이지', price: 99000, select: 'STANDARD 랜딩페이지 (99,000원)' },
    deluxe: { name: 'DELUXE 멀티페이지', price: 299000, select: 'DELUXE 멀티페이지 (299,000원)' },
    premium: { name: 'PREMIUM 풀기능', price: 649000, select: 'PREMIUM 풀기능 (649,000원)' }
  };
  const calcState = { pkg: 'standard', section: 0, popup: 0 };

  const calcPkgs = $$('.calc-pkg');
  const calcTotal = $('#calcTotal');
  const calcBreakdown = $('#calcBreakdown');
  const cOptions = $('#cOptions');
  const cTotal = $('#cTotal');
  const cPackage = $('#cPackage');
  const cMessage = $('#cMessage');

  function calcOptionsList() {
    const list = [];
    if (calcState.section === 20000) list.push({ label: '섹션 추가 1개', price: 20000 });
    if (calcState.section === 35000) list.push({ label: '섹션 추가 2개', price: 35000 });
    if (calcState.popup) list.push({ label: '팝업 추가', price: 20000 });
    return list;
  }

  function calcTotalPrice() {
    return PACKAGES[calcState.pkg].price + calcState.section + calcState.popup;
  }

  function renderCalc() {
    const pkg = PACKAGES[calcState.pkg];
    const options = calcOptionsList();
    const total = calcTotalPrice();

    calcPkgs.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.pkg === calcState.pkg)));

    if (calcTotal) calcTotal.textContent = fmt(total);

    if (calcBreakdown) {
      let html = `<li><span>${pkg.name}</span><b>${fmt(pkg.price)}원</b></li>`;
      options.forEach((o) => {
        html += `<li class="is-option"><span>${o.label}</span><b>+${fmt(o.price)}원</b></li>`;
      });
      calcBreakdown.innerHTML = html;
    }

    if (cOptions) {
      cOptions.textContent = options.length ? options.map((o) => `${o.label} (+${fmt(o.price)}원)`).join(' · ') : '선택 없음';
    }
    if (cTotal) cTotal.textContent = `${fmt(total)}원`;
  }

  calcPkgs.forEach((btn) => {
    btn.addEventListener('click', () => {
      calcState.pkg = btn.dataset.pkg;
      renderCalc();
    });
  });

  $$('input[name="addSection"]').forEach((input) => {
    input.addEventListener('change', () => {
      calcState.section = Number(input.value || 0);
      renderCalc();
    });
  });
  const popupInput = $('#addPopup');
  if (popupInput) {
    popupInput.addEventListener('change', () => {
      calcState.popup = popupInput.checked ? 20000 : 0;
      renderCalc();
    });
  }

  $$('[data-pick-pkg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      calcState.pkg = btn.dataset.pickPkg;
      renderCalc();
      const calc = $('#calc');
      if (calc) {
        calc.scrollIntoView({ behavior: 'smooth', block: 'center' });
        calc.style.transition = 'box-shadow .3s';
        calc.style.boxShadow = '0 0 0 4px var(--yellow), var(--shadow-md)';
        setTimeout(() => { calc.style.boxShadow = ''; }, 1400);
      }
    });
  });

  function buildQuoteBlock() {
    const pkg = PACKAGES[calcState.pkg];
    const options = calcOptionsList().map((o) => `${o.label} (+${fmt(o.price)}원)`).join(', ') || '없음';
    return `[계산기 견적]\n· 패키지: ${pkg.name} (${fmt(pkg.price)}원)\n· 옵션: ${options}\n· 예상 합계: ${fmt(calcTotalPrice())}원`;
  }

  const calcApply = $('#calcApply');
  if (calcApply) {
    calcApply.addEventListener('click', () => {
      renderCalc();
      if (cPackage) cPackage.value = PACKAGES[calcState.pkg].select;
      if (cMessage) {
        const block = buildQuoteBlock();
        const existing = cMessage.value;
        if (existing.includes('[계산기 견적]')) {
          cMessage.value = existing.replace(/\[계산기 견적\][\s\S]*?(?=\n\n|$)/, block);
        } else {
          cMessage.value = existing.trim() ? `${block}\n\n${existing.trim()}` : block;
        }
      }
      const contactForm = $('#contactForm');
      const contact = $('#contact');
      if (contact) contact.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (contactForm) {
        contactForm.classList.add('is-flash');
        setTimeout(() => contactForm.classList.remove('is-flash'), 1700);
      }
      const nameInput = $('#cName');
      if (nameInput) setTimeout(() => nameInput.focus({ preventScroll: true }), 700);
      updateQuotePreview();
    });
  }

  function updateQuotePreview() {
    if (!cPackage) return;
    const val = cPackage.value;
    // Keep the quote preview in sync when the user changes the select manually
    const matchPkg = Object.keys(PACKAGES).find((k) => PACKAGES[k].select === val);
    if (matchPkg) {
      calcState.pkg = matchPkg;
      if (cTotal) cTotal.textContent = `${fmt(calcTotalPrice())}원`;
    }
  }
  if (cPackage) cPackage.addEventListener('change', updateQuotePreview);

  renderCalc();

  /* ---------- modals ---------- */
  let lastFocus = null;

  function openModal(modal) {
    if (!modal) return;
    lastFocus = document.activeElement;
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add('is-open'));
    document.body.style.overflow = 'hidden';
    const closeBtn = $('[data-close-modal]', modal) || $('.modal-close', modal);
    if (closeBtn) setTimeout(() => closeBtn.focus(), 60);
  }

  function closeModal(modal) {
    if (!modal) return;
    modal.classList.remove('is-open');
    document.body.style.overflow = '';
    setTimeout(() => { modal.hidden = true; }, 240);
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  $$('.modal').forEach((modal) => {
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modal);
    });
    $$('[data-close-modal]', modal).forEach((btn) => btn.addEventListener('click', () => closeModal(modal)));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const open = $('.modal.is-open');
      if (open) closeModal(open);
    }
  });

  /* ---------- GEO free check form ---------- */
  const geoForm = $('#geoForm');
  if (geoForm) {
    const urlField = $('#geoUrlField');
    const contactField = $('#geoContactField');
    const urlInput = $('#geoUrl');
    const contactInput = $('#geoContact');

    const setErr = (field, on) => field.classList.toggle('has-error', on);
    const validUrl = (v) => /^https?:\/\/[^\s.]+\.[^\s]{2,}/i.test(v.trim());

    urlInput.addEventListener('input', () => setErr(urlField, false));
    contactInput.addEventListener('input', () => setErr(contactField, false));

    geoForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const okUrl = validUrl(urlInput.value);
      const okContact = contactInput.value.trim().length > 1;
      setErr(urlField, !okUrl);
      setErr(contactField, !okContact);
      if (!okUrl || !okContact) {
        (!okUrl ? urlInput : contactInput).focus();
        return;
      }
      const summary = $('#geoSummary');
      if (summary) {
        summary.innerHTML = `
          <li><span>홈페이지 URL</span><b>${escapeHtml(urlInput.value.trim())}</b></li>
          <li><span>연락처</span><b>${escapeHtml(contactInput.value.trim())}</b></li>
          <li><span>점검 항목</span><b>robots.txt · 사이트맵 · 메타태그 · 구조화 데이터</b></li>`;
      }
      openModal($('#geoModal'));
      geoForm.reset();
    });
  }

  /* ---------- contact form ---------- */
  const contactForm = $('#contactForm');
  if (contactForm) {
    const fields = {
      name: $('#cName'),
      contact: $('#cContact'),
      message: $('#cMessage'),
      agree: $('#cAgree')
    };
    const wrappers = {
      name: $('[data-field="name"]', contactForm),
      contact: $('[data-field="contact"]', contactForm),
      message: $('[data-field="message"]', contactForm)
    };
    const agreeErr = $('#agreeErr');
    let contactReceiptText = '';

    Object.keys(fields).forEach((key) => {
      const el = fields[key];
      if (!el) return;
      el.addEventListener('input', () => {
        if (wrappers[key]) wrappers[key].classList.remove('has-error');
        if (key === 'agree' && agreeErr) agreeErr.classList.remove('show');
      });
      el.addEventListener('change', () => {
        if (key === 'agree' && agreeErr && el.checked) agreeErr.classList.remove('show');
      });
    });

    contactForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const okName = fields.name.value.trim().length > 0;
      const okContact = fields.contact.value.trim().length > 1;
      const okMsg = fields.message.value.trim().length > 0;
      const okAgree = fields.agree.checked;

      wrappers.name.classList.toggle('has-error', !okName);
      wrappers.contact.classList.toggle('has-error', !okContact);
      wrappers.message.classList.toggle('has-error', !okMsg);
      if (agreeErr) agreeErr.classList.toggle('show', !okAgree);
      if (fields.name) fields.name.setAttribute('aria-invalid', String(!okName));
      if (fields.contact) fields.contact.setAttribute('aria-invalid', String(!okContact));
      if (fields.message) fields.message.setAttribute('aria-invalid', String(!okMsg));

      if (!okName || !okContact || !okMsg || !okAgree) {
        const first = !okName ? fields.name : !okContact ? fields.contact : !okMsg ? fields.message : fields.agree;
        if (first) first.focus();
        return;
      }

      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const receipt = `DL-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${String(Math.floor(1000 + Math.random() * 9000))}`;
      const pkgVal = cPackage ? cPackage.value : '상담 후 결정';
      const optVal = cOptions ? cOptions.textContent : '선택 없음';
      const totalVal = cTotal ? cTotal.textContent : '-';

      const rows = [
        ['접수번호', receipt],
        ['이름 / 상호', fields.name.value.trim()],
        ['연락처', fields.contact.value.trim()],
        ['업종', ($('#cIndustry') && $('#cIndustry').value.trim()) || '미입력'],
        ['패키지', pkgVal],
        ['추가 옵션', optVal],
        ['예상 견적', totalVal],
        ['문의 내용', fields.message.value.trim()]
      ];
      const summary = $('#contactSummary');
      if (summary) {
        summary.innerHTML = rows.map(([k, v]) => `<li><span>${k}</span><b>${escapeHtml(String(v)).replace(/\n/g, '<br>')}</b></li>`).join('');
      }
      contactReceiptText = rows.map(([k, v]) => `${k}: ${v}`).join('\n');
      openModal($('#contactModal'));
      contactForm.reset();
      if (cPackage) cPackage.value = PACKAGES[calcState.pkg] ? PACKAGES[calcState.pkg].select : '상담 후 결정';
      if (cMessage) cMessage.value = '';
      Object.values(wrappers).forEach((w) => w && w.classList.remove('has-error'));
    });

    const copyBtn = $('#copyContact');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(contactReceiptText);
          copyBtn.textContent = '복사 완료';
        } catch (err) {
          copyBtn.textContent = '복사할 수 없음';
        }
        setTimeout(() => { copyBtn.textContent = '내용 복사'; }, 1600);
      });
    }
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
})();

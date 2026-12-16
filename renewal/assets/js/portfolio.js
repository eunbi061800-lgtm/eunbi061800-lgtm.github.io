/* ============================================================
   DOORLIT renewal proposal — portfolio.js
   Upcategory filter tabs + preview modal for new samples
   ============================================================ */
(function () {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const tabs = $$('.pf-tab');
  const items = $$('#pfGrid .pf-item');
  const countEl = $('#pfCount');

  const CATEGORY_NAMES = {
    all: '전체',
    beauty: '뷰티·살롱',
    fnb: 'F&B·프랜차이즈',
    pro: '전문직·병의원',
    life: '부동산·숙박·생활'
  };

  function updateCount(filter) {
    const visible = items.filter((it) => !it.hidden);
    const live = visible.filter((it) => it.dataset.type === 'live').length;
    const soon = visible.filter((it) => it.dataset.type === 'soon').length;
    if (countEl) {
      countEl.textContent = `${CATEGORY_NAMES[filter] || '전체'} ${visible.length}종 · 라이브 ${live}종 + 제작 예정 ${soon}종`;
    }
  }

  function applyFilter(filter) {
    const valid = filter === 'all' || items.some((it) => it.dataset.cat === filter);
    const target = valid ? filter : 'all';
    tabs.forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.filter === target)));
    items.forEach((it) => {
      const show = target === 'all' || it.dataset.cat === target;
      it.hidden = !show;
      if (show) {
        it.classList.remove('is-in');
        // retrigger a small reveal
        requestAnimationFrame(() => it.classList.add('is-in'));
      }
    });
    updateCount(target);
  }

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => applyFilter(tab.dataset.filter));
  });

  // Initial reveal animation for cards
  items.forEach((it, i) => {
    it.classList.add('reveal');
    setTimeout(() => it.classList.add('is-in'), 40 + (i % 6) * 55);
  });

  // Count on load
  updateCount('all');

  /* ---------- preview modal (new samples not yet deployed) ---------- */
  const PREVIEWS = {
    'hair-salon': {
      title: '살롱 드 무드 · 헤어살롱 (SAMPLE)',
      img: 'assets/img/previews/mockup-hair-salon.jpg',
      alt: '살롱 드 무드 헤어살롱 홈페이지 샘플 목업',
      desc: '한남동 예약제 프리미엄 헤어살롱 샘플입니다. STANDARD 99,000원 기준 5섹션 구성으로 시술 정찰가 메뉴 탭, 디자이너 소개, 시술 전후 갤러리, 예약 폼을 담았습니다. 실제 라이브 페이지는 doorlit.kr에 곧 공개됩니다.',
      tags: ['SAMPLE', 'STANDARD · 99,000원 기준', '5섹션', '시술 메뉴·정찰가 탭', '예약 폼·모달']
    },
    'franchise': {
      title: '솥담 (SOOTDAM) · 프랜차이즈 본사 (SAMPLE)',
      img: 'assets/img/previews/mockup-franchise.jpg',
      alt: '솥담 프랜차이즈 본사 홈페이지 샘플 목업',
      desc: '프리미엄 한식 솥밥 프랜차이즈 본사 샘플입니다. PREMIUM 649,000원 기준 최대 10페이지·총 50섹션 구성으로 브랜드·메뉴·매장·창업 수익성 계산기·본사 지원·개설 절차·성공 사례·가맹 상담까지 담았습니다. 실제 라이브 페이지는 doorlit.kr에 곧 공개됩니다.',
      tags: ['SAMPLE', 'PREMIUM · 649,000원 기준', '10페이지 · 50섹션', '수익성 계산기', '가맹 상담 폼']
    }
  };

  const previewModal = $('#previewModal');
  let lastFocus = null;

  function openPreview(key) {
    const data = PREVIEWS[key];
    if (!data || !previewModal) return;
    lastFocus = document.activeElement;
    $('#previewTitle').textContent = data.title;
    const img = $('#previewImg');
    img.src = data.img;
    img.alt = data.alt;
    $('#previewDesc').textContent = data.desc;
    $('#previewTags').innerHTML = data.tags.map((t) => `<span>${t}</span>`).join('');
    previewModal.hidden = false;
    requestAnimationFrame(() => previewModal.classList.add('is-open'));
    document.body.style.overflow = 'hidden';
    const closeBtn = $('.modal-close', previewModal);
    if (closeBtn) setTimeout(() => closeBtn.focus(), 60);
  }

  function closePreview() {
    if (!previewModal) return;
    previewModal.classList.remove('is-open');
    document.body.style.overflow = '';
    setTimeout(() => { previewModal.hidden = true; }, 240);
    if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  }

  if (previewModal) {
    $$('[data-preview]').forEach((btn) => {
      btn.addEventListener('click', () => openPreview(btn.dataset.preview));
    });
    previewModal.addEventListener('click', (e) => {
      if (e.target === previewModal) closePreview();
    });
    $$('[data-close-modal]', previewModal).forEach((btn) => btn.addEventListener('click', closePreview));
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && previewModal.classList.contains('is-open')) closePreview();
    });
  }

  // Deep-link: portfolio.html?preview=hair-salon
  try {
    const key = new URLSearchParams(window.location.search).get('preview');
    if (key && PREVIEWS[key]) {
      setTimeout(() => openPreview(key), 250);
    }
  } catch (err) { /* noop */ }
})();

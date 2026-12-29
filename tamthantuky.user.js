// ==UserScript==
// @name         Medinet - Điền nhanh Tiền sử & Đánh giá tâm thần (trẻ dưới 18)
// @namespace    robin.medinet.autofill
// @version      1.1
// @description  Nút điền nhanh theo từng trang, tự ẩn/hiện theo link và theo tab đang mở
// @match        https://quanlyskcd.medinet.org.vn/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  /* ---------- Tiện ích ---------- */
  const norm = s => (s || '').normalize('NFC').replace(/\s+/g, ' ').replace(/[.:;]+$/, '').trim().toLowerCase();
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const isVisible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  // Nhãn của 1 nút radio (DevExtreme: chữ nằm trong chính nút hoặc trong dòng list chứa nút)
  function labelOf(radio) {
    let t = norm(radio.textContent);
    if (t) return t;
    const item = radio.closest('.dx-list-item, .dx-item');
    if (item) t = norm(item.textContent);
    if (t) return t;
    return norm(radio.parentElement ? radio.parentElement.textContent : '');
  }

  const allRadios = () => Array.from(document.querySelectorAll('.dx-radiobutton')).filter(isVisible);
  const byLabel = (label) => allRadios().filter(r => labelOf(r) === norm(label));

  async function clickRadios(list) {
    let n = 0;
    for (const r of list) {
      if (r.getAttribute('aria-checked') === 'true') continue;
      const icon = r.querySelector('.dx-radiobutton-icon') || r;
      icon.click();
      n++;
      await sleep(40);
    }
    return n;
  }

  /* ---------- Thông báo nhỏ ---------- */
  function toast(msg) {
    let t = document.getElementById('amf-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'amf-toast';
      t.style.cssText = 'position:fixed;right:150px;top:45%;z-index:2147483647;background:#222;color:#fff;padding:8px 12px;border-radius:6px;font:13px Arial;opacity:0;transition:opacity .2s;pointer-events:none';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = '1';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.opacity = '0'), 2500);
  }

  /* ---------- Hành động ---------- */
  async function fillTienSu(label) {
    const n1 = await clickRadios(byLabel(label));
    await sleep(150);
    const n2 = await clickRadios(byLabel('bình thường'));
    toast(`"${label}": ${n1} ô • "Bình thường": ${n2} ô`);
    if (!n1 && !n2) debugLabels();
  }

  async function fillKhongTangDong() {
    const n = await clickRadios(byLabel('không có'));
    toast(`"Không có": ${n} ô`);
    if (!n) debugLabels();
  }

  async function fillKhongTuKy() {
    const A = byLabel('hoàn toàn đồng ý');          // câu 1..10 theo thứ tự
    const B = byLabel('hoàn toàn không đồng ý');
    if (A.length !== 10 || B.length !== 10) {
      toast(`Không đủ 10 dòng (đồng ý: ${A.length}, không đồng ý: ${B.length})`);
      debugLabels();
      return;
    }
    const DONG_Y = [2, 3, 4, 6, 8, 9];              // các câu còn lại (1, 5, 7, 10) là "Hoàn toàn không đồng ý"
    const targets = [];
    for (let q = 1; q <= 10; q++) targets.push(DONG_Y.includes(q) ? A[q - 1] : B[q - 1]);
    const n = await clickRadios(targets);
    toast(`Phổ tự kỷ: đã điền ${n} dòng`);
  }

  function debugLabels() {
    const set = new Set(allRadios().map(labelOf));
    console.log('[AutoFill] Các nhãn radio đang thấy:', Array.from(set));
  }

  /* ---------- Định nghĩa nút theo trang ---------- */
  const BUTTONS = {
    tiensu: [
      { text: 'ĐÃ TIÊM TẤT CẢ', run: () => fillTienSu('đã tiêm'), show: () => true },
      { text: 'KHÔNG NHỚ', run: () => fillTienSu('không nhớ rõ'), show: () => true },
    ],
    tamthan: [
      { text: 'KHÔNG TĂNG ĐỘNG', run: fillKhongTangDong, show: () => byLabel('không có').length > 0 },
      { text: 'KHÔNG TỰ KỶ', run: fillKhongTuKy, show: () => byLabel('hoàn toàn đồng ý').length > 0 },
    ],
  };

  function pageKey() {
    const u = location.href.toLowerCase();
    if (u.includes('kskd18_tthc_tiensu')) return 'tiensu';
    if (u.includes('kskd18_tab_danhgiatamthan')) return 'tamthan';
    return null;
  }

  /* ---------- Giao diện ---------- */
  const panel = document.createElement('div');
  panel.id = 'amf-panel';
  panel.style.cssText = 'position:fixed;right:0;top:40%;z-index:2147483646;display:none;font:13px Arial;align-items:flex-start';

  const toggle = document.createElement('div');
  toggle.style.cssText = 'background:#1565c0;color:#fff;padding:8px 6px;cursor:pointer;border-radius:6px 0 0 6px;writing-mode:vertical-rl;user-select:none;font-weight:bold';
  const body = document.createElement('div');
  body.style.cssText = 'background:#fff;border:2px solid #1565c0;border-right:none;padding:8px;display:flex;flex-direction:column;gap:6px;border-radius:6px 0 0 6px';
  panel.append(toggle, body);

  let collapsed = false;
  function applyCollapse() {
    body.style.display = collapsed ? 'none' : 'flex';
    toggle.textContent = collapsed ? 'Hiện' : 'Ẩn';
  }
  toggle.onclick = () => { collapsed = !collapsed; applyCollapse(); };
  applyCollapse();
  document.body.appendChild(panel);

  const btnEls = []; // {def, el, page}
  Object.entries(BUTTONS).forEach(([page, defs]) => {
    defs.forEach(def => {
      const el = document.createElement('button');
      el.textContent = def.text;
      el.style.cssText = 'background:#2e7d32;color:#fff;border:0;border-radius:4px;padding:8px 10px;cursor:pointer;font-weight:bold;white-space:nowrap';
      el.onclick = () => def.run();
      body.appendChild(el);
      btnEls.push({ def, el, page });
    });
  });

  /* ---------- Theo dõi link / thay đổi trang ---------- */
  function refresh() {
    const key = pageKey();
    panel.style.display = key ? 'flex' : 'none';
    if (!key) return;
    btnEls.forEach(({ def, el, page }) => {
      el.style.display = page === key && def.show() ? '' : 'none';
    });
  }

  let timer;
  const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 200); };
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
  let lastUrl = location.href;
  setInterval(() => {
    if (location.href !== lastUrl) { lastUrl = location.href; schedule(); }
  }, 500);
  refresh();
})();

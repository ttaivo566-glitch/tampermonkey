// ==UserScript==
// @name         KSK trẻ dưới 6 tuổi - Nút BÌNH THƯỜNG
// @namespace    medinet.ksk.treemduoi6
// @version      1.1
// @match        https://quanlyskcd.medinet.org.vn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // pick(label, rowIndex) trả về true nếu cần chọn ô đó
  const PAGES = {
    KSK_TreEmDuoi6Tuoi_TinhThanVanDong_MC: {
      byRow: true,
      pick: (label, row) => label === (row < 2 ? 'có' : 'không'),
    },
    KSK_TreEmDuoi6_TiemChung_MC: {
      byRow: true,
      pick: (label) => label === 'có',
    },
    KSK_TreEmDuoi6_KhamLamSang_MC: {
      byRow: false,
      // startsWith để nhận cả "Bình thường (không nhạt)"
      pick: (label) => label.startsWith('bình thường') || ['không', 'hồng hào'].includes(label),
    },
  };

  const HIDE_KEY = 'ksk6_hide_btn';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
  const pageKey = () => {
    const m = location.pathname.match(/\/viewer\/([^/]+)\/?$/);
    return location.pathname.includes('/ksk_treemduoi6/') && m && PAGES[m[1]] ? m[1] : null;
  };
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';

  // Nhãn có thể nằm trong radio hoặc ở thẻ kế bên
  function labelOf(radio) {
    return norm(radio.textContent) ||
      norm(radio.nextElementSibling && radio.nextElementSibling.textContent) ||
      norm(radio.parentElement && radio.parentElement.textContent);
  }

  function targets(cfg) {
    const radios = [...document.querySelectorAll('.dx-radiobutton')].filter(visible);
    const rows = [];
    if (cfg.byRow) {
      radios.forEach((r) => {
        const tr = r.closest('tr');
        if (tr && ['có', 'không'].includes(labelOf(r)) && !rows.includes(tr)) rows.push(tr);
      });
    }
    return radios.filter((r) => {
      const row = cfg.byRow ? rows.indexOf(r.closest('tr')) : 0;
      return row >= 0 && cfg.pick(labelOf(r), row);
    });
  }

  function fireClick(el) {
    const target = el.querySelector('.dx-radiobutton-icon') || el;
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((type) => {
      const Ev = type.startsWith('pointer') ? PointerEvent : MouseEvent;
      target.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, view: window, button: 0 }));
    });
  }

  let running = false;

  async function fill() {
    const key = pageKey();
    if (!key || running) return;
    running = true;
    main.disabled = true;
    const cfg = PAGES[key];
    const total = targets(cfg).length;

    // Tích đồng loạt; nếu bảng vẽ lại làm sót ô thì tích bù (tối đa 5 lượt)
    for (let pass = 0; pass < 5 && pageKey() === key; pass++) {
      const left = targets(cfg).filter((e) => !e.classList.contains('dx-radiobutton-checked'));
      if (!left.length) break;
      left.forEach(fireClick);
      await sleep(150);
    }

    if (pageKey() === key) {
      const done = targets(cfg).filter((e) => e.classList.contains('dx-radiobutton-checked')).length;
      main.textContent = total ? `Đã chọn ${done}/${total}` : 'Chưa thấy ô nào';
      await sleep(1500);
    }
    main.textContent = 'BÌNH THƯỜNG';
    main.disabled = false;
    running = false;
  }

  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:10px;top:50%;transform:translateY(-50%);z-index:999999;display:none;flex-direction:column;align-items:flex-end;gap:6px;';
  const main = document.createElement('button');
  const toggle = document.createElement('button');
  main.type = toggle.type = 'button';
  main.textContent = 'BÌNH THƯỜNG';
  main.style.cssText = 'background:#16a34a;color:#fff;border:0;border-radius:8px;padding:12px 16px;font-weight:700;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3);';
  toggle.style.cssText = 'background:#4b5563;color:#fff;border:0;border-radius:6px;padding:4px 10px;font-size:12px;cursor:pointer;opacity:.85;';
  box.append(main, toggle);
  document.body.appendChild(box);

  let hidden = localStorage.getItem(HIDE_KEY) === '1';
  function render() {
    main.style.display = hidden ? 'none' : '';
    toggle.textContent = hidden ? '◀ Hiện' : 'Ẩn ▶';
  }
  toggle.onclick = () => {
    hidden = !hidden;
    localStorage.setItem(HIDE_KEY, hidden ? '1' : '0');
    render();
  };
  main.onclick = fill;
  render();

  // SPA đổi link không tải lại trang nên kiểm tra URL liên tục
  setInterval(() => {
    box.style.display = pageKey() ? 'flex' : 'none';
  }, 200);
})();

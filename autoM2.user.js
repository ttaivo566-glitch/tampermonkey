// ==UserScript==
// @name         KSKD18 - Khám lâm sàng bình thường
// @namespace    medinet.kskd18
// @version      1.0
// @description  Nút "KHÁM LÂM SÀNG BÌNH THƯỜNG": tự tick "Chưa phát hiện bất thường", chọn "Loại I", điền thị lực & thính lực
// @match        https://quanlyskcd.medinet.org.vn/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  // ====== CẤU HÌNH ======
  const URL_REGEX = /\/dynamicform\/viewer\/KSKD18_ThongTinKham/i;
  const BOX_ID = 'tm-ktbt-box';
  const LS_KEY = 'tm_ktbt_collapsed';

  // Giá trị cần điền (nhãn viết thường, so khớp chính xác)
  const SO_NGUYEN = [
    // [nhãn, thứ tự lần xuất hiện (0 = lần đầu = "Không kính"), giá trị]
    ['mắt phải (.../10)', 0, '10'],
    ['mắt trái (.../10)', 0, '10'],
  ];
  const TAI = [
    ['tai trái (nói thường)', '5'],
    ['tai phải (nói thường)', '5'],
    ['tai trái (nói thầm)', '0,5'],
    ['tai phải (nói thầm)', '0,5'],
  ];
  const TEXT_CHECKBOX = ['chưa phát hiện bất thường', 'chưa ghi nhận bất thường'];
  const TEXT_RADIO = 'loại i';

  // ====== TIỆN ÍCH ======
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function fireClick(el) {
    const opts = { bubbles: true, cancelable: true, view: window, buttons: 1 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((t) => {
      const Ev = t.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Ev(t, opts));
    });
  }

  // Tìm phần tử "lá" sâu nhất có text khớp
  function findLabels(texts) {
    const arr = Array.isArray(texts) ? texts : [texts];
    const out = [];
    document.querySelectorAll('body *').forEach((el) => {
      if (el.closest('#' + BOX_ID)) return;
      if (['SCRIPT', 'STYLE', 'INPUT'].includes(el.tagName)) return;
      const t = norm(el.textContent);
      if (!arr.includes(t)) return;
      // bỏ qua nếu con của nó cũng khớp (lấy phần tử sâu nhất)
      for (const c of el.children) {
        if (arr.includes(norm(c.textContent))) return;
      }
      if (isVisible(el)) out.push(el);
    });
    return out;
  }

  // Tìm phần tử gần nhất nằm bên dưới nhãn, cùng cột
  function nearestBelow(label, candidates) {
    const lr = label.getBoundingClientRect();
    let best = null, bestD = Infinity;
    candidates.forEach((c) => {
      const cr = c.getBoundingClientRect();
      if (Math.abs(cr.left - lr.left) > 40) return;
      const dy = cr.top - lr.top;
      if (dy < -2) return;
      if (dy < bestD) { bestD = dy; best = c; }
    });
    return best;
  }

  function setInputValue(input, value) {
    if (!input) return false;
    if (input.value === value) return true;
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
    input.blur();
    return true;
  }

  function getTextInputs() {
    return Array.from(document.querySelectorAll('input.dx-texteditor-input:not([type=hidden])')).filter(isVisible);
  }

  // ====== CÁC BƯỚC ĐIỀN ======
  function fillNumbers() {
    let n = 0;
    const inputs = getTextInputs();

    // Thị lực KHÔNG KÍNH (lần xuất hiện đầu tiên của nhãn)
    SO_NGUYEN.forEach(([label, idx, val], i) => {
      const labels = findLabels(label);
      let input = labels[idx] ? nearestBelow(labels[idx], inputs) : null;
      if (!input) input = document.querySelector('input.dx-texteditor-input[tabindex="' + (31 + i) + '"]');
      if (setInputValue(input, val)) n++;
    });

    // Thính lực
    TAI.forEach(([label, val]) => {
      const l = findLabels(label)[0];
      const input = l ? nearestBelow(l, inputs) : null;
      if (setInputValue(input, val)) n++;
    });
    return n;
  }

  function tickNoAbnormal() {
    let n = 0;
    const boxes = Array.from(document.querySelectorAll('.dx-checkbox')).filter(isVisible);
    findLabels(TEXT_CHECKBOX).forEach((l) => {
      const cb = l.closest('.dx-checkbox') || nearestBelow(l, boxes);
      if (!cb) return;
      if (cb.classList.contains('dx-checkbox-checked')) return;
      const icon = cb.querySelector('.dx-checkbox-icon') || cb;
      fireClick(icon);
      n++;
    });
    return n;
  }

  function pickLoaiI() {
    let n = 0;
    const icons = Array.from(document.querySelectorAll('.dx-radiobutton-icon')).filter(isVisible);
    const labels = findLabels(['loại i']);
    const used = new Set();
    labels.forEach((l) => {
      const lr = l.getBoundingClientRect();
      const cy = lr.top + lr.height / 2;
      let best = null, bestD = Infinity;
      icons.forEach((ic) => {
        if (used.has(ic)) return;
        const r = ic.getBoundingClientRect();
        if (Math.abs(r.top + r.height / 2 - cy) > 14) return; // cùng hàng
        const dx = lr.left - r.right;                          // icon nằm bên trái nhãn
        if (dx < -6) return;
        if (dx < bestD) { bestD = dx; best = ic; }
      });
      if (!best) return;
      used.add(best);
      const rb = best.closest('.dx-radiobutton');
      const checked = (rb && rb.classList.contains('dx-radiobutton-checked')) ||
        best.classList.contains('dx-radiobutton-icon-checked');
      if (checked) return;
      fireClick(best);
      n++;
    });
    console.log('[KTBT] nhãn "Loại I":', labels.length, '| icon radio:', icons.length, '| đã bấm:', n);
    return n;
  }

  async function runAll(btn) {
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'ĐANG ĐIỀN...';
    try {
      const a = fillNumbers();
      await sleep(200);
      const b = tickNoAbnormal();
      await sleep(200);
      const c = pickLoaiI();
      await sleep(400);
      // Chạy lại 1 lần để bắt những ô bị render lại
      tickNoAbnormal();
      pickLoaiI();
      toast('Đã điền: ' + a + ' ô số, ' + b + ' ô bình thường, ' + c + ' ô Loại I');
    } catch (e) {
      console.error('[KTBT]', e);
      toast('Lỗi: ' + e.message);
    }
    btn.textContent = old;
    btn.disabled = false;
  }

  // ====== GIAO DIỆN ======
  function toast(msg) {
    let t = document.getElementById('tm-ktbt-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'tm-ktbt-toast';
      t.style.cssText = 'position:fixed;right:12px;top:calc(50% + 70px);z-index:2147483647;background:#222;color:#fff;padding:8px 12px;border-radius:8px;font:12px Arial;box-shadow:0 2px 8px rgba(0,0,0,.4);max-width:260px;';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(t._h);
    t._h = setTimeout(() => (t.style.display = 'none'), 3500);
  }

  function createBox() {
    if (document.getElementById(BOX_ID) || !document.body) return;

    const box = document.createElement('div');
    box.id = BOX_ID;
    box.style.cssText = 'position:fixed;right:0;top:50%;transform:translateY(-50%);z-index:2147483646;display:flex;align-items:stretch;font-family:Arial,sans-serif;';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.style.cssText = 'width:22px;border:none;border-radius:8px 0 0 8px;background:#555;color:#fff;cursor:pointer;font-size:12px;padding:0;';

    const main = document.createElement('button');
    main.type = 'button';
    main.textContent = 'KHÁM LÂM SÀNG BÌNH THƯỜNG';
    main.style.cssText = 'border:none;background:#1e88e5;color:#fff;font-weight:bold;font-size:12px;padding:10px 12px;cursor:pointer;width:110px;line-height:1.3;box-shadow:-2px 2px 8px rgba(0,0,0,.35);';
    main.onmouseenter = () => (main.style.background = '#1565c0');
    main.onmouseleave = () => (main.style.background = '#1e88e5');
    main.addEventListener('click', () => runAll(main));

    let collapsed = false;
    try { collapsed = localStorage.getItem(LS_KEY) === '1'; } catch (e) {}

    function apply() {
      main.style.display = collapsed ? 'none' : 'block';
      toggle.textContent = collapsed ? '◀' : '▶';
      toggle.title = collapsed ? 'Hiện nút' : 'Ẩn nút';
      toggle.style.borderRadius = collapsed ? '8px 0 0 8px' : '8px 0 0 8px';
    }
    toggle.addEventListener('click', () => {
      collapsed = !collapsed;
      try { localStorage.setItem(LS_KEY, collapsed ? '1' : '0'); } catch (e) {}
      apply();
    });
    apply();

    box.appendChild(toggle);
    box.appendChild(main);
    document.body.appendChild(box);
  }

  function removeBox() {
    const b = document.getElementById(BOX_ID);
    if (b) b.remove();
    const t = document.getElementById('tm-ktbt-toast');
    if (t) t.remove();
  }

  // ====== THEO DÕI ĐỔI LINK (SPA) ======
  function check() {
    if (URL_REGEX.test(location.href)) createBox();
    else removeBox();
  }

  ['pushState', 'replaceState'].forEach((fn) => {
    const orig = history[fn];
    history[fn] = function () {
      const r = orig.apply(this, arguments);
      setTimeout(check, 50);
      return r;
    };
  });
  window.addEventListener('popstate', check);
  window.addEventListener('hashchange', check);
  setInterval(check, 500); // kiểm tra liên tục
  check();
})();

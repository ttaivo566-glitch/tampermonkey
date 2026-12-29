// ==UserScript==
// @name         DGNC Alcohol - Tự điền từ Excel
// @namespace    https://dgnc.hcdc.vn/
// @version      0.3
// @description  Tải Excel (chỉ dòng hiện), tự điền + trả lời bộ câu hỏi + gửi, rồi quay lại điền người kế tiếp
// @match        https://dgnc.hcdc.vn/alcohol*
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

// Dùng được cả khi dán thẳng vào Console (F12) hoặc cài vào Tampermonkey.
(function () {
  'use strict';
  if (window.__dgncTimer) clearInterval(window.__dgncTimer);

  /* ===================== CẤU HÌNH ===================== */
  const CFG = {
    WARD: 'Cát Lái',          // phường mặc định
    ADDRESS_SUFFIX: '',       // vd: ', Phường Cát Lái, TP.HCM'
    DELAY: 250,               // ms nghỉ giữa các ô ở bước 1
    STEP_TIMEOUT: 8000,       // chờ trang chuyển sau khi bấm Tiếp tục
    RESULT_TIMEOUT: 40000,    // chờ trang kết quả sau khi bấm Gửi
    PAUSE_BETWEEN: 800,       // nghỉ giữa 2 người
    AUTO_RESUME: true,        // nếu trang tải lại khi đang chạy thì tự chạy tiếp
    XLSX_URL: 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js',
  };

  // Đáp án cho từng câu (đã bỏ dấu, chữ thường). Thử khớp đúng trước, rồi mới khớp chứa.
  const QUESTIONS = [
    { name: 'Câu 1: ≤ 1 lần/tháng',      pats: ['1 lan thang', 'it hon 1 lan thang'] },
    { name: 'Câu 2: 1 - 2 đơn vị cồn',   pats: ['1 2 don vi con', '1 2 don vi', '1 2'] },
    { name: 'Câu 3: Không bao giờ',      pats: ['khong bao gio', 'chua bao gio'] },
    { name: 'Câu 4: Chưa bao giờ',       pats: ['chua bao gio', 'khong bao gio'] },
    { name: 'Câu 5: Chưa bao giờ',       pats: ['chua bao gio', 'khong bao gio'] },
  ];

  const KEY_DATA = 'dgnc_alcohol_data';
  const KEY_IDX = 'dgnc_alcohol_idx';
  const KEY_DONE = 'dgnc_alcohol_done';
  const KEY_RUN = 'dgnc_alcohol_run';
  const PANEL_ID = 'dgnc-helper';

  /* ===================== TRẠNG THÁI ===================== */
  let data = [];
  let idx = 0;
  let done = []; // {key,name,i,ok,t,err}
  let running = false;
  let stopReq = false;
  let reloading = false;
  let resumeTimer = null;
  class StopSignal extends Error {}
  let UI = { log: (m) => console.log('[DGNC]', m), refresh: () => {} };

  const loadState = () => {
    try { data = JSON.parse(localStorage.getItem(KEY_DATA) || '[]'); } catch (e) { data = []; }
    try { done = JSON.parse(localStorage.getItem(KEY_DONE) || '[]'); } catch (e) { done = []; }
    idx = parseInt(localStorage.getItem(KEY_IDX) || '0', 10) || 0;
  };
  const saveDone = () => localStorage.setItem(KEY_DONE, JSON.stringify(done));
  const saveIdx = () => localStorage.setItem(KEY_IDX, String(idx));
  const keyOf = (r) => r.name + '|' + r.dob;
  const isDone = (r) => done.some((d) => d.ok && d.key === keyOf(r));
  const doneCount = () => data.filter(isDone).length;

  /* ===================== TIỆN ÍCH ===================== */
  const sleep = async (ms) => {
    await new Promise((r) => setTimeout(r, ms));
    if (stopReq) throw new StopSignal('stop');
  };
  const norm = (s) =>
    String(s == null ? '' : s)
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd').replace(/Đ/g, 'D')
      .toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const pad = (n) => String(n).padStart(2, '0');
  const inPanel = (el) => !!el.closest('#' + PANEL_ID);
  const visible = (el) => !!(el.offsetParent || (el.getClientRects && el.getClientRects().length));

  async function waitFor(fn, timeout = 8000, step = 200) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (stopReq) throw new StopSignal('stop');
      let v;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      await sleep(step);
    }
    return null;
  }

  function setVal(el, v) {
    const proto =
      el.tagName === 'SELECT' ? HTMLSelectElement.prototype :
      el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype :
      HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function ensureXLSX() {
    return new Promise((resolve, reject) => {
      if (window.XLSX) return resolve();
      const s = document.createElement('script');
      s.src = CFG.XLSX_URL;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Không tải được thư viện XLSX (có thể bị CSP chặn)'));
      document.head.appendChild(s);
    });
  }

  /* ===================== ĐỌC EXCEL (chỉ dòng hiện) ===================== */
  function toDMY(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
    }
    if (v instanceof Date) return `${pad(v.getDate())}/${pad(v.getMonth() + 1)}/${v.getFullYear()}`;
    const m = String(v).trim().match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
    return m ? `${pad(m[1])}/${pad(m[2])}/${m[3]}` : String(v).trim();
  }

  function fixPhone(v) {
    let p = String(v == null ? '' : v).replace(/\D/g, '');
    if (!p) p = '09' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
    if (p.length === 9) p = '0' + p;
    return p;
  }

  async function parseExcel(file) {
    await ensureXLSX();
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type: 'array', cellStyles: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true });
    const startRow = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0;
    const meta = ws['!rows'] || [];
    const out = [];
    let hidden = 0;
    for (let i = 1; i < rows.length; i++) {
      const m = meta[startRow + i];
      if (m && (m.hidden || m.hpx === 0 || m.hpt === 0)) { hidden++; continue; }
      const r = rows[i];
      const name = String(r[0] || '').trim();
      if (!name) continue;
      out.push({
        name,
        dob: toDMY(r[1]),
        gender: norm(r[2]).startsWith('nu') ? 'Nữ' : 'Nam',
        phone: fixPhone(r[3]),
        addr: String(r[4] || '').trim(),
      });
    }
    console.log(`[DGNC] Đọc ${out.length} dòng hiện, bỏ qua ${hidden} dòng ẩn`);
    return out;
  }

  /* ===================== NÚT / ĐÁP ÁN (radio, Radix button...) ===================== */
  const isNext = (t) => t === 'tiep tuc';
  const isSend = (t) => t === 'gui' || t.startsWith('gui ');
  const isBack = (t) => t === 'quay lai' || t.startsWith('quay lai');
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';

  function findBtn(test) {
    return [...document.querySelectorAll('button,[role=button],input[type=submit],input[type=button],a')]
      .filter((b) => !inPanel(b) && visible(b))
      .find((b) => test(norm(b.textContent || b.value))) || null;
  }

  function collectRadios() {
    return [...document.querySelectorAll('input[type=radio],[role=radio],input[type=checkbox],[role=checkbox]')]
      .filter((r) => !inPanel(r) && r.getAttribute('aria-hidden') !== 'true' && !r.closest('[aria-hidden=true]') && visible(r));
  }

  function radioBoxes(r) {
    const byFor = r.id ? [...document.querySelectorAll('label')].find((l) => l.htmlFor === r.id) : null;
    return [r, byFor, r.labels && r.labels[0], r.closest('label'), r.nextElementSibling, r.parentElement].filter(Boolean);
  }
  function radioText(r) {
    for (const b of radioBoxes(r)) {
      const t = norm(b.textContent);
      if (t) return t;
    }
    return norm(r.value);
  }
  const isOn = (r) => r.checked === true || r.getAttribute('aria-checked') === 'true';

  async function clickRadio(r) {
    r.click();
    await sleep(200);
    if (!isOn(r)) {
      const box = radioBoxes(r).find((b) => b !== r && norm(b.textContent));
      if (box) { box.click(); await sleep(200); }
    }
  }

  function findByText(exact, root = document.body) {
    const all = [...root.querySelectorAll('*')].filter((el) => !inPanel(el) && visible(el) && norm(el.textContent) === exact);
    return all.filter((el) => !all.some((o) => o !== el && el.contains(o)))[0] || null;
  }

  async function chooseOption(q) {
    await waitFor(() => collectRadios().length > 0, CFG.STEP_TIMEOUT);
    const items = collectRadios().map((r) => ({ r, t: radioText(r) }));
    if (!items.length) { // giao diện tự vẽ (không có radio) -> tìm theo chữ
      for (const p of q.pats) {
        const el = findByText(p);
        if (el) { el.click(); await sleep(200); return; }
      }
      throw new Error(`${q.name}: không thấy ô lựa chọn nào`);
    }
    let hit = null;
    for (const p of q.pats) { hit = items.find((x) => x.t === p); if (hit) break; }
    if (!hit) for (const p of q.pats) { if (p.length < 8) continue; hit = items.find((x) => x.t.includes(p)); if (hit) break; }
    if (!hit) throw new Error(`${q.name}: không khớp đáp án. Các lựa chọn: ${items.map((x) => x.t).join(' | ')}`);
    await clickRadio(hit.r);
  }

  /* ===================== CHUYỂN TRANG ===================== */
  function pageSig() {
    const t = [...document.body.children]
      .filter((c) => c.id !== PANEL_ID && !/^(SCRIPT|STYLE|NOSCRIPT)$/.test(c.tagName))
      .map((c) => c.innerText || '').join('\n');
    return t.split('\n').map(norm)
      .filter((l) => l && !/bat buoc|vui long|khong duoc de trong|khong hop le/.test(l))
      .join('|');
  }

  async function advance(test, label) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = pageSig();
      const b = await waitFor(() => { const x = findBtn(test); return x && !isDisabled(x) ? x : null; }, 6000);
      if (!b) throw new Error(`Nút "${label}" không bấm được (thiếu ô bắt buộc?)`);
      b.click();
      const ok = await waitFor(() => pageSig() !== before, CFG.STEP_TIMEOUT, 250);
      if (ok) { await sleep(500); return; }
    }
    throw new Error(`Đã bấm "${label}" nhưng trang không chuyển (thiếu ô bắt buộc?)`);
  }

  /* ===================== TÌM Ô BƯỚC 1 ===================== */
  const CTRL = 'input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=file]):not([type=button]):not([type=submit]),select,textarea';

  function controls() { return [...document.querySelectorAll(CTRL)].filter((e) => !inPanel(e)); }

  function hintOf(el) {
    let best = '';
    let node = el;
    for (let i = 0; i < 6; i++) {
      const p = node.parentElement;
      if (!p || p.querySelectorAll(CTRL).length > 1) break;
      node = p;
      best = p.textContent;
    }
    const labels = el.labels ? [...el.labels].map((l) => l.textContent).join(' ') : '';
    return norm([best, labels, el.placeholder, el.name, el.id, el.getAttribute('aria-label')].join(' '));
  }

  function getFields() {
    const list = controls().map((el) => ({ el, hint: hintOf(el) }));
    const pick = (test) => (list.find((x) => test(x)) || {}).el || null;
    const f = {};
    f.ward = pick((x) => /phuong noi sang loc/.test(x.hint));
    f.name = pick((x) => x.el !== f.ward && /ho va ten|ho ten/.test(x.hint));
    f.dob = pick((x) => x.el.type === 'date' || /ngay thang nam sinh|ngay sinh|nam sinh/.test(x.hint));
    f.phone = pick((x) => x.el.type === 'tel' || /so dien thoai/.test(x.hint));
    f.addr = pick((x) => x.el !== f.ward && /dia chi/.test(x.hint));
    return f;
  }

  const onStep1 = () => { const f = getFields(); return f.name && visible(f.name) ? f : null; };

  async function pickGender(g) {
    const want = norm(g);
    const hit = collectRadios().map((r) => ({ r, t: radioText(r) })).find((x) => x.t === want);
    if (hit) { await clickRadio(hit.r); return true; }
    const el = findByText(want);
    if (el) { el.click(); return true; }
    return false;
  }

  function findOption(target, skip) {
    const cands = [...document.querySelectorAll('li,[role=option],option,div,span,a,button,p')]
      .filter((el) => !inPanel(el) && el !== skip && !(skip && skip.contains(el)) && visible(el) &&
        norm(el.textContent).includes(target) && el.textContent.length < 60);
    return cands.sort((a, b) => a.textContent.length - b.textContent.length)[0] || null;
  }

  async function pickWard(wardEl) {
    const target = norm(CFG.WARD);
    for (const s of document.querySelectorAll('select')) {
      if (inPanel(s)) continue;
      const opt = [...s.options].find((o) => norm(o.text).includes(target));
      if (opt) { setVal(s, opt.value); await sleep(200); return true; }
    }
    let trigger =
      [...document.querySelectorAll('[role=combobox]')].find((e) => !inPanel(e) && visible(e)) ||
      findByText('chon phuong') ||
      (wardEl && visible(wardEl) ? wardEl : null);
    if (!trigger) {
      const sel = [...document.querySelectorAll('button,input')]
        .find((e) => !inPanel(e) && visible(e) && norm(e.textContent + ' ' + (e.value || '')).includes(target));
      return !!sel;
    }
    if (norm(trigger.textContent + ' ' + (trigger.value || '')).includes(target)) return true; // đã chọn sẵn
    trigger.click();
    if (trigger.focus) trigger.focus();
    await sleep(400);
    let item = findOption(target, trigger);
    if (!item && trigger.tagName === 'INPUT' && !trigger.readOnly) {
      setVal(trigger, CFG.WARD);
      await sleep(700);
      item = findOption(target, trigger);
    }
    if (item) { item.click(); await sleep(300); return true; }
    return false;
  }

  async function fillStep1(rec) {
    const f = getFields();
    const res = {};
    const put = async (key, val, fmt) => {
      const el = f[key];
      if (!el) { res[key] = false; return; }
      el.focus && el.focus();
      setVal(el, fmt ? fmt(el, val) : val);
      res[key] = true;
      await sleep(CFG.DELAY);
    };
    await put('name', rec.name);
    await put('dob', rec.dob, (el, v) => {
      if (el.type === 'date') { const [d, m, y] = v.split('/'); return `${y}-${m}-${d}`; }
      return v;
    });
    res.gender = await pickGender(rec.gender); await sleep(CFG.DELAY);
    await put('phone', rec.phone);
    await put('addr', rec.addr + CFG.ADDRESS_SUFFIX);
    res.ward = await pickWard(f.ward); await sleep(CFG.DELAY);
    const names = { name: 'Họ tên', dob: 'Ngày sinh', gender: 'Giới tính', phone: 'SĐT', addr: 'Địa chỉ', ward: 'Phường' };
    UI.log(Object.keys(names).map((k) => `${res[k] ? '✓' : '✗'} ${names[k]}`).join('  '));
    return res;
  }

  /* ===================== QUY TRÌNH 1 NGƯỜI ===================== */
  async function backToStep1() {
    const b = await waitFor(() => collectRadios().length === 0 && findBtn(isBack), CFG.RESULT_TIMEOUT, 300);
    if (!b) throw new Error('Không thấy trang kết quả / nút "Quay lại" sau khi gửi');
    return b;
  }

  async function processRecord(rec) {
    if (!(await waitFor(onStep1, 8000))) throw new Error('Không thấy form bước 1');
    await fillStep1(rec);
    await advance(isNext, 'Tiếp tục');                    // bước 1 -> câu 1
    for (let k = 0; k < QUESTIONS.length; k++) {
      UI.log('  ' + QUESTIONS[k].name);
      await chooseOption(QUESTIONS[k]);
      await sleep(300);
      if (k < QUESTIONS.length - 1) await advance(isNext, 'Tiếp tục');
    }
    // Gửi
    const sendBtn = await waitFor(() => {
      const x = findBtn(isSend) || findBtn(isNext);
      return x && !isDisabled(x) ? x : null;
    }, 6000);
    if (!sendBtn) throw new Error('Không bấm được nút "Gửi"');
    sendBtn.click();
    await backToStep1();                                  // đã thấy trang kết quả -> gửi thành công
    done.push({ key: keyOf(rec), name: rec.name, i: idx + 1, ok: true, t: Date.now() });
    saveDone();
    idx++; saveIdx();
    sessionStorage.setItem('dgnc_rec', '0');
    UI.refresh();
    UI.log('  ✔ Đã gửi -> F5 để làm người kế tiếp');
    await sleep(1200);
    reloading = true;                                     // giữ cờ chạy để sau F5 tự chạy tiếp
    localStorage.setItem(KEY_RUN, '1');
    location.reload();
    await new Promise((r) => setTimeout(r, 15000));
  }

  async function recoverToStep1() {
    if (await waitFor(onStep1, 3000)) { sessionStorage.setItem('dgnc_rec', '0'); return; }
    const n = parseInt(sessionStorage.getItem('dgnc_rec') || '0', 10);
    if (n >= 2) throw new Error('Không về được form bước 1 (đã F5 2 lần). Hãy kiểm tra trang rồi bấm Bắt đầu lại');
    sessionStorage.setItem('dgnc_rec', String(n + 1));
    UI.log('Đang ở giữa chừng -> F5 để về bước 1');
    reloading = true;
    localStorage.setItem(KEY_RUN, '1');
    location.reload();
    await new Promise((r) => setTimeout(r, 15000));
  }

  async function runLoop() {
    if (running) return;
    running = true; stopReq = false; reloading = false;
    localStorage.setItem(KEY_RUN, '1');
    UI.refresh();
    try {
      await recoverToStep1();
      if (reloading) return;
      while (!stopReq && idx < data.length) {
        const rec = data[idx];
        if (isDone(rec)) { idx++; saveIdx(); continue; }
        UI.log(`▶ #${idx + 1}/${data.length}: ${rec.name}`);
        UI.refresh();
        await processRecord(rec);
        if (reloading) return;
        UI.refresh();
        await sleep(CFG.PAUSE_BETWEEN);
      }
      UI.log('🎉 Hoàn tất danh sách');
    } catch (e) {
      if (e instanceof StopSignal) {
        UI.log('⏹ Đã dừng ngay (người đang làm dở chưa tính là xong)');
      } else {
        UI.log('❌ ' + e.message);
        const rec = data[idx];
        if (rec) { done.push({ key: keyOf(rec), name: rec.name, i: idx + 1, ok: false, err: e.message, t: Date.now() }); saveDone(); }
      }
    } finally {
      running = false;
      if (!reloading) localStorage.setItem(KEY_RUN, '0');
      UI.refresh();
    }
  }

/* ===================== GIAO DIỆN ===================== */
  const FIELDS = [
    { k: 'name',   label: 'Họ tên',    color: '#bbdefb', re: /ho va ten|ho ten/, need: true },
    { k: 'dob',    label: 'Ngày sinh', color: '#ffe0b2', re: /ngay.*sinh|nam sinh/, need: true },
    { k: 'gender', label: 'Giới tính', color: '#e1bee7', re: /gioi tinh|phai/, need: true },
    { k: 'phone',  label: 'SĐT',       color: '#c8e6c9', re: /dien thoai|sdt/, need: false },
    { k: 'addr',   label: 'Địa chỉ',   color: '#fff59d', re: /dia chi/, need: true },
  ];
  const KEY_WARD = 'dgnc_alcohol_ward';
  CFG.WARD = localStorage.getItem(KEY_WARD) || CFG.WARD;
  let book = null; // file đang mở (mất khi F5, dữ liệu đã nạp vẫn còn)

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const colName = (i) => XLSX.utils.encode_col(i);

  function readSheet(name) {
    const ws = book.wb.Sheets[name];
    const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
    range.s = { r: 0, c: 0 }; // số dòng, cột khớp đúng như trên Excel
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '', blankrows: true, range });
    const meta = ws['!rows'] || [];
    const hidden = rows.map((_, i) => !!(meta[i] && (meta[i].hidden || meta[i].hpx === 0 || meta[i].hpt === 0)));
    return { rows, hidden };
  }

  function guessHeader(rows) {
    let best = 0, score = 0;
    rows.slice(0, 30).forEach((r, i) => {
      const s = FIELDS.filter((f) => r.some((c) => f.re.test(norm(c)))).length;
      if (s > score) { best = i; score = s; }
    });
    return best;
  }

  function openMapper(box) {
    document.getElementById('dg-map')?.remove();
    const m = document.createElement('div');
    m.id = 'dg-map';
    m.style.cssText = 'position:fixed;inset:3vh 3vw;background:#fff;color:#222;border:2px solid #1976d2;border-radius:10px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45);padding:12px;display:flex;flex-direction:column;gap:8px;font-size:13px';
    m.innerHTML = `
      <div style="font-weight:bold;font-size:15px">Chọn dòng tiêu đề và cột dữ liệu: ${esc(book.file)}</div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:end">
        <label>Sheet<br><select id="m-sheet">${book.wb.SheetNames.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>
        <label>Dòng tiêu đề<br><input id="m-head" type="number" min="1" style="width:80px"></label>
        ${FIELDS.map((f) => `<label style="background:${f.color};padding:4px;border-radius:4px">${f.label}${f.need ? ' *' : ''}<br><select id="m-${f.k}" style="max-width:180px"></select></label>`).join('')}
        <label>Phường nơi sàng lọc<br><input id="m-ward" value="${esc(CFG.WARD)}" style="width:140px"></label>
      </div>
      <div id="m-note" style="color:#555"></div>
      <div id="m-table" style="flex:1;overflow:auto;border:1px solid #ccc"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button id="m-cancel" style="padding:8px 16px;cursor:pointer">Hủy</button>
        <button id="m-ok" style="padding:8px 16px;background:#2e7d32;color:#fff;border:0;border-radius:6px;cursor:pointer;font-weight:bold">Nạp danh sách</button>
      </div>`;
    box.appendChild(m);
    const $ = (id) => m.querySelector('#m-' + id);
    let sh, head, map;

    const cell = (r, k) => (map[k] < 0 ? '' : r[map[k]]);
    const people = () => sh.rows
      .map((r, i) => ({ r, i }))
      .filter(({ r, i }) => i > head && !sh.hidden[i] && String(cell(r, 'name')).trim());

    function draw() {
      const width = Math.max(...sh.rows.slice(0, 200).map((r) => r.length), 1);
      const cols = [...Array(width).keys()];
      const byCol = (c) => FIELDS.find((f) => map[f.k] === c);
      const show = sh.rows.map((r, i) => i).filter((i) => !sh.hidden[i]).filter((i) => i <= head + 30);
      const td = 'border:1px solid #ddd;padding:3px 6px;white-space:nowrap;';
      $('table').innerHTML = `<table style="border-collapse:collapse;font-size:12px">
        <tr><th style="${td}">Dòng</th>${cols.map((c) => { const f = byCol(c); return `<th style="${td}position:sticky;top:0;background:${f ? f.color : '#eee'}">${colName(c)}${f ? '<br>' + f.label : ''}</th>`; }).join('')}</tr>
        ${show.map((i) => `<tr data-r="${i}" style="cursor:pointer;${i === head ? 'font-weight:bold;outline:2px solid #1976d2' : i < head ? 'color:#999' : ''}">
          <td style="${td}background:#eee">${i + 1}</td>${cols.map((c) => {
            const f = byCol(c);
            const v = f && f.k === 'dob' && i > head ? toDMY(sh.rows[i][c]) : sh.rows[i][c];
            return `<td style="${td}${f && i >= head ? 'background:' + f.color : ''}">${esc(v)}</td>`;
          }).join('')}</tr>`).join('')}</table>`;
      const list = people();
      const noPhone = list.filter(({ r }) => !String(cell(r, 'phone')).replace(/\D/g, '')).length;
      $('note').textContent = `${list.length} người sẽ được nạp (bỏ dòng ẩn). ${noPhone} người thiếu SĐT sẽ bị điền số ngẫu nhiên. Bấm vào một dòng để chọn làm tiêu đề.`;
    }

    function setHead(h) {
      head = Math.max(0, Math.min(sh.rows.length - 1, h));
      $('head').value = head + 1;
      const titles = sh.rows[head] || [];
      const width = Math.max(...sh.rows.slice(0, 200).map((r) => r.length), 1);
      map = {};
      FIELDS.forEach((f) => {
        map[f.k] = titles.findIndex((t) => f.re.test(norm(t)));
        $(f.k).innerHTML = '<option value="-1">(chưa chọn)</option>' +
          [...Array(width).keys()].map((c) => `<option value="${c}">${colName(c)}: ${esc(titles[c] || '')}</option>`).join('');
        $(f.k).value = map[f.k];
      });
      draw();
    }
    const loadSheet = () => { sh = readSheet($('sheet').value); setHead(guessHeader(sh.rows)); };

    $('sheet').onchange = loadSheet;
    $('head').onchange = () => setHead((parseInt($('head').value, 10) || 1) - 1);
    $('table').onclick = (e) => { const tr = e.target.closest('tr[data-r]'); if (tr) setHead(+tr.dataset.r); };
    FIELDS.forEach((f) => { $(f.k).onchange = () => { map[f.k] = +$(f.k).value; draw(); }; });
    $('cancel').onclick = () => m.remove();
    $('ok').onclick = () => {
      if (running) return alert('Hãy bấm "Dừng ngay" trước khi nạp danh sách mới');
      const miss = FIELDS.filter((f) => f.need && map[f.k] < 0).map((f) => f.label);
      if (miss.length) return alert('Chưa chọn cột: ' + miss.join(', '));
      const list = people();
      if (!list.length) return alert('Không có dòng dữ liệu nào dưới dòng tiêu đề');
      data = list.map(({ r }) => ({
        name: String(cell(r, 'name')).trim(),
        dob: toDMY(cell(r, 'dob')),
        gender: norm(cell(r, 'gender')).startsWith('nu') ? 'Nữ' : 'Nam',
        phone: fixPhone(cell(r, 'phone')),
        addr: String(cell(r, 'addr')).trim(),
      }));
      CFG.WARD = $('ward').value.trim() || CFG.WARD;
      localStorage.setItem(KEY_WARD, CFG.WARD);
      idx = 0; saveIdx();
      localStorage.setItem(KEY_DATA, JSON.stringify(data));
      m.remove();
      UI.log(`Đã nạp ${data.length} người từ "${book.file}"`);
      UI.refresh();
    };
    loadSheet();
  }

  /* ===================== XỬ LÝ LỖI ===================== */
  const KEY_STREAK = 'dgnc_alcohol_streak';
  const MAX_STREAK = 5; // lỗi liên tiếp nhiều thế này thì dừng (web sập, mất mạng...)
  let tab = 'ok';

  // Nội dung lỗi đang hiện trên web (thông báo nổi, chữ báo đỏ)
  function webError() {
    const list = [...document.querySelectorAll('[role=alert],[data-sonner-toast],.toast,.Toastify__toast,.text-destructive,.text-red-500,.text-red-600,.error')]
      .filter((el) => !inPanel(el) && visible(el))
      .map((el) => el.textContent.trim())
      .filter((t) => t.length > 2);
    return [...new Set(list)].join('; ').slice(0, 200);
  }

  // Ghi đè runLoop cũ: lỗi thì ghi lại, F5 và làm người kế tiếp
  async function runLoop() {
    if (running) return;
    running = true; stopReq = false; reloading = false;
    localStorage.setItem(KEY_RUN, '1');
    UI.refresh();
    let rec = null;
    try {
      await recoverToStep1();
      if (reloading) return;
      while (!stopReq && idx < data.length) {
        rec = null;
        if (isDone(data[idx])) { idx++; saveIdx(); continue; }
        rec = data[idx];
        UI.log(`▶ #${idx + 1}/${data.length}: ${rec.name}`);
        UI.refresh();
        await processRecord(rec);
        if (reloading) { sessionStorage.removeItem(KEY_STREAK); return; }
      }
      UI.log('🎉 Hoàn tất danh sách');
    } catch (e) {
      if (e instanceof StopSignal) {
        UI.log('⏹ Đã dừng (người đang làm dở chưa tính là xong)');
        return;
      }
      const msg = [e.message, webError()].filter(Boolean).join(' | Web báo: ');
      UI.log('❌ ' + msg);
      if (!rec) return; // lỗi chung, không phải do một người -> dừng
      const unsure = e.message.includes('trang kết quả');
      done.push({ key: keyOf(rec), name: rec.name, i: idx + 1, ok: false, err: (unsure ? 'CẦN KIỂM TRA đã gửi chưa. ' : '') + msg, t: Date.now() });
      saveDone();
      idx++; saveIdx();
      const streak = 1 + (+sessionStorage.getItem(KEY_STREAK) || 0);
      sessionStorage.setItem(KEY_STREAK, String(streak));
      if (streak >= MAX_STREAK) {
        sessionStorage.removeItem(KEY_STREAK);
        UI.log(`Dừng vì lỗi ${MAX_STREAK} người liên tiếp. Hãy kiểm tra web / mạng`);
        return;
      }
      UI.log('Sẽ F5 và làm người kế tiếp sau 2 giây…');
      await new Promise((r) => setTimeout(r, 2000));
      if (stopReq) return;
      reloading = true;
      location.reload();
    } finally {
      running = false;
      if (!reloading) localStorage.setItem(KEY_RUN, '0');
      UI.refresh();
    }
  }

  // Mỗi người lấy kết quả mới nhất, đã thành công thì không tính là lỗi nữa
  function results() {
    const map = new Map();
    done.forEach((d) => { if (d.ok || !(map.get(d.key) || {}).ok) map.set(d.key, d); });
    const all = [...map.values()].sort((a, b) => a.i - b.i);
    return { ok: all.filter((d) => d.ok), bad: all.filter((d) => !d.ok) };
  }

  async function exportResults() {
    await ensureXLSX();
    const { ok, bad } = results();
    const wb = XLSX.utils.book_new();
    const add = (title, list) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Số TT', 'Họ tên', 'Ngày sinh', 'Thời gian', 'Lỗi'],
      ...list.map((d) => [d.i, d.name, d.key.split('|')[1], new Date(d.t).toLocaleString('vi-VN'), d.err || '']),
    ]), title);
    add('Hoàn tất', ok); add('Lỗi', bad);
    XLSX.writeFile(wb, 'ket_qua_sang_loc.xlsx');
  }

  function buildPanel() {
    document.getElementById(PANEL_ID)?.remove();
    const box = document.createElement('div');
    box.id = PANEL_ID;
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:340px;max-height:92vh;overflow:auto;background:#fff;color:#222;border:2px solid #1976d2;border-radius:10px;box-shadow:0 4px 16px rgba(0,0,0,.3);font:13px/1.4 Arial,sans-serif;padding:10px';
    const btn = 'padding:7px;cursor:pointer;border:1px solid #999;border-radius:6px;background:#f5f5f5;color:#222;';
    const area = 'overflow:auto;font-size:12px;padding:4px;border-radius:4px;background:#f5f5f5';
    box.innerHTML = `
      <div style="font-weight:bold;color:#1976d2;margin-bottom:6px">Tự điền sàng lọc rượu bia</div>
      <input type="file" id="dg-file" accept=".xlsx,.xls" style="display:none">
      <div style="display:flex;gap:6px;margin-bottom:6px">
        <button id="dg-up" style="${btn}flex:2">📂 Tải file Excel</button>
        <button id="dg-cols" style="${btn}flex:1">Chọn cột</button>
      </div>
      <b id="dg-cnt"></b>
      <div style="height:8px;background:#ddd;border-radius:4px;margin:3px 0 6px"><div id="dg-bar" style="height:8px;width:0;background:#2e7d32;border-radius:4px"></div></div>
      <div id="dg-info" style="margin-bottom:6px"></div>
      <div style="margin-bottom:6px">Bắt đầu từ người số: <input id="dg-idx" type="number" min="1" style="width:70px"></div>
      <div style="display:flex;gap:6px;margin-bottom:6px">
        <button id="dg-start" style="${btn}flex:2;background:#2e7d32;color:#fff;font-weight:bold">▶ Bắt đầu</button>
        <button id="dg-stop" style="${btn}flex:1;background:#c62828;color:#fff">⏹ Dừng ngay</button>
      </div>
      <div style="display:flex;gap:6px">
        <button id="dg-test" style="${btn}flex:1">Chỉ điền bước 1</button>
        <button id="dg-reset" style="${btn}flex:1">Xóa trạng thái</button>
      </div>
      <div style="display:flex;gap:6px;margin:8px 0 4px">
        <button id="dg-tok" style="${btn}flex:1;color:#1b5e20"></button>
        <button id="dg-tbad" style="${btn}flex:1;color:#c62828"></button>
        <button id="dg-export" style="${btn}">Xuất Excel</button>
      </div>
      <div id="dg-list" style="max-height:170px;${area}"></div>
      <div style="margin-top:8px;font-weight:bold">Nhật ký</div>
      <div id="dg-log" style="max-height:100px;${area}"></div>`;
    document.body.appendChild(box);
    const $ = (id) => box.querySelector('#dg-' + id);

    UI = {
      log(msg) {
        const d = document.createElement('div');
        d.textContent = new Date().toLocaleTimeString() + ' ' + msg;
        $('log').prepend(d);
        while ($('log').children.length > 80) $('log').lastChild.remove();
        console.log('[DGNC]', msg);
      },
      refresh() {
        const n = doneCount();
        $('cnt').textContent = `Đã điền: ${n} / ${data.length}` + (running ? ' (đang chạy…)' : '');
        $('bar').style.width = data.length ? Math.round((n / data.length) * 100) + '%' : '0';
        $('idx').value = Math.min(idx + 1, Math.max(data.length, 1));
        const r = data[idx];
        $('info').innerHTML = r
          ? `<b>${running ? 'Đang làm' : 'Kế tiếp'}</b><table style="width:100%;border-collapse:collapse">${
              FIELDS.map((f) => `<tr><td style="background:${f.color};padding:2px 5px;width:80px">${f.label}</td><td style="padding:2px 5px;border-bottom:1px solid #eee">${esc(r[f.k])}</td></tr>`).join('')
            }<tr><td style="padding:2px 5px">Phường</td><td style="padding:2px 5px">${esc(CFG.WARD)}</td></tr></table>`
          : (data.length ? 'Đã hết danh sách' : 'Chưa có dữ liệu. Hãy tải file Excel.');
        const res = results();
        $('tok').textContent = `✓ Hoàn tất (${res.ok.length})`;
        $('tbad').textContent = `✗ Lỗi (${res.bad.length})`;
        $('tok').style.fontWeight = tab === 'ok' ? 'bold' : 'normal';
        $('tbad').style.fontWeight = tab === 'bad' ? 'bold' : 'normal';
        $('list').innerHTML = res[tab].map((d) =>
          `<div style="border-bottom:1px solid #ddd;color:${d.ok ? '#1b5e20' : '#c62828'}">${d.i}. ${esc(d.name)} (${esc(d.key.split('|')[1])})${d.ok ? '' : `<br><small>${esc(d.err)}</small>`}</div>`
        ).join('') || '<i>Chưa có ai</i>';
        $('start').disabled = running;
        $('start').style.opacity = running ? 0.5 : 1;
        saveIdx();
      },
    };

    $('tok').onclick = () => { tab = 'ok'; UI.refresh(); };
    $('tbad').onclick = () => { tab = 'bad'; UI.refresh(); };
    $('export').onclick = () => exportResults().catch((e) => UI.log('Lỗi xuất file: ' + e.message));
    $('up').onclick = () => $('file').click();
    $('cols').onclick = () => (book ? openMapper(box) : UI.log('Hãy tải file Excel trước'));
    $('file').onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        await ensureXLSX();
        book = { wb: XLSX.read(await file.arrayBuffer(), { type: 'array', cellStyles: true }), file: file.name };
        openMapper(box);
      } catch (err) {
        UI.log('Lỗi đọc Excel: ' + err.message);
      }
      e.target.value = '';
    };
    $('idx').onchange = () => {
      idx = Math.max(0, Math.min(data.length - 1, (parseInt($('idx').value, 10) || 1) - 1));
      UI.refresh();
    };
    $('start').onclick = () => { if (!data.length) return UI.log('Chưa có dữ liệu, hãy tải Excel'); sessionStorage.removeItem(KEY_STREAK); runLoop(); };
    $('stop').onclick = () => {
      clearTimeout(resumeTimer);
      localStorage.setItem(KEY_RUN, '0');
      if (running) { stopReq = true; UI.log('Đang dừng…'); }
      else UI.log('⏹ Đã hủy chạy tự động');
    };
    $('test').onclick = async () => {
      const r = data[idx];
      if (!r) return UI.log('Không có dữ liệu');
      stopReq = false;
      try { await fillStep1(r); } catch (err) { UI.log('Lỗi: ' + err.message); }
    };
    $('reset').onclick = () => {
      if (!confirm('Xóa toàn bộ danh sách đã điền?')) return;
      done = []; saveDone(); UI.refresh(); UI.log('Đã xóa trạng thái');
    };

    UI.refresh();
    UI.log('Sẵn sàng. Tải Excel, chọn cột, rồi bấm "Bắt đầu".');
  }

  loadState();
  buildPanel();
  if (CFG.AUTO_RESUME && localStorage.getItem(KEY_RUN) === '1' && data.length) {
    UI.log('Trang vừa tải lại khi đang chạy -> tự chạy tiếp sau 1,5 giây… (bấm Dừng ngay để hủy)');
    resumeTimer = setTimeout(runLoop, 1500);
  }
  window.__dgncTimer = setInterval(() => { if (!document.getElementById(PANEL_ID)) buildPanel(); }, 3000);
})();

// ==UserScript==
// @name         Medinet - Điền xét nghiệm từ Sheet
// @namespace    tyt-catlai
// @version      1.7
// @match        https://quanlyskcd.medinet.org.vn/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      script.google.com
// @connect      script.googleusercontent.com
// ==/UserScript==
(function () {
  'use strict';
  const PAGE = /KSKDK_Phieu_CanLamSang|KNCT_PhieuCLS_CanLamSang/;
  // [nhãn trên web, cột trong sheet, hệ số đổi đơn vị]
  const BLOOD = [
    ['Số lượng HC (T/L)', 'RBC', 1], ['Huyết sắc tố (g/L)', 'HGB', 10], ['Hematocrit (L/L)', 'HCT', 0.01],
    ['MCV (fL)', 'MCV', 1], ['MCH (pg)', 'MCH', 1], ['MCHC (g/L)', 'MCHC', 10], ['RDW (%)', 'RDW', 1],
    ['Số lượng bạch cầu (G/L)', 'WBC', 1], ['Số lượng bạch cầu trung tính (G/L)', '#NEUT', 1],
    ['Số lượng bạch cầu lympho (G/L)', '#LYM', 1], ['Số lượng bạch cầu đơn nhân (G/L)', '#MONO', 1],
    ['Số lượng bạch cầu ái toan (G/L)', '#ESO', 1], ['Số lượng bạch cầu ái kiềm (G/L)', '#BASO', 1],
    ['Số lượng tiểu cầu (G/L)', 'PLT', 1], ['Đường máu bất kỳ (mmol/L)', 'Glucose máu (mmol/L)', 1],
    ['Urê (mmol/L)', 'Urê (mmol/L)', 1], ['Creatinin (µmol/L)', 'Creatinin (µmol/L)', 1],
    ['ASAT(GOT) (U/L)', 'AST (GOT)', 1], ['ALAT (GPT) (U/L)', 'ALT (GPT)', 1]
  ];
  // Nước tiểu: phiếu ghi mg/dL, web cần g/L, mmol/L, µmol/L
  const URINE = [
    ['Tỉ trọng', 'NT SG', 1], ['pH', 'NT pH', 1], ['Bạch cầu (Leu/uL)', 'NT Leucocyte', 1],
    ['Hồng cầu (Ery/uL)', 'NT Erythrocyte', 1], ['Protein (g/L)', 'NT Protein', 0.01],
    ['Glucose (mmol/L)', 'NT Glucose', 0.0555], ['Thể cetonic (mmol/L)', 'NT Ketones', 0.098],
    ['Bilirubin (µmol/L)', 'NT Bilirubin', 17.1], ['Urobilinogen (µmol/L)', 'NT Urobilinogen', 16.9]
  ];
  const norm = s => String(s || '').normalize('NFC').toLowerCase().replace(/[*\s]+/g, ' ').trim();
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  const NEG = /^(âm tính( ?\(-\))?|âm|negative|neg( ?\(-\))?|\(-\)|-)$/i;

  function convert(raw, k) {
    const v = String(raw).trim();
    if (NEG.test(v.normalize('NFC'))) return 'Negative';
    const n = Number(v.replace(',', '.'));
    if (v === '' || isNaN(n)) return null; // dạng +, vết, <5...: để người dùng tự nhập
    return String(k === 1 ? v : Math.round(n * k * 1000) / 1000).replace('.', ',');
  }

  // Tìm khối nhỏ nhất chứa nhãn và đúng 1 ô nhập; không chắc thì trả về null
  function field(label, selector) {
    let el = [...document.querySelectorAll('label,span,div')].find(e =>
      e.offsetParent && norm(e.textContent) === norm(label) && !e.closest('#xn-box'));
    for (let i = 0; el && i < 6; i++, el = el.parentElement) {
      const found = el.querySelectorAll(selector);
      if (found.length) return el;
    }
    return null;
  }

  let pending = []; // các ô chờ kiểm tra lại

  function type(label, value, overwrite) {
    const box = field(label, 'input.dx-texteditor-input');
    const inputs = box ? box.querySelectorAll('input.dx-texteditor-input') : [];
    if (inputs.length !== 1) return 'không xác định được ô';
    const el = inputs[0];
    if (el.value.trim() && !overwrite) return 'đã có sẵn, giữ nguyên';
    el.focus(); el.select();
    document.execCommand('insertText', false, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.blur();
    pending.push({ label, el, value });
    return '';
  }

  // Đợi web cập nhật 1 lần rồi đối chiếu mọi ô đã điền
  async function verify(problems) {
    await sleep(500);
    const same = s => { const n = Number(s.replace(',', '.')); return isNaN(n) ? norm(s) : n; };
    pending.forEach(({ label, el, value }) => {
      const got = same(el.value), want = same(value);
      // web chỉ giữ 2 số lẻ: lệch do làm tròn/cắt bớt thì không báo
      const rounded = el.value.trim() && typeof got === 'number' && typeof want === 'number' && Math.abs(got - want) < 0.01;
      if (got !== want && !rounded) problems.push(`${label}: web hiện "${el.value}", cần "${value}"`);
    });
    pending = [];
  }

  function pageInfo() {
    const t = document.body.innerText.replace(box.innerText, '');
    const name = (t.match(/Họ(?: và)? tên\s*:\s*([^\n|,()]+)/i) || [])[1] || '';
    const year = (t.match(/(?:Năm|Ngày) sinh\s*:?\s*(?:\d{1,2}[\/-]\d{1,2}[\/-])?((?:19|20)\d\d)/i) || [])[1] || '';
    return { name: name.normalize('NFC').split(/\s+[-–]\s+|CCCD|CMND|Số định danh|Năm sinh|Ngày sinh|Giới tính/i)[0].replace(/[\s\-–:;.]+$/, '').trim(), year };
  }

  const box = document.createElement('div');
  box.id = 'xn-box';
  box.innerHTML = `<style>
#xn-box{position:fixed;z-index:99999;width:340px;background:#fff;color:#16324a;border-radius:12px;box-shadow:0 8px 28px #0b2a4040;font:13px/1.45 system-ui,sans-serif;overflow:hidden;display:none}
#xn-head{display:flex;justify-content:space-between;align-items:center;padding:9px 12px;background:#0b7a75;color:#fff;font-weight:600;cursor:move;user-select:none;touch-action:none}
#xn-box.min{width:210px}#xn-box.min #xn-body{display:none}
#xn-body{padding:12px;max-height:60vh;overflow:auto}
#xn-box input:not([type=checkbox]){box-sizing:border-box;border:1px solid #c5d6da;border-radius:7px;padding:7px 9px;font:inherit;outline-color:#0b7a75}
#xn-box button{border:0;border-radius:7px;padding:7px 12px;font:inherit;cursor:pointer;background:#e2f3f1;color:#16324a}
#xn-box button:hover{filter:brightness(.95)}
#xn-box #xn-find{background:#0b7a75;color:#fff}
#xn-box #xn-toggle{background:#ffffff30;color:#fff;padding:0 9px}
#xn-box .row{display:flex;gap:6px;margin-bottom:8px;align-items:center}
#xn-box .person{display:block;width:100%;text-align:left;margin:6px 0;border-left:4px solid #0b7a75}
#xn-box .person.warn{background:#fff1d6;border-color:#b77900}
#xn-box p{margin:6px 0}
#xn-box.wide{width:500px}#xn-box.wide.min{width:210px}
#xn-box table{width:100%;border-collapse:collapse}
#xn-box th,#xn-box td{border-bottom:1px solid #dde8ea;padding:3px 6px;text-align:left}
#xn-box th{background:#eef5f6}
#xn-box .high{color:#c62828;font-weight:700}
#xn-box .low{color:#1452cc;font-weight:700}
</style>
<div id="xn-head"><span>🧪 Điền xét nghiệm</span><button id="xn-toggle" title="Thu gọn / mở rộng">–</button></div>
<div id="xn-body">
<div class="row"><input id="xn-name" placeholder="Họ tên" style="flex:1;min-width:0"><input id="xn-year" placeholder="Năm sinh" style="width:84px"></div>
<div class="row"><button id="xn-find">Tìm (Enter)</button><button id="xn-read">Lấy từ trang</button></div>
<label class="row" id="xn-overrow"><input type="checkbox" id="xn-over"> Ghi đè ô đã có số</label>
<div id="xn-out"></div><div id="xn-table"></div></div>`;
  document.body.appendChild(box);
  const $ = id => box.querySelector('#' + id);
  const say = (text, color) => {
    const p = document.createElement('p');
    p.textContent = text; p.style.color = color || ''; $('xn-out').appendChild(p);
  };

  function read() {
    const i = pageInfo();
    seq++; $('xn-table').textContent = ''; $('xn-name').value = i.name; $('xn-year').value = i.year; $('xn-out').textContent = '';
    if (i.name && GM_getValue('url', '')) find();
    if (!i.name) say('Không thấy "Họ tên:" trên trang, bạn nhập tay.', '#b3261e');
  }
  function api() {
    let url = GM_getValue('url', '');
    if (!url) { url = (prompt('Dán link ứng dụng web Apps Script (kết thúc bằng /exec):') || '').trim(); GM_setValue('url', url); }
    return url;
  }
  GM_registerMenuCommand('Đổi link Apps Script', () => { GM_setValue('url', ''); api(); });

  let seq = 0; // bỏ kết quả của lần tìm cũ
  function find() {
    const id = ++seq;
    const name = $('xn-name').value.trim(), year = $('xn-year').value.trim(), url = api();
    if (!name || !url) return;
    $('xn-out').textContent = 'Đang tìm…'; $('xn-table').textContent = '';
    const fail = m => { $('xn-out').textContent = ''; say(m, '#b3261e'); };
    GM_xmlhttpRequest({
      method: 'GET', url: `${url}?action=find&name=${encodeURIComponent(name)}`, timeout: 30000,
      onload: r => {
        if (id !== seq) return;
        let list;
        try { list = JSON.parse(r.responseText); } catch (e) { return fail('Không đọc được dữ liệu. Kiểm tra đăng nhập Google và link /exec.'); }
        show(list, name, year);
      },
      onerror: () => fail('Lỗi kết nối.'), ontimeout: () => fail('Quá thời gian chờ.')
    });
  }

  function show(list, name, year) {
    $('xn-out').textContent = '';
    if (!list.length) return say('Không tìm thấy trong sheet.', '#b3261e');
    const at = location.href, shown = pageInfo().name;
    const rank = x => x.level * 2 + (x.rec['Năm sinh'].slice(-4) === year ? 0 : 1);
    list.sort((a, b) => rank(a) - rank(b));
    say(`Tìm thấy ${list.length} dòng. Chọn người cần điền:`);
    list.forEach(({ level, rec }) => {
      const sameYear = year && rec['Năm sinh'].slice(-4) === year;
      const warn = [level ? 'tên chỉ GẦN ĐÚNG' : '', sameYear ? '' : `KHÁC hoặc thiếu năm sinh (trang: ${year || '?'})`].filter(Boolean).join(', ');
      const b = document.createElement('button');
      b.textContent = `${KL.test(location.pathname) ? 'Xem' : 'Điền'}: ${rec['Họ tên']} - ${rec['Năm sinh']} - ${rec['Giới tính']} | ${rec['Ngày lấy mẫu']} | LID ${rec['Mã LID']}${warn ? ' | ' + warn : ''}`;
      b.className = warn ? 'person warn' : 'person';
      b.onclick = () => {
        if (location.href !== at || pageInfo().name !== shown) return say('Trang đã đổi người, hãy tìm lại.', '#b3261e');
        if (warn && !confirm(`${warn}.\nTrên trang: ${name} (${year || '?'})\nTrong sheet: ${rec['Họ tên']} (${rec['Năm sinh']})\nVẫn điền?`)) return;
        if (KL.test(location.pathname)) table(rec, warn); else fill(rec);
      };
      $('xn-out').appendChild(b);
      // trang kết luận: chỉ 1 người khớp đúng tên và năm sinh thì hiện luôn
      if (KL.test(location.pathname) && list.length === 1 && !warn) table(rec, '');
    });
  }

  // ===== Bảng kết quả ở trang Kết luận =====
  const KL = /KSKDK_KetLuanKham|KNCT_KetLuanKham/;
  // [cột sheet, đơn vị, tham chiếu theo phiếu mẫu (nam)]
  const TABLE = [
    ['Huyết học', [['WBC','K/µL','5.00 - 10.00'],['#NEUT','K/µL','2.0 - 7.4'],['%NEU','%','41 - 74'],['#LYM','K/µL','1.05 - 5'],['%LYM','%','21 - 50'],['#MONO','K/µL','0.14 - 0.9'],['%MONO','%','2.8 - 9.0'],['#ESO','K/µL','0 - 0.84'],['%ESO','%','0 - 8.4'],['#BASO','K/µL','0 - 0.1'],['%BASO','%','0 - 1.0'],['IG#','10⁹/L','0.00 - 1.00'],['IG%','%','0.0 - 4.0'],['RBC','M/µL','4.3 - 5.8'],['HGB','g/dL','14.0 - 16.0'],['HCT','%','38.0 - 50.0'],['MCV','fL','84 - 92'],['MCH','pg','28 - 32'],['MCHC','g/dL','32.2 - 35.6'],['RDW','%','11.5 - 14.5'],['PLT','K/µL','150 - 450'],['MPV','fL','6.90 - 10.6']]],
    ['Sinh hóa', [['Glucose máu (mg/dL)','mg/dL','70 - < 100'],['Glucose máu (mmol/L)','mmol/L','3.9 - < 5.6'],['Urê (mg/dL)','mg/dL','15 - 45'],['Urê (mmol/L)','mmol/L','2.5 - 7.5'],['Creatinin (mg/dL)','mg/dL','0.7 - 1.35'],['Creatinin (µmol/L)','µmol/L','62 - 120'],['eGFR','mL/ph/1.73m²','> 90'],['AST (GOT)','U/L','< 37'],['ALT (GPT)','U/L','< 40']]],
    ['Nước tiểu', [['NT Clarity','','Trong'],['NT Color','','Vàng nhạt'],['NT Erythrocyte','Cells/µL','Âm tính'],['NT Urobilinogen','mg/dL','Âm tính'],['NT Bilirubin','mg/dL','Âm tính'],['NT Protein','mg/dL','Âm tính'],['NT Nitrite','','Âm tính'],['NT Ketones','mg/dL','Âm tính'],['NT Glucose','mg/dL','Âm tính'],['NT pH','','4.8 - 7.5'],['NT SG','','1.010 - 1.025'],['NT Leucocyte','Cells/µL','Âm tính']]]
  ];

  // 'high' | 'low' | ''
  function flag(col, value, ref) {
    const v = String(value).trim(), n = Number(v.replace(',', '.'));
    if (/^âm tính$/i.test(ref)) return NEG.test(v.normalize('NFC')) ? '' : 'high';
    if (col === 'NT Clarity') return norm(v) === norm(ref) ? '' : 'high';
    if (!v || isNaN(n)) return '';
    const r = ref.replace(/,/g, '.');
    let m = r.match(/([\d.]+)\s*-\s*(<)?\s*([\d.]+)/);
    if (m) return n < +m[1] ? 'low' : (m[2] ? n >= +m[3] : n > +m[3]) ? 'high' : '';
    if ((m = r.match(/^\s*<\s*([\d.]+)/))) return n >= +m[1] ? 'high' : '';
    if ((m = r.match(/^\s*>\s*([\d.]+)/))) return n < +m[1] ? 'low' : '';
    return '';
  }

  function table(rec, warn) {
    const out = $('xn-table');
    out.textContent = '';
    const add = (parent, tag, text, cls) => {
      const e = parent.appendChild(document.createElement(tag));
      e.textContent = text || ''; if (cls) e.className = cls; return e;
    };
    let refs = {};
    try { refs = JSON.parse(rec['Tham chiếu'] || '{}'); } catch (e) { /* dòng cũ */ }
    const old = !Object.keys(refs).length, male = rec['Giới tính'] === 'Nam';
    add(out, 'p', `${rec['Họ tên']} - ${rec['Năm sinh']} - ${rec['Giới tính']} | ${rec['Ngày lấy mẫu']} | LID ${rec['Mã LID']}`).style.fontWeight = '600';
    if (warn) add(out, 'p', 'CHÚ Ý: ' + warn, 'high');
    if (old) add(out, 'p', male ? 'Dòng này chưa lưu khoảng tham chiếu, đang dùng theo phiếu mẫu (nam). Nên quét lại PDF.'
      : 'Chưa lưu khoảng tham chiếu nên không tô màu. Hãy quét lại PDF.', 'low');
    const t = add(out, 'table');
    const head = add(t, 'tr');
    ['Xét nghiệm', 'Kết quả', 'Tham chiếu', 'Đơn vị'].forEach(x => add(head, 'th', x));
    TABLE.forEach(([section, rows]) => {
      const have = rows.filter(r => String(rec[r[0]] || '').trim());
      if (!have.length) return;
      add(add(t, 'tr'), 'th', section).colSpan = 4;
      have.forEach(([col, unit, def]) => {
        // glucose: ngưỡng cố định; chỉ số khác: ưu tiên tham chiếu trên phiếu
        const fixed = col.startsWith('Glucose máu');
        const ref = refs[col] || (old || fixed ? def : '');
        const f = old && !male && !fixed ? '' : flag(col, rec[col], ref);
        const tr = add(t, 'tr');
        add(tr, 'td', col.replace(/^NT /, ''));
        add(tr, 'td', rec[col], f);
        add(tr, 'td', old && !male && !fixed ? '' : ref);
        add(tr, 'td', unit);
      });
    });
    if (rec['Xét nghiệm khác']) add(out, 'p', 'Xét nghiệm khác: ' + rec['Xét nghiệm khác']);
    place(box.offsetLeft, box.offsetTop);
  }

  let busy = false;
  async function fill(rec) {
    if (busy) return;
    busy = true;
    const at = location.href, over = $('xn-over').checked, problems = [];
    pending = [];
    say('Đang điền, vui lòng không bấm vào trang…');
    const has = list => list.some(f => String(rec[f[1]] || '').trim());
    const hasBlood = has(BLOOD), hasUrine = has(URINE) || !!rec['NT Nitrite'];
    for (const [label, col, k] of BLOOD.concat(URINE)) {
      if (location.href !== at) break;
      if (!rec[col]) continue;
      const value = convert(rec[col], k);
      const err = value === null ? `giá trị "${rec[col]}" cần nhập tay` : type(label, value, over);
      if (err) problems.push(`${label}: ${err}`);
    }
    const nit = norm(rec['NT Nitrite']);
    if (nit && location.href === at) {
      const want = NEG.test(nit) ? 'âm tính' : /^(dương tính|positive|pos)$/.test(nit) ? 'dương tính' : '';
      const group = field('Nitrit (neg/pos)', '.dx-radiobutton');
      const radio = group && [...group.querySelectorAll('.dx-radiobutton')].find(r => norm(r.textContent) === want);
      if (radio) radio.click(); else problems.push('Nitrit: cần chọn tay');
    }
    const note = hasBlood && !hasUrine ? 'Chỉ làm xét nghiệm máu, không làm xét nghiệm nước tiểu'
      : hasUrine && !hasBlood ? 'Chỉ làm xét nghiệm nước tiểu, không làm xét nghiệm máu' : '';
    if (note && location.href === at) {
      const err = type('Khác (nếu có)', note, over);
      if (err) problems.push('Ô Khác: ' + err);
    }
    await verify(problems);
    if (rec['Xét nghiệm khác']) problems.push('Sheet còn xét nghiệm khác: ' + rec['Xét nghiệm khác']);
    say('Đã điền xong. Hãy đối chiếu rồi tự bấm "Lưu thay đổi".', '#0b7a75');
    problems.forEach(p => say(p, '#8a5a00'));
    busy = false;
  }

  $('xn-read').onclick = read;
  $('xn-find').onclick = find;
  ['xn-name', 'xn-year'].forEach(x => $(x).addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault(); e.stopPropagation(); find();
  }));

  // Kéo thả, thu gọn, nhớ vị trí
  const place = (x, y) => {
    box.style.left = Math.max(0, Math.min(x, innerWidth - box.offsetWidth)) + 'px';
    box.style.top = Math.max(0, Math.min(y, innerHeight - box.offsetHeight)) + 'px';
  };
  const restore = () => { const p = GM_getValue('pos', null); place(p ? p.x : innerWidth - 360, p ? p.y : 120); };
  const setMin = m => { box.classList.toggle('min', m); $('xn-toggle').textContent = m ? '+' : '–'; };
  setMin(GM_getValue('min', false));
  $('xn-toggle').onclick = () => {
    const m = !box.classList.contains('min');
    setMin(m); GM_setValue('min', m); place(box.offsetLeft, box.offsetTop);
  };
  const head = $('xn-head');
  head.onpointerdown = e => {
    if (e.target.closest('button')) return;
    const dx = e.clientX - box.offsetLeft, dy = e.clientY - box.offsetTop;
    head.setPointerCapture(e.pointerId);
    head.onpointermove = m => place(m.clientX - dx, m.clientY - dy);
    head.onpointerup = head.onpointercancel = () => {
      head.onpointermove = null;
      GM_setValue('pos', { x: box.offsetLeft, y: box.offsetTop });
    };
  };
  addEventListener('resize', () => { if (box.style.display === 'block') restore(); });

  // Chỉ hiện ở trang cận lâm sàng; đổi người thì xóa kết quả cũ
  let last = '';
  setInterval(() => {
    const kl = KL.test(location.pathname), on = kl || PAGE.test(location.pathname);
    box.classList.toggle('wide', kl);
    $('xn-overrow').style.display = kl ? 'none' : '';
    $('xn-head').firstElementChild.textContent = kl ? '🧪 Kết quả xét nghiệm' : '🧪 Điền xét nghiệm';
    if (on && box.style.display !== 'block') { box.style.display = 'block'; restore(); }
    if (!on) box.style.display = 'none';
    if (!on) { last = ''; return; }
    const i = pageInfo(), key = location.href + i.name + i.year;
    if (key !== last && !busy) { last = key; read(); }
  }, 1000);
})();

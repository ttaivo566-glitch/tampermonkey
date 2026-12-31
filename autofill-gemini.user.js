// ==UserScript==
// @name         Gemini làm bài (Google Form / Microsoft Forms / Docs)
// @namespace    gemini-lam-bai
// @version      1.14
// @match        https://docs.google.com/forms/*
// @match        https://docs.google.com/document/*
// @match        https://forms.office.com/*
// @match        https://forms.microsoft.com/*
// @match        https://forms.cloud.microsoft/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      generativelanguage.googleapis.com
// @connect      docs.google.com
// @connect      googleusercontent.com
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  let autoModel = '';
  let backups = []; // các bản Flash ổn định để dự phòng
  let working = ''; // model vừa chạy được
  const MODEL = () => GM_getValue('model', '') || autoModel || 'gemini-flash-latest';
  const isMs = location.hostname !== 'docs.google.com';
  const isGoogleForm = !isMs && location.pathname.startsWith('/forms/');
  if (isGoogleForm && !/viewform|formResponse/.test(location.pathname)) return;
  const isForm = isMs || isGoogleForm;
  const isChecked = (r) => r.checked || r.getAttribute('aria-checked') === 'true';

  const askSetting = (name, label, def) => {
    const v = prompt(label, GM_getValue(name, def));
    if (v !== null) GM_setValue(name, name === 'key' ? v.replace(/[\s"']/g, '') : v.trim());
  };
  GM_registerMenuCommand('Nhập Gemini API key', () => askSetting('key', 'Gemini API key:', ''));
  GM_registerMenuCommand('Đổi model', () => askSetting('model', 'Tên model (để trống = tự chọn bản Flash mới nhất):', ''));

  // Giao diện (dùng DOM, không innerHTML vì Google chặn Trusted Types)
  const el = (tag, css, text) => {
    const e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  };
  const btnCss = 'padding:7px 12px;border:0;border-radius:6px;cursor:pointer;background:#0b6b5d;color:#fff;font:600 13px Arial';
  const panel = el('div', 'position:fixed;top:70px;right:10px;width:min(370px,90vw);max-height:75vh;display:none;flex-direction:column;background:#fff;color:#1d2a28;border:1px solid #0b6b5d;border-radius:8px;z-index:999999;font:13px/1.45 Arial;box-shadow:0 4px 18px #0004');
  const status = el('div', 'padding:8px 10px;border-bottom:1px solid #ccd;font-weight:700;white-space:pre-line', 'Đang kiểm tra...');
  const list = el('div', 'overflow:auto;padding:0 10px');
  // Hiệu ứng chờ
  const loader = el('div', 'display:none;padding:10px;background:#eef7f5;border-bottom:1px solid #cde3de');
  const line = el('div', 'display:flex;align-items:center;gap:8px');
  const spinner = el('div', 'flex:none;width:18px;height:18px;border:3px solid #b9d8d1;border-top-color:#0b6b5d;border-radius:50%');
  const waitText = el('div', 'color:#0b6b5d;font-weight:700');
  const track = el('div', 'height:5px;margin-top:8px;background:#cde3de;border-radius:3px;overflow:hidden');
  const runner = el('div', 'height:100%;width:35%;background:#0b6b5d;border-radius:3px');
  line.append(spinner, waitText);
  track.append(runner);
  loader.append(line, track);
  spinner.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 900, iterations: Infinity });
  runner.animate([{ transform: 'translateX(-100%)' }, { transform: 'translateX(290%)' }], { duration: 1400, iterations: Infinity, easing: 'ease-in-out' });

  const STEPS = ['🔍 Đang đọc câu hỏi', '🧠 Gemini đang suy nghĩ', '📚 Đang đối chiếu các đáp án', '✍️ Đang soạn phần giải thích'];
  let timer;
  let current = ''; // câu đang hỏi
  const waiting = (on) => {
    clearInterval(timer);
    loader.style.display = on ? 'block' : 'none';
    start.textContent = on ? 'Đang tìm...' : 'Bắt đầu';
    if (!on) return;
    const t0 = Date.now();
    const tick = () => {
      const sec = Math.floor((Date.now() - t0) / 1000);
      waitText.textContent = `${current}${STEPS[Math.floor(sec / 4) % STEPS.length]}... ${sec}s` + (sec >= 30 ? ' (hơi lâu, vẫn đang chờ)' : '');
    };
    tick();
    timer = setInterval(tick, 1000);
  };
  panel.append(status, loader, list);

  const bar = el('div', 'position:fixed;bottom:16px;right:10px;display:flex;gap:6px;z-index:999999');
  const start = el('button', btnCss, 'Bắt đầu');
  const toggle = el('button', btnCss, 'Hiện bảng');
  const show = (on) => {
    panel.style.display = on ? 'flex' : 'none';
    toggle.textContent = on ? 'Ẩn bảng' : 'Hiện bảng';
  };
  toggle.onclick = () => show(panel.style.display === 'none');
  const change = el('button', btnCss, 'Đổi key');
  change.onclick = async () => {
    GM_setValue('key', (prompt('Dán Gemini API key mới:', '') || '').replace(/[\s"']/g, '') || GM_getValue('key', ''));
    show(true);
    status.textContent = 'Đang kiểm tra key...';
    try { status.textContent = await check(); } catch (e) { status.textContent = e.message; }
  };
  // Danh sách chọn model, điền sau khi kiểm tra key
  const picker = el('select', 'max-width:190px;padding:6px;border:1px solid #0b6b5d;border-radius:6px;background:#fff;color:#0b6b5d;font:600 13px Arial');
  const fillPicker = (names) => {
    picker.textContent = '';
    const saved = GM_getValue('model', '');
    const all = ['', ...new Set([...names, saved].filter(Boolean))];
    all.forEach((name) => {
      const o = el('option', '', name || 'Model: tự động');
      o.value = name;
      picker.append(o);
    });
    picker.value = saved;
  };
  fillPicker([]);
  picker.onchange = () => {
    GM_setValue('model', picker.value);
    working = '';
    show(true);
    status.textContent = `Đã chọn model: ${MODEL()}`;
  };

  // Ô chọn số câu mỗi đợt, nhớ cho lần sau (Docs hỏi cả tài liệu nên không cần)
  const sizeBox = el('label', 'display:flex;align-items:center;gap:4px;padding:0 8px;border:1px solid #0b6b5d;border-radius:6px;background:#fff;color:#0b6b5d;font:600 13px Arial', 'Câu/đợt');
  const size = el('input', 'width:44px;border:0;background:#fff;color:#1d2a28;font:600 13px Arial');
  size.type = 'number';
  size.min = 1;
  size.max = 30;
  size.value = GM_getValue('size', 5);
  const batchSize = () => Math.min(30, Math.max(1, parseInt(size.value, 10) || 5));
  size.onchange = () => { size.value = batchSize(); GM_setValue('size', batchSize()); };
  size.onkeydown = (e) => e.stopPropagation();
  sizeBox.append(size);
  if (!isForm) sizeBox.style.display = 'none';
  const rescan = el('button', btnCss, 'Quét lại');
  rescan.onclick = () => {
    list.textContent = '';
    show(true);
    const found = readForm();
    status.textContent = found.length
      ? `Phát hiện: ${found.length} câu trên trang (chọn 1: ${found.filter((q) => q.ok).length})\nBấm Bắt đầu để làm.`
      : 'Chưa thấy câu hỏi. Đợi trang tải xong rồi bấm Quét lại.';
  };
  if (!isForm) rescan.style.display = 'none';
  bar.append(picker, sizeBox, start, rescan, change, toggle);
  bar.style.cssText += ';flex-wrap:wrap;justify-content:flex-end;max-width:95vw';
  document.body.append(panel, bar);

  const addRow = (title, answer, explain, color) => {
    const row = el('div', 'padding:8px 0;border-bottom:1px solid #e3e8e7');
    row.append(el('div', 'font-weight:700', title), el('div', 'color:' + color, answer));
    if (explain) row.append(el('div', 'color:#55605e;margin-top:2px', explain));
    list.append(row);
  };

  const request = (opts) => new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      ...opts,
      onload: (r) => r.status >= 200 && r.status < 300
        ? resolve(r.responseText)
        : reject(new Error('Lỗi ' + r.status + ': ' + r.responseText.slice(0, 200))),
      onerror: () => reject(new Error('Lỗi mạng')),
      ontimeout: () => reject(new Error('Quá thời gian chờ')),
    });
  });

  // Số lần gọi trong ngày (hạn mức Gemini đặt lại theo giờ Thái Bình Dương)
  const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const used = () => (GM_getValue('day', '') === today() ? GM_getValue('count', 0) : 0);
  const countCall = () => { const n = used() + 1; GM_setValue('day', today()); GM_setValue('count', n); };

  // Kiểm tra key và chọn bản Flash ổn định mới nhất (không tốn lượt tạo nội dung)
  const badKey = (e) => /API_KEY_INVALID|API key not valid|Lỗi 401|Lỗi 403/i.test(e.message);

  async function check() {
    const key = GM_getValue('key', '');
    if (!key) throw new Error('Chưa có API key. Bấm "Bắt đầu" để nhập.');
    const res = await request({ method: 'GET', url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', headers: { 'x-goog-api-key': key } });
    const usable = (JSON.parse(res).models || [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'));
    fillPicker(usable
      .map((m) => m.name.replace('models/', ''))
      .filter((n) => /^gemini-.*flash/.test(n) && !/image|tts|audio|live|omni/.test(n))
      .sort().reverse());
    const found = usable
      .map((m) => m.name.match(/^models\/(gemini-(\d+(?:\.\d+)?)-flash)$/))
      .filter(Boolean)
      .sort((a, b) => Number(b[2]) - Number(a[2]));
    autoModel = found[0]?.[1] || '';
    backups = found.map((m) => m[1]);
    return `Key hợp lệ. Model: ${MODEL()}\nĐã gọi hôm nay (script này): ${used()} lần`;
  }

  async function gemini(task) {
    waiting(true);
    try {
      // Lỗi thì chuyển ngay sang model kế tiếp, cuối cùng là Flash-Lite
      const models = [...new Set([working, MODEL(), ...backups.slice(0, 3), 'gemini-flash-lite-latest'].filter(Boolean))];
      for (let i = 0; ; i++) {
        countCall();
        try {
          const result = await ask(task, models[i]);
          working = models[i];
          if (i > 0) status.textContent += `\nĐã chuyển sang model: ${models[i]}`;
          return result;
        } catch (e) {
          const keyError = /API_KEY_INVALID|API key not valid|Lỗi 401/.test(e.message);
          if (keyError || i >= models.length - 1) throw e;
          status.textContent = `${e.message.slice(0, 80)}\nChuyển sang model ${models[i + 1]}...`;
          await new Promise((done) => setTimeout(done, 3000));
        }
      }
    } finally {
      waiting(false);
    }
  }

  async function ask(task, model) {
    const S = (type) => ({ type });
    const res = await request({
      method: 'POST',
      url: `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GM_getValue('key', '') },
      data: JSON.stringify({
        contents: [{ parts: [{ text: task }] }],
        generationConfig: {
          // Suy nghĩ ít để trả lời nhanh (chỉ Gemini 3 trở lên hỗ trợ)
          ...(/gemini-([3-9]|flash-latest)/.test(model) ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: { so: S('INTEGER'), chon: S('INTEGER'), chac: S('BOOLEAN'), dap_an: S('STRING'), giai_thich: S('STRING') },
              required: ['so', 'chon', 'chac', 'dap_an', 'giai_thich'],
            },
          },
        },
      }),
    });
    const parts = JSON.parse(res).candidates?.[0]?.content?.parts || [];
    return JSON.parse(parts.map((p) => p.text || '').join(''));
  }

  const RULE = 'Giải thích ngắn gọn (1-3 câu) bằng tiếng Việt. "chac" chỉ là true khi bạn gần như chắc chắn đáp án đúng, còn lại là false. ';

  function readMs() {
    return [...document.querySelectorAll('[data-automation-id="questionItem"]')].map((q, i) => {
      const radios = [...q.querySelectorAll('input[type="radio"]')];
      const options = radios.map((r) => (r.closest('label')?.innerText || r.value || '').trim());
      // Likert có nhiều nhóm name khác nhau nên bị bỏ qua
      const ok = radios.length > 0 && new Set(radios.map((r) => r.name)).size === 1 && options.every(Boolean)
        && !q.querySelector('input[type="checkbox"],textarea,[aria-haspopup="listbox"]');
      const title = (q.querySelector('[data-automation-id="questionTitle"]')?.innerText || '(không có tiêu đề)')
        .replace(/^\s*\d+\s*\.\s*/, '').replace(/\s+/g, ' ').trim();
      return { so: i + 1, title, options, radios, ok, el: q, hasImg: !!q.querySelector('img') };
    });
  }

  function readForm() {
    if (isMs) return readMs();
    return [...document.querySelectorAll('div[role="listitem"]')]
      .filter((q) => !q.parentElement.closest('div[role="listitem"]'))
      .filter((q) => q.querySelector('[role="radio"],[role="checkbox"],[role="listbox"],textarea,input'))
      .map((q, i) => {
        const radios = [...q.querySelectorAll('[role="radio"]')]
          .filter((r) => r.getAttribute('data-value') !== '__other_option__');
        const options = radios.map((r) => r.getAttribute('data-value') || r.getAttribute('aria-label') || '');
        const ok = q.querySelectorAll('[role="radiogroup"]').length === 1 && radios.length > 0 && options.every(Boolean)
          && !q.querySelector('[role="checkbox"],[role="listbox"],textarea,input[type="date"]');
        const title = q.querySelector('[role="heading"]')?.innerText.trim() || '(không có tiêu đề)';
        return { so: i + 1, title, options, radios, ok, el: q, hasImg: !!q.querySelector('img') };
      });
  }

  async function runForm() {
    const all = readForm();
    if (!all.length) {
      status.textContent = 'Không thấy câu hỏi nào. Nếu form còn màn hình mở đầu, hãy vào bài rồi bấm Bắt đầu.';
      return;
    }
    const questions = all.filter((q) => q.ok);
    const marked = [];
    const had = [];
    const summary = (head) => {
      const left = all.map((q) => q.so).filter((n) => !marked.includes(n) && !had.includes(n));
      status.textContent = `${head}${working ? `\nModel đã dùng: ${working}` : ''}\nPhát hiện: ${all.length} câu (chọn 1: ${questions.length})\n`
        + `Đã đánh (${marked.length}): ${marked.join(', ') || '-'}\n`
        + (had.length ? `Bạn đã chọn sẵn: ${had.join(', ')}\n` : '')
        + `Chưa đánh (${left.length}): ${left.join(', ') || '-'}`;
    };
    all.filter((q) => !q.ok).forEach((q) => addRow(`${q.so}. ${q.title}`, 'Bỏ qua: loại câu khác', '', '#8a6d00'));
    try {
      const n = batchSize();
      for (let i = 0; i < questions.length; i += n) {
        const batch = questions.slice(i, i + n);
        current = `Câu ${batch.map((q) => q.so).join(', ')}: `;
        summary(`Đang hỏi câu ${batch.map((q) => q.so).join(', ')} (đợt ${i / n + 1}/${Math.ceil(questions.length / n)})`);
        batch.forEach((q) => { q.el.style.outline = '3px solid #2b7de9'; });
        const data = batch.map((q) => ({ so: q.so, cau_hoi: q.el.innerText, lua_chon: q.options.map((o, n) => `${n + 1}. ${o}`) }));
        const answers = await gemini('Trả lời các câu trắc nghiệm. "chon" là số thứ tự đáp án đúng; ghi 0 nếu là câu hỏi thông tin cá nhân/ý kiến. "dap_an" là nội dung đáp án. ' + RULE + JSON.stringify(data));
        batch.forEach((q) => {
          q.el.style.outline = '';
          const a = answers.find((x) => x.so === q.so);
          const radio = a && q.radios[a.chon - 1];
          const title = `${q.so}. ${q.title}`;
          const done = q.radios.find(isChecked);
          const why = (q.hasImg ? '⚠ Câu có hình, AI không xem được. ' : '') + (a?.giai_thich || '');
          if (done) {
            had.push(q.so);
            return addRow(title, 'Bạn đã chọn sẵn, giữ nguyên' + (radio && radio !== done ? `. Gemini gợi ý: ${q.options[a.chon - 1]}` : ''), why, '#8a6d00');
          }
          if (!radio || !a.chac || q.hasImg) {
            q.el.style.outline = '2px dashed #d98e00';
            return addRow(title, 'Chưa đánh: không chắc', why, '#b03a2e');
          }
          radio.click();
          marked.push(q.so);
          q.el.style.outline = '2px solid #0b6b5d';
          addRow(title, q.options[a.chon - 1], why, '#0b6b5d');
        });
      }
      summary('Xong. Kiểm tra lại rồi tự bấm Gửi/Tiếp.');
    } catch (e) {
      questions.forEach((q) => { if (/43, 125, 233|#2b7de9/.test(q.el.style.outline)) q.el.style.outline = ''; });
      summary(e.message);
    } finally {
      current = '';
    }
  }

  async function runDoc() {
    const id = location.pathname.match(/\/d\/([\w-]+)/)?.[1];
    if (!id) throw new Error('Hãy mở một file Google Docs');
    status.textContent = 'Đang đọc tài liệu...';
    const text = await request({ method: 'GET', url: `https://docs.google.com/document/d/${id}/export?format=txt` });
    status.textContent = 'Đang hỏi Gemini...';
    const answers = await gemini('Tìm các câu hỏi trắc nghiệm chỉ chọn 1 đáp án trong văn bản sau, bỏ qua loại khác. "so" là số câu, "chon" là thứ tự đáp án đúng, "dap_an" là chữ cái kèm nội dung đáp án. ' + RULE + '\n\n' + text);
    answers.forEach((a) => addRow('Câu ' + a.so, a.chac ? a.dap_an : 'Chưa chắc, không chọn', a.giai_thich, a.chac ? '#0b6b5d' : '#b03a2e'));
    const sure = answers.filter((a) => a.chac).map((a) => a.so);
    const unsure = answers.filter((a) => !a.chac).map((a) => a.so);
    status.textContent = `Phát hiện: ${answers.length} câu\nCó đáp án: ${sure.join(', ') || '-'}\nChưa chắc: ${unsure.join(', ') || '-'}`;
  }

  start.onclick = async () => {
    if (!GM_getValue('key', '')) askSetting('key', 'Dán Gemini API key:', '');
    if (!GM_getValue('key', '')) return;
    start.disabled = size.disabled = rescan.disabled = picker.disabled = true;
    list.textContent = '';
    show(true);
    try {
      try {
        status.textContent = await check();
      } catch (e) {
        if (!badKey(e)) throw e;
        askSetting('key', 'Key không dùng được. Dán lại key:', '');
        status.textContent = await check();
      }
      await (isForm ? runForm() : runDoc());
    } catch (e) {
      status.textContent = e.message;
    }
    start.disabled = size.disabled = rescan.disabled = picker.disabled = false;
  };

  // Vừa vào trang: quét trước
  show(true);
  check()
    .then((info) => { status.textContent = info + (isForm ? `\nPhát hiện: ${readForm().length} câu trên trang` : ''); })
    .catch((e) => { status.textContent = e.message; });
})();

function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'dropdowns') {
    return ContentService.createTextOutput(JSON.stringify(getDropdowns()))
      .setMimeType(ContentService.MimeType.JSON);
  }
  if (e && e.parameter && e.parameter.action === 'states') {
    return ContentService.createTextOutput(JSON.stringify(getStates()))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput(JSON.stringify({ error: 'unknown action' }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var fd = JSON.parse(e.postData.contents);
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    var result;
    try {
      result = fd.formType === 'intake' ? submitIntake(fd)
        : fd.formType === 'batch' ? submitBatch(fd) : submitForm(fd);
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
    return ContentService.createTextOutput(JSON.stringify(result))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ success: false, error: err.message }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function parseDecimal(val) {
  if (val === null || val === undefined || val === '') return 0;
  var s = String(val).trim();
  var dotIdx = s.lastIndexOf('.');
  var commaIdx = s.lastIndexOf(',');
  if (dotIdx > -1 && commaIdx > -1) {
    if (commaIdx > dotIdx) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (commaIdx > -1) {
    s = s.replace(',', '.');
  }
  return parseFloat(s) || 0;
}

// 實際填單時間 = 現在 - 距離填單過了多久（不受手機時鐘不準影響）
function filledAt(fd) {
  var age = Number(fd.ageMs);
  var maxAge = 90 * 24 * 60 * 60 * 1000;
  if (!(age > 0 && age <= maxAge)) age = 0;
  return new Date(Date.now() - age);
}

// 補上欄位標題（舊試算表沒有這一欄時）
function ensureHeader(sheet, col, title) {
  var cell = sheet.getRange(1, col);
  if (cell.getValue() === '') cell.setValue(title);
}

// 同一個送出編號已經寫過 → 補傳重送，不再寫第二筆
function alreadySaved(sheet, col, id) {
  var lastRow = sheet.getLastRow();
  if (!id || lastRow < 2) return false;
  return sheet.getRange(2, col, lastRow - 1, 1)
    .createTextFinder(id).matchEntireCell(true).findNext() !== null;
}

function getDropdowns() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const config = ss.getSheetByName('Config');
  const lastRow = config.getLastRow();
  if (lastRow < 2) return { warping: [], weaving: [], yarn: [] };
  const data = config.getRange(2, 1, lastRow - 1, 3).getValues();
  const list = readYarnList();
  return {
    warping: data.map(function(r) { return r[0]; }).filter(Boolean),
    weaving: data.map(function(r) { return r[1]; }).filter(Boolean),
    // 紗種以「紗號對照」分頁為準；那一頁讀不到才用 Config 的 C 欄
    yarn:    list.options.length ? list.options : data.map(function(r) { return r[2]; }).filter(Boolean)
  };
}

// ===== 紗清單（「紗號對照」分頁）=====
// 清單只是原則，不擋人。清單外的紗照樣寫進 Data，只在備註欄記「清單外紗種」。

// rows：不含標題的顯示文字，A 現場寫法、B 統一寫法、H 用途、J 清單狀態
function yarnList(rows) {
  var out = { options: [], listed: {}, alias: {} };
  rows.forEach(function (r) {
    var raw = String(r[0] || '').trim(), name = String(r[1] || '').trim() || raw, status = String(r[9] || '').trim();
    if (!raw || !status) return;
    out.alias[raw.toUpperCase()] = name;
    if (status !== '清單內') return;
    out.listed[name.toUpperCase()] = true;
    if (/底紗|單紗/.test(String(r[7] || '')) && out.options.indexOf(name) < 0) out.options.push(name);
  });
  return out;
}

function readYarnList() {
  try { return yarnList(readRows('紗號對照', 10)); }
  catch (e) { return yarnList([]); } // 清單讀不到不能影響填單
}

// 清單外 → 備註加一句；清單讀不到就不標
function yarnNote(list, yarn, note) {
  var y = unifyYarn(yarn), name = list.alias[y.toUpperCase()] || y;
  note = note || '';
  if (!y || !Object.keys(list.listed).length || list.listed[name.toUpperCase()]) return note;
  return (note ? note + '；' : '') + '清單外紗種';
}

function testGetDropdowns() {
  const result = getDropdowns();
  Logger.log('warping count: ' + result.warping.length);
  Logger.log('weaving count: ' + result.weaving.length);
  Logger.log('yarn count:    ' + result.yarn.length);
  Logger.log(JSON.stringify(result));
}

function submitForm(fd) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('Data');
  ensureHeader(sheet, 14, '送出編號');
  ensureHeader(sheet, 15, '備註');
  if (alreadySaved(sheet, 14, fd.id)) return { success: true, duplicate: true };
  const inOut = fd.docType === '2.盤頭領料上機' ? '出庫' : '入庫';
  const weight = fd.docType === '2.盤頭領料上機'
    ? -(Math.abs(parseDecimal(fd.weight)))
    : parseDecimal(fd.weight);
  sheet.appendRow([
    filledAt(fd),
    fd.dept,
    fd.docType,
    inOut,
    fd.worker,
    fd.yarn,
    fd.warpCount || '',
    fd.bobbinNo,
    weight,
    fd.length   || '',
    fd.lot      || '',
    fd.machine  || '',
    fd.scale    || '',
    fd.id       || '',
    yarnNote(readYarnList(), fd.yarn, '')
  ]);
  return { success: true };
}

function submitIntake(fd) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName('進料');
  if (!sheet) {
    sheet = ss.insertSheet('進料');
    sheet.appendRow(['時間戳記', '規格', '批號', '顏色', '箱數', '重量KG', '進廠日期', '位置', '課別', '送出編號']);
  }
  ensureHeader(sheet, 9, '課別');
  ensureHeader(sheet, 10, '送出編號');
  if (alreadySaved(sheet, 10, fd.id)) return { success: true, duplicate: true };
  sheet.appendRow([
    filledAt(fd),
    fd.spec,
    fd.intakeLot,
    fd.color,
    parseDecimal(fd.boxes),
    parseDecimal(fd.weight),
    fd.arrivalDate,
    fd.location,
    fd.dept || '',
    fd.id   || ''
  ]);
  return { success: true };
}

function testSubmitForm() {
  const sample = {
    dept:      '織一',
    docType:   '1.整經盤頭生產',
    worker:    '01507-Huỳnh Văn Khương黃文康',
    yarn:      '280D-NK',
    warpCount: '100',
    bobbinNo:  'B001',
    weight:    '5.5',
    length:    '1000',
    lot:       'L001',
    machine:   '',
    scale:     ''
  };
  const result = submitForm(sample);
  Logger.log(JSON.stringify(result));
}

// ===== 新版表單（new.html）用 =====

// 現場各種寫法 → 統一寫法（跟「紗號對照」分頁一致）；Excel 倉庫檔的分頁名稱也在這裡
var YARN_ALIAS = {
  '280D-NHS': '280D-HS', '280D.HYOSUNG': '280D-HS', '280D.NK': '280D-NK', '280D-80D': '280D/80D', '280D,170': '280D-OB',
  '200D-270Z-NHS': '200D-270Z-HS', '200D-HS': '200D-270Z-HS', '200D-270 HYOSUNG': '200D-270Z-HS', '200D-270 SR': '200D-270Z-SR',
  '200D-DST': '200D-350Z', '200D-350': '200D-350Z',
  '300-990': '300D-990', '300D 990': '300D-990', '0.22': 'PA 0.22', '0.23': 'PA 0.22', '0.16': 'PA 0.16'
};

function unifyYarn(y) {
  y = String(y == null ? '' : y).trim();
  return YARN_ALIAS[y.toUpperCase()] || y;
}

function normBobbin(s) {
  return String(s == null ? '' : s).toUpperCase().replace(/[-\s]/g, '');
}

function parseMachine(s) {
  var m = /^\s*(\d{1,3})\s*[\/\-]?\s*([PT]?)\s*$/i.exec(String(s == null ? '' : s));
  return m ? { m: String(+m[1]), s: m[2].toUpperCase() } : { m: '', s: '' };
}

// 用畫面上的文字判讀日期。回傳分鐘數（只拿來排先後）和 yyyy/mm/dd。
// 舊資料的 dd-mm-yy 被試算表當成 yy-mm-dd，所以兩碼開頭的照 日-月-年 讀。
function parseStamp(text) {
  var s = String(text == null ? '' : text).trim(), y, mo, d, h = 0, mi = 0, sec = 0;
  var a = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4}|\d{2})$/.exec(s);
  if (a) { y = +a[3] < 100 ? 2000 + (+a[3]) : +a[3]; mo = +a[2]; d = +a[1]; }
  else {
    a = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:\s+(上午|下午)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(s);
    if (!a) return null;
    y = +a[1]; mo = +a[2]; d = +a[3];
    if (a[5]) {
      h = +a[5]; mi = +a[6]; sec = +(a[7] || 0);
      if (a[4] === '下午' && h < 12) h += 12;
      if (a[4] === '上午' && h === 12) h = 0;
    }
  }
  function z(n) { return ('0' + n).slice(-2); }
  return { min: Date.UTC(y, mo - 1, d, h, mi, sec) / 60000, day: y + '/' + z(mo) + '/' + z(d) };
}

// 每個盤頭現在在哪：loc m＝機台上、f＝地上；kg＝整經或上機重量，退料後是剩餘重量
// dataRows／excelRows 都是不含標題的顯示文字
function computeStates(dataRows, excelRows) {
  var ev = [];
  dataRows.forEach(function (r, i) {
    var no = normBobbin(r[7]), t = parseStamp(r[0]), k = { '1': 'w', '2': 'l', '3': 'r' }[String(r[2]).charAt(0)];
    if (!no || !t || !k) return;
    var p = parseMachine(r[11]);
    ev.push({ no: no, k: k, min: t.min, day: t.day, i: i, kg: Math.abs(parseDecimal(r[8])), yarn: unifyYarn(r[5]),
      m: p.m, s: p.s, cnt: String(r[6] || ''), lot: String(r[10] || '') });
  });
  excelRows.forEach(function (r, i) {
    var no = normBobbin(r[0]), t = parseStamp(r[2]);
    if (!no || !t || r[11] !== '是') return;
    var p = parseMachine(r[1]);
    // Excel 只有日期，當作那天晚上
    ev.push({ no: no, k: 'l', min: t.min + 1368, day: t.day, i: i - 100000, kg: Math.abs(parseDecimal(r[5])), yarn: unifyYarn(r[10]),
      m: p.m, s: p.s, cnt: String(r[4] || ''), lot: '' });
  });
  ev.sort(function (a, b) { return a.min - b.min || a.i - b.i; });
  var S = {}, last = {};
  ev.forEach(function (e) {
    var o = S[e.no], p = last[e.no];
    // 先上機、一小時內才補登整經（重量一樣）→ 還在機台上，只補條數和批號
    if (e.k === 'w' && o && o.loc === 'm' && p.k === 'l' && e.min - p.min <= 60 && Math.abs(e.kg - o.kg) < 1.5) {
      o.cnt = o.cnt || e.cnt; o.lot = e.lot || o.lot;
      return;
    }
    var fresh = e.k === 'w' || !o;
    // 上機重量跟最近一次整經對不上，批號就不沿用
    var same = !fresh && (e.k === 'r' || Math.abs(e.kg - o.kg) < 1.5);
    S[e.no] = { loc: e.k === 'l' ? 'm' : 'f', kg: e.kg, yarn: e.yarn || (o ? o.yarn : ''), m: e.k === 'l' ? e.m : '', s: e.k === 'l' ? e.s : '',
      t: e.day, cnt: e.cnt || (same ? o.cnt : ''), lot: e.lot || (same ? o.lot : '') };
    last[e.no] = e;
  });
  return S;
}

function readRows(name, cols) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, cols).getDisplayValues();
}

function getStates() {
  return { ok: true, states: computeStates(readRows('Data', 14), readRows('上機紀錄_Excel補', 12)) };
}

// 新版一次送出可能有好幾筆（補登退料＋這一筆）。
// 每一筆有自己的編號，寫到一半斷掉再重送，只會補還沒寫的。
function submitBatch(fd) {
  var rows = fd.rows;
  if (!fd.id || !Array.isArray(rows) || !rows.length || rows.length > 20) return { success: false, error: 'bad rows' };
  var DOC = { w: '1.整經盤頭生產', l: '2.盤頭領料上機', r: '3.機上盤頭退料' };
  if (!rows.every(function (r) { return DOC[r.k] && r.no; })) return { success: false, error: 'bad row' };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Data');
  ensureHeader(sheet, 14, '送出編號');
  ensureHeader(sheet, 15, '備註');
  var end = filledAt(fd).getTime(), written = 0, list = readYarnList();
  rows.forEach(function (r, i) {
    var id = fd.id + '-' + (i + 1);
    if (alreadySaved(sheet, 14, id)) return;
    var kg = Math.abs(parseDecimal(r.kg));
    sheet.appendRow([
      new Date(end - (rows.length - 1 - i) * 1000), // 差一秒，先後才分得出來
      fd.dept,
      DOC[r.k],
      r.k === 'l' ? '出庫' : '入庫',
      fd.worker,
      r.yarn,
      r.cnt || '',
      r.no,
      r.k === 'l' ? -kg : kg,
      r.len || '',
      r.lot || '',
      r.m ? r.m + (r.s ? '/' + r.s : '') : '',
      r.scale || '',
      id,
      yarnNote(list, r.yarn, r.note)
    ]);
    written++;
  });
  return written ? { success: true } : { success: true, duplicate: true };
}

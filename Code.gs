function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'dropdowns') {
    return ContentService.createTextOutput(JSON.stringify(getDropdowns()))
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
      result = fd.formType === 'intake' ? submitIntake(fd) : submitForm(fd);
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
  return {
    warping: data.map(function(r) { return r[0]; }).filter(Boolean),
    weaving: data.map(function(r) { return r[1]; }).filter(Boolean),
    yarn:    data.map(function(r) { return r[2]; }).filter(Boolean)
  };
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
    fd.id       || ''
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

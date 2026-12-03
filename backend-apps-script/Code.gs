/**
 * MAKTABAH DIGITAL — BACKEND API (GOOGLE SHEETS + GOOGLE DRIVE)
 * Tempel kode ini di Google Sheets -> Extensions -> Apps Script -> Code.gs
 */

const DRIVE_FOLDER_ID = 'TEMPEL_ID_FOLDER_GOOGLE_DRIVE_ANDA_DI_SINI';

const SHEETS_SCHEMA = {
  users: ['id', 'name', 'email', 'passwordHash', 'role', 'status', 'createdAt'],
  books: ['id', 'title', 'author', 'category', 'pageCount', 'lastReadPage', 'pdfDriveFileId', 'pdfDriveUrl', 'createdAt'],
  pages: ['id', 'bookId', 'pageNum', 'extractedText', 'editedText', 'isEditedByAdmin', 'isLowText', 'updatedAt'],
  notes: ['id', 'userId', 'bookId', 'pageNum', 'content', 'updatedAt']
};

function ensureSheetsReady() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS_SCHEMA).forEach((name) => {
    let sheet = ss.getSheetByName(name);
    const headers = SHEETS_SCHEMA[name];
    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
    }
  });
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function readSheetObjects(sheetName) {
  ensureSheetsReady();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0];
  const rows = [];

  for (let r = 1; r < values.length; r++) {
    const obj = {};
    let hasId = false;
    for (let c = 0; c < headers.length; c++) {
      const key = String(headers[c]).trim();
      let val = values[r][c];
      if (key === 'pageNum' || key === 'pageCount' || key === 'lastReadPage') {
        val = Number(val) || 0;
      } else if (key === 'isEditedByAdmin' || key === 'isLowText') {
        val = val === true || String(val).toLowerCase() === 'true';
      } else {
        val = val === null || val === undefined ? '' : String(val);
      }
      if (key === 'id' && val !== '') hasId = true;
      obj[key] = val;
    }
    if (hasId) rows.push(obj);
  }
  return rows;
}

function upsertRow(sheetName, record) {
  ensureSheetsReady();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  const headers = SHEETS_SCHEMA[sheetName];
  const lastRow = sheet.getLastRow();

  const rowValues = headers.map((h) => {
    const v = record[h];
    return v === undefined || v === null ? '' : v;
  });

  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().map((r) => String(r[0]));
    const idx = ids.indexOf(String(record.id));
    if (idx >= 0) {
      sheet.getRange(idx + 2, 1, 1, headers.length).setValues([rowValues]);
      return record;
    }
  }
  sheet.appendRow(rowValues);
  return record;
}

function batchUpsertRows(sheetName, records) {
  ensureSheetsReady();
  if (!Array.isArray(records) || records.length === 0) return;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  const headers = SHEETS_SCHEMA[sheetName];
  const lastRow = sheet.getLastRow();

  const idToRow = new Map();
  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      idToRow.set(String(ids[i][0]), i + 2);
    }
  }

  const toAppend = [];
  records.forEach((rec) => {
    const rowValues = headers.map((h) => (rec[h] === undefined || rec[h] === null ? '' : rec[h]));
    const existingRow = idToRow.get(String(rec.id));
    if (existingRow) {
      sheet.getRange(existingRow, 1, 1, headers.length).setValues([rowValues]);
    } else {
      toAppend.push(rowValues);
    }
  });

  if (toAppend.length > 0) {
    const startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, toAppend.length, headers.length).setValues(toAppend);
  }
}

function deleteRowById(sheetName, id) {
  ensureSheetsReady();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(sheetName);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return false;

  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().map((r) => String(r[0]));
  const idx = ids.indexOf(String(id));
  if (idx >= 0) {
    sheet.deleteRow(idx + 2);
    return true;
  }
  return false;
}

function deletePagesByBookId(bookId) {
  ensureSheetsReady();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('pages');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const bookIds = sheet.getRange(2, 2, lastRow - 1, 1).getValues().map((r) => String(r[0]));
  for (let i = bookIds.length - 1; i >= 0; i--) {
    if (bookIds[i] === String(bookId)) {
      sheet.deleteRow(i + 2);
    }
  }
}

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'ping';
    if (action === 'ping') {
      ensureSheetsReady();
      return jsonResponse({ ok: true, message: 'Maktabah Cloud API aktif.' });
    }
    if (action === 'getAll') {
      const store = e.parameter.store;
      if (!SHEETS_SCHEMA[store]) {
        return jsonResponse({ ok: false, error: 'Nama tabel tidak valid.' });
      }
      return jsonResponse({ ok: true, data: readSheetObjects(store) });
    }
    return jsonResponse({ ok: false, error: 'Aksi GET tidak dikenal.' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = payload.action;

    if (action === 'put') {
      const { store, record } = payload;
      if (!SHEETS_SCHEMA[store] || !record || !record.id) {
        return jsonResponse({ ok: false, error: 'Data put tidak valid.' });
      }
      const saved = upsertRow(store, record);
      return jsonResponse({ ok: true, data: saved });
    }

    if (action === 'batchPut') {
      const { store, records } = payload;
      if (!SHEETS_SCHEMA[store]) {
        return jsonResponse({ ok: false, error: 'Tabel tidak valid.' });
      }
      batchUpsertRows(store, records || []);
      return jsonResponse({ ok: true });
    }

    if (action === 'delete') {
      const { store, id } = payload;
      if (!SHEETS_SCHEMA[store] || !id) {
        return jsonResponse({ ok: false, error: 'Parameter delete tidak valid.' });
      }
      deleteRowById(store, id);
      if (store === 'books') {
        deletePagesByBookId(id);
      }
      return jsonResponse({ ok: true });
    }

    if (action === 'uploadPdf') {
      const { fileName, base64Data, mimeType } = payload;
      if (!base64Data) {
        return jsonResponse({ ok: false, error: 'Data PDF kosong.' });
      }
      const bytes = Utilities.base64Decode(base64Data);
      const blob = Utilities.newBlob(bytes, mimeType || 'application/pdf', fileName || 'kitab.pdf');
      const folder = DRIVE_FOLDER_ID && DRIVE_FOLDER_ID !== 'TEMPEL_ID_FOLDER_GOOGLE_DRIVE_ANDA_DI_SINI'
        ? DriveApp.getFolderById(DRIVE_FOLDER_ID)
        : DriveApp.getRootFolder();
      const file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      const fileId = file.getId();
      const previewUrl = `https://drive.google.com/file/d/${fileId}/preview`;
      return jsonResponse({
        ok: true,
        fileId: fileId,
        pdfDriveUrl: previewUrl
      });
    }

    return jsonResponse({ ok: false, error: 'Aksi POST tidak dikenal.' });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

const SESSION_KEY = 'maktabah_cloud_session_v1';
const PDFJS_PRIMARY = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_PRIMARY_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const PDFJS_FALLBACK = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js';
const PDFJS_FALLBACK_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

const state = {
  apiUrl: (window.MAKTABAH_CONFIG && window.MAKTABAH_CONFIG.APPS_SCRIPT_URL) || '',
  cloudReady: false,
  currentUser: null,
  books: [],
  pagesByBook: new Map(),
  notesByKey: new Map(),
  users: [],
  selectedBookId: null,
  currentPage: 1,
  viewMode: 'compare',
  selectedCategory: 'Semua',
  searchQuery: '',
  memberFilter: 'all',
  undoStackByPage: new Map(),
  cancelUploadFlag: false,
  isUploading: false
};

function isApiConfigured() {
  return typeof state.apiUrl === 'string' &&
    state.apiUrl.startsWith('https://script.google.com/') &&
    !state.apiUrl.includes('TEMPEL_URL');
}

async function apiGet(params) {
  if (!isApiConfigured()) {
    throw new Error('URL Google Apps Script belum diisi di assets/config.js');
  }
  const url = new URL(state.apiUrl);
  Object.keys(params || {}).forEach((k) => url.searchParams.set(k, params[k]));
  const res = await fetch(url.toString(), { method: 'GET' });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Permintaan GET gagal');
  return data;
}

async function apiPost(body) {
  if (!isApiConfigured()) {
    throw new Error('URL Google Apps Script belum diisi di assets/config.js');
  }
  const res = await fetch(state.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Permintaan POST gagal');
  return data;
}

async function cloudGetAll(store) {
  const res = await apiGet({ action: 'getAll', store });
  return res.data || [];
}

async function cloudPut(store, record) {
  await apiPost({ action: 'put', store, record });
  return record;
}

async function cloudBatchPut(store, records) {
  await apiPost({ action: 'batchPut', store, records });
}

async function cloudDelete(store, id) {
  await apiPost({ action: 'delete', store, id });
}

async function sha256Hex(text) {
  const buf = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function seedSecretAdminIfNeeded() {
  const users = await cloudGetAll('users');
  const hasAdmin = users.some((u) => u.role === 'admin');
  if (!hasAdmin) {
    const adminHash = await sha256Hex('AdminMaktabah#2026');
    await cloudPut('users', {
      id: 'user-admin-single',
      name: 'Admin Maktabah',
      email: 'admin@maktabah.local',
      passwordHash: adminHash,
      role: 'admin',
      status: 'active',
      createdAt: new Date().toISOString()
    });
  }
}

function showAuthAlert(type, message) {
  const el = document.getElementById('auth-alert');
  el.className = `alert ${type}`;
  el.textContent = message;
  el.classList.remove('hidden');
}

function hideAuthAlert() {
  const el = document.getElementById('auth-alert');
  el.classList.add('hidden');
  el.textContent = '';
}

function persistSession(user, remember) {
  const payload = JSON.stringify({ userId: user.id, at: Date.now() });
  sessionStorage.setItem(SESSION_KEY, payload);
  if (remember) localStorage.setItem(SESSION_KEY, payload);
  else localStorage.removeItem(SESSION_KEY);
}

function clearSession() {
  sessionStorage.removeItem(SESSION_KEY);
  localStorage.removeItem(SESSION_KEY);
}

async function restoreSession() {
  const raw = sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY);
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw);
    const users = await cloudGetAll('users');
    const found = users.find((u) => u.id === parsed.userId);
    if (found && found.status === 'active') {
      state.currentUser = found;
      return true;
    }
  } catch (_) {
    clearSession();
  }
  return false;
}

function applyRoleVisibility() {
  const isAdmin = state.currentUser && state.currentUser.role === 'admin';
  document.querySelectorAll('.admin-only').forEach((el) => {
    el.classList.toggle('hidden', !isAdmin);
  });
}

async function enterMaktabahPage() {
  hideAuthAlert();
  document.getElementById('auth-page').classList.add('hidden');
  document.getElementById('maktabah-page').classList.remove('hidden');
  applyRoleVisibility();

  const u = state.currentUser;
  document.getElementById('session-info').textContent =
    `${u.name} (${u.email}) • Peran: ${u.role === 'admin' ? 'Admin' : 'Anggota'} • Cloud Aktif`;

  await loadAllCloudData();
  renderCatalog();
  updatePendingBadge();
  ensurePdfJsLoaded();
}

function showLoginPage() {
  state.currentUser = null;
  state.selectedBookId = null;
  document.getElementById('maktabah-page').classList.add('hidden');
  document.getElementById('auth-page').classList.remove('hidden');
  document.getElementById('login-form').reset();
}

async function loadAllCloudData() {
  const [users, books, allPages, allNotes] = await Promise.all([
    cloudGetAll('users'),
    cloudGetAll('books'),
    cloudGetAll('pages'),
    cloudGetAll('notes')
  ]);

  state.users = users;
  state.books = books.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  state.pagesByBook.clear();
  for (const p of allPages) {
    if (!state.pagesByBook.has(p.bookId)) state.pagesByBook.set(p.bookId, []);
    state.pagesByBook.get(p.bookId).push(p);
  }
  for (const arr of state.pagesByBook.values()) {
    arr.sort((a, b) => Number(a.pageNum) - Number(b.pageNum));
  }

  state.notesByKey.clear();
  for (const n of allNotes) {
    if (state.currentUser && n.userId === state.currentUser.id) {
      state.notesByKey.set(`${n.bookId}::${n.pageNum}`, n);
    }
  }
}

function updatePendingBadge() {
  const badge = document.getElementById('pending-badge');
  const pendingCount = state.users.filter((u) => u.role !== 'admin' && u.status === 'pending').length;
  if (pendingCount > 0) {
    badge.textContent = String(pendingCount);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Gagal memuat skrip: ${src}`));
    document.head.appendChild(s);
  });
}

async function ensurePdfJsLoaded() {
  if (window.pdfjsLib) {
    document.getElementById('pdfjs-banner').classList.add('hidden');
    return true;
  }
  const banner = document.getElementById('pdfjs-banner');
  const bannerText = document.getElementById('pdfjs-banner-text');
  banner.classList.remove('hidden');
  bannerText.textContent = 'Memuat PDF.js 3.11.174...';

  try {
    await loadScript(PDFJS_PRIMARY);
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_PRIMARY_WORKER;
    banner.classList.add('hidden');
    return true;
  } catch (_) {
    try {
      await loadScript(PDFJS_FALLBACK);
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_FALLBACK_WORKER;
      banner.classList.add('hidden');
      return true;
    } catch (_) {
      bannerText.textContent = 'Gagal memuat PDF.js dari CDN. Periksa internet lalu klik Coba Muat Ulang.';
      return false;
    }
  }
}

function extractLayoutTextFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const entries = items
    .filter((it) => typeof it.str === 'string' && it.str.length > 0)
    .map((it) => {
      const tr = it.transform || [1, 0, 0, 1, 0, 0];
      return {
        str: it.str,
        x: tr[4] || 0,
        y: tr[5] || 0,
        hasEOL: Boolean(it.hasEOL)
      };
    });

  entries.sort((a, b) => {
    const dy = b.y - a.y;
    if (Math.abs(dy) > 4) return dy;
    return a.x - b.x;
  });

  const lines = [];
  let currentLine = [];
  let currentY = null;

  for (const item of entries) {
    if (currentY === null || Math.abs(item.y - currentY) <= 4) {
      currentLine.push(item);
      if (currentY === null) currentY = item.y;
    } else {
      lines.push(currentLine);
      currentLine = [item];
      currentY = item.y;
    }
    if (item.hasEOL) {
      lines.push(currentLine);
      currentLine = [];
      currentY = null;
    }
  }
  if (currentLine.length > 0) lines.push(currentLine);

  const builtLines = lines.map((line) => {
    const joinedRaw = line.map((i) => i.str).join(' ');
    const isRtl = /[؀-ۿ]/.test(joinedRaw);
    const sorted = [...line].sort((a, b) => (isRtl ? b.x - a.x : a.x - b.x));
    return sorted.map((i) => i.str).join(' ').replace(/\s+/g, ' ').trim();
  }).filter(Boolean);

  let text = builtLines.join('
');
  text = text.replace(/([A-Za-zÀ-ɏ])-[
]+\s*([A-Za-zÀ-ɏ])/g, '$1$2');
  text = text.replace(/[ 	]{2,}/g, ' ');
  text = text.replace(/
{3,}/g, '

');
  return text.trim();
}

function cleanSpacingAndLines(raw) {
  return String(raw || '')
    .replace(/
/g, '
')
    .replace(/[ 	]+/g, ' ')
    .replace(/ *
 */g, '
')
    .replace(/
{3,}/g, '

')
    .trim();
}

function fixPunctuationAndHarakat(raw) {
  let out = String(raw || '');
  out = out.replace(/[ً-ٰٟ]{2,}/g, (m) => m[0]);
  out = out.replace(/\s+([,.;:!?،؛؟])/g, '$1');
  out = out.replace(/([,.;:!?،؛؟])(?=[^\s
"'”’\)\]])/g, '$1 ');
  out = out.replace(/[ 	]{2,}/g, ' ');
  return out.trim();
}

function renderCatalog() {
  const categories = ['Semua', ...new Set(state.books.map((b) => b.category || 'Umum'))];
  const filterWrap = document.getElementById('category-filters');
  filterWrap.innerHTML = '';
  for (const cat of categories) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip ${state.selectedCategory === cat ? 'active' : ''}`;
    btn.textContent = cat;
    btn.onclick = () => {
      state.selectedCategory = cat;
      renderCatalog();
    };
    filterWrap.appendChild(btn);
  }

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.books.filter((b) => {
    const matchCat = state.selectedCategory === 'Semua' || (b.category || 'Umum') === state.selectedCategory;
    const matchQuery = !q ||
      (b.title || '').toLowerCase().includes(q) ||
      (b.author || '').toLowerCase().includes(q) ||
      (b.category || '').toLowerCase().includes(q);
    return matchCat && matchQuery;
  });

  document.getElementById('book-count').textContent = `${filtered.length} kitab`;
  const listEl = document.getElementById('book-list');
  listEl.innerHTML = '';

  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="muted-sm">Belum ada kitab yang cocok.</div>';
    return;
  }

  for (const book of filtered) {
    const pages = state.pagesByBook.get(book.id) || [];
    const total = Math.max(Number(book.pageCount) || pages.length || 1, 1);

    const item = document.createElement('div');
    item.className = `book-item ${state.selectedBookId === book.id ? 'active' : ''}`;
    item.innerHTML = `
      <div class="book-item-title">${escapeHtml(book.title)}</div>
      <div class="book-item-meta">${escapeHtml(book.author || 'Tanpa Penulis')} • ${escapeHtml(book.category || 'Umum')} • ${total} hal</div>
    `;
    item.onclick = () => selectBook(book.id);
    listEl.appendChild(item);
  }
}

async function selectBook(bookId) {
  const book = state.books.find((b) => b.id === bookId);
  if (!book) return;

  state.selectedBookId = book.id;
  state.currentPage = 1;

  renderCatalog();
  document.getElementById('empty-reader').classList.add('hidden');
  document.getElementById('active-reader').classList.remove('hidden');
  document.getElementById('reader-book-title').textContent = book.title;
  document.getElementById('reader-book-meta').textContent = `${book.author || 'Tanpa Penulis'} • Fan: ${book.category || 'Umum'}`;

  const iframe = document.getElementById('pdf-drive-iframe');
  const placeholder = document.getElementById('pdf-placeholder');
  const openTabBtn = document.getElementById('btn-open-drive-tab');

  if (book.pdfDriveUrl) {
    iframe.src = book.pdfDriveUrl;
    iframe.classList.remove('hidden');
    placeholder.classList.add('hidden');
    openTabBtn.href = book.pdfDriveUrl;
    openTabBtn.classList.remove('hidden');
  } else {
    iframe.src = 'about:blank';
    iframe.classList.add('hidden');
    placeholder.classList.remove('hidden');
    openTabBtn.classList.add('hidden');
  }

  await renderCurrentPage();
}

function getActivePageRecord(bookId, pageNum) {
  const pages = state.pagesByBook.get(bookId) || [];
  return pages.find((p) => Number(p.pageNum) === Number(pageNum)) || {
    id: `${bookId}-p-${pageNum}`,
    bookId,
    pageNum,
    extractedText: '',
    editedText: '',
    isEditedByAdmin: false,
    isLowText: true
  };
}

function getDisplayPageText(pageRec) {
  if (pageRec.isEditedByAdmin && typeof pageRec.editedText === 'string') {
    return pageRec.editedText;
  }
  return pageRec.extractedText || '';
}

async function renderCurrentPage() {
  const book = state.books.find((b) => b.id === state.selectedBookId);
  if (!book) return;

  const totalPages = Math.max(Number(book.pageCount) || (state.pagesByBook.get(book.id) || []).length || 1, 1);
  state.currentPage = Math.min(Math.max(state.currentPage, 1), totalPages);

  document.getElementById('page-indicator').textContent = `Hal ${state.currentPage} / ${totalPages}`;
  document.getElementById('btn-prev-page').disabled = state.currentPage <= 1;
  document.getElementById('btn-next-page').disabled = state.currentPage >= totalPages;

  const pageRec = getActivePageRecord(book.id, state.currentPage);
  const textVal = getDisplayPageText(pageRec);

  const badgesEl = document.getElementById('page-badges');
  badgesEl.innerHTML = '';
  if (pageRec.isEditedByAdmin) {
    badgesEl.innerHTML += '<span class="tag tag-edited">Diedit Admin</span>';
  }
  if (pageRec.isLowText) {
    badgesEl.innerHTML += '<span class="tag tag-scan">[Scan / Teks Minim]</span>';
  }

  applyReaderModeAndDirection(textVal);

  const textViewer = document.getElementById('text-viewer');
  textViewer.textContent = textVal || '(Tidak ada teks pada halaman ini)';
  document.getElementById('char-count-label').textContent = `${textVal.length} karakter`;

  const isAdmin = state.currentUser && state.currentUser.role === 'admin';
  const adminBox = document.getElementById('admin-editor-box');
  adminBox.classList.toggle('hidden', !isAdmin);
  if (isAdmin) {
    document.getElementById('admin-text-editor').value = textVal;
    document.getElementById('admin-text-editor').dir = textViewer.dir;
    updateUndoButton();
    document.getElementById('editor-status').textContent = `Mengoreksi Halaman ${state.currentPage}`;
  }

  const noteKey = `${book.id}::${state.currentPage}`;
  const noteObj = state.notesByKey.get(noteKey);
  document.getElementById('mutholaah-note-input').value = noteObj ? noteObj.content : '';
  document.getElementById('note-status').textContent = noteObj
    ? `Tersimpan (${new Date(noteObj.updatedAt).toLocaleString('id-ID')})`
    : 'Belum ada catatan pada halaman ini.';
}

function applyReaderModeAndDirection(sampleText) {
  const stage = document.getElementById('reader-stage');
  const pdfPane = document.getElementById('pdf-pane');
  const textPane = document.getElementById('text-pane');

  document.getElementById('mode-pdf').classList.toggle('active', state.viewMode === 'pdf');
  document.getElementById('mode-text').classList.toggle('active', state.viewMode === 'text');
  document.getElementById('mode-compare').classList.toggle('active', state.viewMode === 'compare');

  stage.classList.toggle('single-pane', state.viewMode !== 'compare');
  pdfPane.classList.toggle('hidden', state.viewMode === 'text');
  textPane.classList.toggle('hidden', state.viewMode === 'pdf');

  const dirPref = document.getElementById('dir-mode-select').value;
  let computedDir = 'ltr';
  if (dirPref === 'rtl') computedDir = 'rtl';
  else if (dirPref === 'ltr') computedDir = 'ltr';
  else computedDir = /[؀-ۿ]/.test(sampleText) ? 'rtl' : 'ltr';

  document.getElementById('text-viewer').dir = computedDir;
}

function pushUndo(pageId, prevText) {
  if (!state.undoStackByPage.has(pageId)) state.undoStackByPage.set(pageId, []);
  state.undoStackByPage.get(pageId).push(prevText);
  updateUndoButton();
}

function updateUndoButton() {
  const book = state.books.find((b) => b.id === state.selectedBookId);
  const btn = document.getElementById('btn-undo-text');
  const countSpan = document.getElementById('undo-count');
  if (!book) {
    btn.disabled = true;
    countSpan.textContent = '0';
    return;
  }
  const pageRec = getActivePageRecord(book.id, state.currentPage);
  const stack = state.undoStackByPage.get(pageRec.id) || [];
  countSpan.textContent = String(stack.length);
  btn.disabled = stack.length === 0;
}

async function saveEditedPageText(newText, statusMsg) {
  const book = state.books.find((b) => b.id === state.selectedBookId);
  if (!book || !state.currentUser || state.currentUser.role !== 'admin') return;

  const saveBtn = document.getElementById('btn-save-page-text');
  saveBtn.disabled = true;
  document.getElementById('editor-status').textContent = 'Menyimpan ke Google Sheets...';

  try {
    const pageRec = getActivePageRecord(book.id, state.currentPage);
    const currentVal = getDisplayPageText(pageRec);
    if (currentVal !== newText) {
      pushUndo(pageRec.id, currentVal);
    }

    const nonSpaceLen = newText.replace(/\s+/g, '').length;
    const updated = {
      ...pageRec,
      editedText: newText,
      isEditedByAdmin: true,
      isLowText: nonSpaceLen < 25,
      updatedAt: new Date().toISOString()
    };

    await cloudPut('pages', updated);
    const pages = state.pagesByBook.get(book.id) || [];
    const idx = pages.findIndex((p) => p.id === updated.id);
    if (idx >= 0) pages[idx] = updated;
    else pages.push(updated);
    pages.sort((a, b) => Number(a.pageNum) - Number(b.pageNum));
    state.pagesByBook.set(book.id, pages);

    await renderCurrentPage();
    document.getElementById('editor-status').textContent = statusMsg || 'Perubahan teks tersimpan ke Google Sheets.';
  } catch (err) {
    document.getElementById('editor-status').textContent = `Gagal menyimpan: ${err.message}`;
  } finally {
    saveBtn.disabled = false;
  }
}

function arrayBufferToBase64(buffer) {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, sub);
  }
  return btoa(binary);
}

async function handlePdfUploadSubmit(e) {
  e.preventDefault();
  if (!state.currentUser || state.currentUser.role !== 'admin') return;

  const fileInput = document.getElementById('pdf-file-input');
  const file = fileInput.files && fileInput.files[0];
  if (!file) return;

  const loaded = await ensurePdfJsLoaded();
  if (!loaded || !window.pdfjsLib) {
    alert('PDF.js belum siap. Silakan klik Coba Muat Ulang PDF.js terlebih dahulu.');
    return;
  }

  const title = document.getElementById('pdf-title-input').value.trim() || file.name.replace(/\.pdf$/i, '');
  const author = document.getElementById('pdf-author-input').value.trim();
  const category = document.getElementById('pdf-category-input').value.trim() || 'Umum';
  const alsoUploadDrive = document.getElementById('pdf-also-upload-drive').checked;

  closeModal('upload-modal');
  state.cancelUploadFlag = false;
  state.isUploading = true;

  const progressBox = document.getElementById('upload-progress-box');
  const progressBar = document.getElementById('upload-progress-bar');
  const progressLabel = document.getElementById('upload-progress-label');
  progressBox.classList.remove('hidden');
  progressBar.style.width = '5%';
  progressLabel.textContent = `Membaca file "${file.name}"...`;

  try {
    const bookId = `book-${Date.now()}`;
    const arrayBuffer = await file.arrayBuffer();
    const pdfDoc = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const numPages = pdfDoc.numPages || 1;
    const extractedPages = [];

    for (let p = 1; p <= numPages; p++) {
      if (state.cancelUploadFlag) {
        progressBox.classList.add('hidden');
        state.isUploading = false;
        return;
      }
      const page = await pdfDoc.getPage(p);
      const content = await page.getTextContent();
      const extractedText = extractLayoutTextFromItems(content.items);
      const nonSpaceLen = extractedText.replace(/\s+/g, '').length;

      extractedPages.push({
        id: `${bookId}-p-${p}`,
        bookId,
        pageNum: p,
        extractedText,
        editedText: '',
        isEditedByAdmin: false,
        isLowText: nonSpaceLen < 25,
        updatedAt: new Date().toISOString()
      });

      const pct = Math.round((p / numPages) * 65);
      progressBar.style.width = `${pct}%`;
      progressLabel.textContent = `Mengekstrak teks halaman ${p} dari ${numPages}...`;
    }

    let pdfDriveFileId = '';
    let pdfDriveUrl = '';

    if (alsoUploadDrive) {
      progressBar.style.width = '75%';
      progressLabel.textContent = 'Mengunggah PDF ke Google Drive...';
      const base64Data = arrayBufferToBase64(arrayBuffer);
      const driveRes = await apiPost({
        action: 'uploadPdf',
        fileName: file.name,
        mimeType: 'application/pdf',
        base64Data
      });
      pdfDriveFileId = driveRes.fileId || '';
      pdfDriveUrl = driveRes.pdfDriveUrl || '';
    }

    progressBar.style.width = '88%';
    progressLabel.textContent = 'Menyimpan metadata kitab dan teks halaman ke Google Sheets...';

    const bookRecord = {
      id: bookId,
      title,
      author,
      category,
      pageCount: numPages,
      lastReadPage: 1,
      pdfDriveFileId,
      pdfDriveUrl,
      createdAt: new Date().toISOString()
    };

    await cloudPut('books', bookRecord);
    const chunkSize = 25;
    for (let i = 0; i < extractedPages.length; i += chunkSize) {
      await cloudBatchPut('pages', extractedPages.slice(i, i + chunkSize));
    }

    progressBar.style.width = '100%';
    document.getElementById('upload-pdf-form').reset();
    document.getElementById('pdf-category-input').value = 'Umum';
    document.getElementById('pdf-also-upload-drive').checked = true;

    await loadAllCloudData();
    renderCatalog();
    await selectBook(bookId);
  } catch (err) {
    alert(`Gagal mengunggah kitab ke cloud: ${err.message}`);
  } finally {
    state.isUploading = false;
    progressBox.classList.add('hidden');
  }
}

async function handleManualBookSubmit(e) {
  e.preventDefault();
  if (!state.currentUser || state.currentUser.role !== 'admin') return;

  const title = document.getElementById('manual-title-input').value.trim();
  const author = document.getElementById('manual-author-input').value.trim();
  const category = document.getElementById('manual-category-input').value.trim() || 'Umum';
  const pdfDriveUrl = document.getElementById('manual-drive-url-input').value.trim();
  const rawPages = document.getElementById('manual-pages-input').value;

  const chunks = rawPages.split(/?
---?
/).map((s) => s.trim());
  const pageChunks = chunks.length > 0 ? chunks : [''];
  const bookId = `book-manual-${Date.now()}`;

  try {
    const bookRecord = {
      id: bookId,
      title,
      author,
      category,
      pageCount: pageChunks.length,
      lastReadPage: 1,
      pdfDriveFileId: '',
      pdfDriveUrl,
      createdAt: new Date().toISOString()
    };

    await cloudPut('books', bookRecord);

    const pageRecords = pageChunks.map((txt, i) => ({
      id: `${bookId}-p-${i + 1}`,
      bookId,
      pageNum: i + 1,
      extractedText: txt,
      editedText: txt,
      isEditedByAdmin: true,
      isLowText: txt.replace(/\s+/g, '').length < 25,
      updatedAt: new Date().toISOString()
    }));

    await cloudBatchPut('pages', pageRecords);

    closeModal('manual-modal');
    document.getElementById('manual-book-form').reset();
    document.getElementById('manual-category-input').value = 'Umum';

    await loadAllCloudData();
    renderCatalog();
    await selectBook(bookId);
  } catch (err) {
    alert(`Gagal menyimpan naskah ke cloud: ${err.message}`);
  }
}

function renderMembersTable() {
  const tbody = document.getElementById('members-table-body');
  tbody.innerHTML = '';

  const filtered = state.users.filter((u) => {
    if (state.memberFilter === 'all') return true;
    return u.status === state.memberFilter;
  });

  for (const u of filtered) {
    const tr = document.createElement('tr');
    const isAdminAccount = u.role === 'admin';
    tr.innerHTML = `
      <td>${escapeHtml(u.name)}</td>
      <td>${escapeHtml(u.email)}</td>
      <td>${escapeHtml(u.role)}</td>
      <td><strong>${escapeHtml(u.status)}</strong></td>
      <td>
        ${isAdminAccount ? '<span class="muted-sm">Akun Admin Utama</span>' : `
          <button type="button" class="btn btn-primary sm" data-action="active" data-uid="${u.id}">Setujui</button>
          <button type="button" class="btn btn-outline sm" data-action="rejected" data-uid="${u.id}">Tolak</button>
          <button type="button" class="btn btn-danger sm" data-action="delete" data-uid="${u.id}">Hapus</button>
        `}
      </td>
    `;
    tbody.appendChild(tr);
  }

  tbody.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.onclick = async () => {
      const uid = btn.getAttribute('data-uid');
      const act = btn.getAttribute('data-action');
      const target = state.users.find((x) => x.id === uid);
      if (!target) return;

      btn.disabled = true;
      try {
        if (act === 'delete') {
          await cloudDelete('users', uid);
        } else {
          target.status = act;
          await cloudPut('users', target);
        }
        state.users = await cloudGetAll('users');
        updatePendingBadge();
        renderMembersTable();
      } catch (err) {
        alert(`Gagal memperbarui anggota: ${err.message}`);
      }
    };
  });
}

function downloadTxtFile(filename, content) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (m) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[m]));
}

function bindEvents() {
  document.getElementById('tab-login').onclick = () => {
    hideAuthAlert();
    document.getElementById('tab-login').classList.add('active');
    document.getElementById('tab-register').classList.remove('active');
    document.getElementById('login-form').classList.remove('hidden');
    document.getElementById('register-form').classList.add('hidden');
  };

  document.getElementById('tab-register').onclick = () => {
    hideAuthAlert();
    document.getElementById('tab-register').classList.add('active');
    document.getElementById('tab-login').classList.remove('active');
    document.getElementById('register-form').classList.remove('hidden');
    document.getElementById('login-form').classList.add('hidden');
  };

  document.getElementById('toggle-password').onclick = () => {
    const inp = document.getElementById('login-password');
    const isPass = inp.type === 'password';
    inp.type = isPass ? 'text' : 'password';
    document.getElementById('toggle-password').textContent = isPass ? 'Sembunyi' : 'Lihat';
  };

  document.getElementById('login-form').onsubmit = async (e) => {
    e.preventDefault();
    hideAuthAlert();
    const btn = document.getElementById('btn-login-submit');
    btn.disabled = true;

    try {
      const identity = document.getElementById('login-identity').value.trim().toLowerCase();
      const password = document.getElementById('login-password').value;
      const remember = document.getElementById('login-remember').checked;

      const users = await cloudGetAll('users');
      const user = users.find((u) =>
        (u.email || '').toLowerCase() === identity || (u.name || '').toLowerCase() === identity
      );

      if (!user) {
        showAuthAlert('error', 'Akun tidak ditemukan di Google Sheets.');
        return;
      }

      const inputHash = await sha256Hex(password);
      if (inputHash !== user.passwordHash) {
        showAuthAlert('error', 'Kata sandi salah.');
        return;
      }

      if (user.status === 'pending') {
        showAuthAlert('info', 'Akun Anda masih berstatus pending. Tunggu verifikasi admin.');
        return;
      }

      if (user.status === 'rejected') {
        showAuthAlert('error', 'Pendaftaran akun Anda ditolak oleh admin.');
        return;
      }

      state.currentUser = user;
      persistSession(user, remember);
      await enterMaktabahPage();
    } catch (err) {
      showAuthAlert('error', err.message);
    } finally {
      btn.disabled = false;
    }
  };

  document.getElementById('register-form').onsubmit = async (e) => {
    e.preventDefault();
    hideAuthAlert();
    const btn = document.getElementById('btn-register-submit');
    btn.disabled = true;

    try {
      const name = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim().toLowerCase();
      const password = document.getElementById('reg-password').value;

      const users = await cloudGetAll('users');
      if (users.some((u) => (u.email || '').toLowerCase() === email)) {
        showAuthAlert('error', 'Email sudah terdaftar.');
        return;
      }

      const newUser = {
        id: `user-${Date.now()}`,
        name,
        email,
        passwordHash: await sha256Hex(password),
        role: 'umum',
        status: 'pending',
        createdAt: new Date().toISOString()
      };

      await cloudPut('users', newUser);
      document.getElementById('register-form').reset();
      showAuthAlert('success', 'Pendaftaran tersimpan ke Google Sheets dengan status pending. Silakan tunggu verifikasi admin.');
    } catch (err) {
      showAuthAlert('error', err.message);
    } finally {
      btn.disabled = false;
    }
  };

  document.getElementById('btn-sync-now').onclick = async () => {
    await loadAllCloudData();
    renderCatalog();
    updatePendingBadge();
    if (state.selectedBookId) await renderCurrentPage();
  };

  document.getElementById('btn-logout').onclick = () => {
    clearSession();
    showLoginPage();
  };

  document.getElementById('btn-retry-pdfjs').onclick = () => ensurePdfJsLoaded();
  document.getElementById('btn-cancel-upload').onclick = () => { state.cancelUploadFlag = true; };

  document.getElementById('btn-open-upload').onclick = () => openModal('upload-modal');
  document.getElementById('btn-open-manual').onclick = () => openModal('manual-modal');
  document.getElementById('btn-open-members').onclick = async () => {
    state.users = await cloudGetAll('users');
    renderMembersTable();
    openModal('members-modal');
  };

  document.querySelectorAll('.close-modal, [data-close]').forEach((el) => {
    el.onclick = () => {
      const targetId = el.getAttribute('data-close');
      if (targetId) closeModal(targetId);
    };
  });

  document.querySelectorAll('#member-filter-group .chip').forEach((chip) => {
    chip.onclick = () => {
      document.querySelectorAll('#member-filter-group .chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.memberFilter = chip.getAttribute('data-member-filter');
      renderMembersTable();
    };
  });

  document.getElementById('search-books').oninput = (e) => {
    state.searchQuery = e.target.value;
    renderCatalog();
  };

  document.getElementById('upload-pdf-form').onsubmit = handlePdfUploadSubmit;
  document.getElementById('manual-book-form').onsubmit = handleManualBookSubmit;

  document.getElementById('mode-pdf').onclick = async () => { state.viewMode = 'pdf'; await renderCurrentPage(); };
  document.getElementById('mode-text').onclick = async () => { state.viewMode = 'text'; await renderCurrentPage(); };
  document.getElementById('mode-compare').onclick = async () => { state.viewMode = 'compare'; await renderCurrentPage(); };

  document.getElementById('btn-prev-page').onclick = async () => { state.currentPage -= 1; await renderCurrentPage(); };
  document.getElementById('btn-next-page').onclick = async () => { state.currentPage += 1; await renderCurrentPage(); };

  document.getElementById('paper-theme-select').onchange = (e) => {
    const stage = document.getElementById('reader-stage');
    stage.classList.remove('theme-parchment', 'theme-white', 'theme-night');
    stage.classList.add(`theme-${e.target.value}`);
  };

  document.getElementById('dir-mode-select').onchange = async () => { await renderCurrentPage(); };

  document.getElementById('font-size-range').oninput = (e) => {
    document.getElementById('text-viewer').style.setProperty('--reader-font-size', `${e.target.value}px`);
  };

  document.getElementById('line-height-range').oninput = (e) => {
    const lh = (Number(e.target.value) / 10).toFixed(1);
    document.getElementById('text-viewer').style.setProperty('--reader-line-height', lh);
  };

  document.getElementById('btn-save-page-text').onclick = async () => {
    const val = document.getElementById('admin-text-editor').value;
    await saveEditedPageText(val, 'Teks halaman tersimpan ke Google Sheets.');
  };

  document.getElementById('btn-undo-text').onclick = async () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book) return;
    const pageRec = getActivePageRecord(book.id, state.currentPage);
    const stack = state.undoStackByPage.get(pageRec.id) || [];
    const prev = stack.pop();
    updateUndoButton();
    if (typeof prev === 'string') {
      await saveEditedPageText(prev, 'Perubahan terakhir dikembalikan (Undo).');
    }
  };

  document.getElementById('btn-clean-spacing').onclick = () => {
    const ta = document.getElementById('admin-text-editor');
    ta.value = cleanSpacingAndLines(ta.value);
    document.getElementById('editor-status').textContent = 'Spasi & baris dirapikan di editor. Klik Simpan ke Cloud.';
  };

  document.getElementById('btn-fix-punct').onclick = () => {
    const ta = document.getElementById('admin-text-editor');
    ta.value = fixPunctuationAndHarakat(ta.value);
    document.getElementById('editor-status').textContent = 'Tanda baca & harakat dirapikan di editor. Klik Simpan ke Cloud.';
  };

  document.getElementById('btn-replace-page').onclick = () => {
    const findVal = document.getElementById('find-query').value;
    if (!findVal) return;
    const repVal = document.getElementById('replace-query').value;
    const ta = document.getElementById('admin-text-editor');
    ta.value = ta.value.split(findVal).join(repVal);
    document.getElementById('editor-status').textContent = 'Penggantian diterapkan di editor. Klik Simpan ke Cloud.';
  };

  document.getElementById('btn-replace-book').onclick = async () => {
    const findVal = document.getElementById('find-query').value;
    if (!findVal) return;
    const repVal = document.getElementById('replace-query').value;
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book) return;

    document.getElementById('editor-status').textContent = 'Memperbarui seluruh kitab di Google Sheets...';
    const pages = state.pagesByBook.get(book.id) || [];
    const changed = [];
    for (const p of pages) {
      const current = getDisplayPageText(p);
      if (current.includes(findVal)) {
        const nextText = current.split(findVal).join(repVal);
        changed.push({
          ...p,
          editedText: nextText,
          isEditedByAdmin: true,
          isLowText: nextText.replace(/\s+/g, '').length < 25,
          updatedAt: new Date().toISOString()
        });
      }
    }
    if (changed.length > 0) {
      await cloudBatchPut('pages', changed);
    }
    await loadAllCloudData();
    await renderCurrentPage();
    document.getElementById('editor-status').textContent = `${changed.length} halaman diperbarui di Google Sheets.`;
  };

  document.getElementById('btn-save-note').onclick = async () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book || !state.currentUser) return;
    const content = document.getElementById('mutholaah-note-input').value;
    const noteObj = {
      id: `${state.currentUser.id}::${book.id}::${state.currentPage}`,
      userId: state.currentUser.id,
      bookId: book.id,
      pageNum: state.currentPage,
      content,
      updatedAt: new Date().toISOString()
    };
    await cloudPut('notes', noteObj);
    state.notesByKey.set(`${book.id}::${state.currentPage}`, noteObj);
    document.getElementById('note-status').textContent = `Tersimpan di cloud (${new Date(noteObj.updatedAt).toLocaleString('id-ID')})`;
  };

  document.getElementById('btn-copy-page').onclick = async () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book) return;
    const txt = getDisplayPageText(getActivePageRecord(book.id, state.currentPage));
    await navigator.clipboard.writeText(txt);
    alert('Teks halaman disalin ke clipboard.');
  };

  document.getElementById('btn-export-page-txt').onclick = () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book) return;
    const txt = getDisplayPageText(getActivePageRecord(book.id, state.currentPage));
    downloadTxtFile(`${book.title}-hal-${state.currentPage}.txt`, txt);
  };

  document.getElementById('btn-export-book-txt').onclick = () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book) return;
    const pages = state.pagesByBook.get(book.id) || [];
    const total = Math.max(Number(book.pageCount) || pages.length || 1, 1);
    const parts = [];
    for (let p = 1; p <= total; p++) {
      const rec = getActivePageRecord(book.id, p);
      parts.push(`=== Halaman ${p} ===
${getDisplayPageText(rec)}`);
    }
    downloadTxtFile(`${book.title}-lengkap.txt`, parts.join('

'));
  };

  document.getElementById('btn-delete-book').onclick = async () => {
    const book = state.books.find((b) => b.id === state.selectedBookId);
    if (!book || !state.currentUser || state.currentUser.role !== 'admin') return;
    if (!confirm(`Hapus kitab "${book.title}" dari Google Sheets?`)) return;

    await cloudDelete('books', book.id);
    state.selectedBookId = null;
    await loadAllCloudData();
    renderCatalog();
    document.getElementById('active-reader').classList.add('hidden');
    document.getElementById('empty-reader').classList.remove('hidden');
  };
}

async function initApp() {
  bindEvents();
  const statusPill = document.getElementById('cloud-status-pill');

  if (!isApiConfigured()) {
    statusPill.textContent = 'Belum terhubung: isi APPS_SCRIPT_URL di assets/config.js';
    showAuthAlert('info', 'Konfigurasi diperlukan: buka assets/config.js dan tempel URL Web App Google Apps Script Anda.');
    showLoginPage();
    return;
  }

  try {
    await apiGet({ action: 'ping' });
    await seedSecretAdminIfNeeded();
    state.cloudReady = true;
    statusPill.textContent = 'Terhubung ke Google Sheets & Google Drive';

    const restored = await restoreSession();
    if (restored) {
      await enterMaktabahPage();
    } else {
      showLoginPage();
    }
  } catch (err) {
    statusPill.textContent = 'Gagal terhubung ke Apps Script';
    showAuthAlert('error', `Koneksi Google Apps Script gagal: ${err.message}`);
    showLoginPage();
  }
}

initApp();

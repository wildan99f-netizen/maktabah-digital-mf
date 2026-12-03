# Maktabah Digital — Versi Cloud (Google Sheets & Google Drive)

Paket ini berisi aplikasi web siap *hosting* (`index.html`, `assets/config.js`, `assets/styles.css`, `assets/app.js`) beserta kode backend `backend-apps-script/Code.gs` agar data kitab, hasil ekstrak & koreksi teks, catatan muthola'ah, dan akun anggota tersinkronisasi antarperangkat (HP & komputer).

## Langkah Pemasangan

### 1. Siapkan Folder Google Drive
1. Buka Google Drive dan buat folder baru bernama `Kitab PDF Maktabah`.
2. Buka folder tersebut dan salin **ID Folder** di bagian akhir tautan browser (`https://drive.google.com/drive/folders/ID_FOLDER_DI_SINI`).

### 2. Siapkan Google Sheets & Apps Script
1. Buat file **Google Sheets** baru bernama `Database Maktabah Digital`.
2. Buka menu **Extensions > Apps Script**.
3. Hapus kode bawaan, lalu tempel seluruh isi file `backend-apps-script/Code.gs`.
4. Ganti `'TEMPEL_ID_FOLDER_GOOGLE_DRIVE_ANDA_DI_SINI'` pada baris 6 dengan ID Folder Google Drive Anda, lalu klik **Simpan**.
5. Klik **Deploy > New deployment**:
   - Pilih jenis: **Web app**
   - **Execute as**: `Me`
   - **Who has access**: `Anyone`
   - Klik **Deploy**, izinkan akses (*Authorize access*), lalu salin **Web app URL** yang muncul.

### 3. Hubungkan Frontend & Unggah ke Hosting
1. Buka file `assets/config.js`, tempel **Web app URL** tersebut ke `APPS_SCRIPT_URL`, lalu simpan.
2. Unggah seluruh isi folder frontend (`index.html` dan folder `assets/`) ke layanan *static hosting* pilihan Anda (GitHub Pages, Netlify, Vercel, dll.).
3. Saat pertama kali dibuka, aplikasi otomatis membuat empat tab (`users`, `books`, `pages`, `notes`) di Google Sheets dan akun admin utama (`admin@maktabah.local`).

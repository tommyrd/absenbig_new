import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import express from 'express';

// Isolated temporary workspace so live ./data is never touched
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bignet_e2e_suite_'));
const tempDataDir = path.join(tempRoot, 'data');
const tempDbPath = path.join(tempDataDir, 'bignet_absensi_e2e.db');

process.env.DATA_DIR = tempDataDir;
process.env.DB_PATH = tempDbPath;
process.env.SEED_DEMO_DATA = 'false';
process.env.ALLOW_DEMO_LOGIN = 'true';
process.env.AUTH_SECRET = 'bignet_e2e_secret_key_for_complete_functional_verification_64bytes';
process.env.TZ = 'Asia/Jakarta';

const { closeDb, getDb } = await import('../src/server/db.ts');
const { seedDemoDataset } = await import('../src/server/db/seed.ts');
const { registerApiRoutes } = await import('../src/server/routes.ts');
const {
  attendanceLimiter,
  loginFailLimiter,
  loginIpLimiter,
  passwordLimiter,
  registerLimiter,
} = await import('../src/server/security.ts');
const { getWibDateString } = await import('../src/server/time.ts');

const SAMPLE_PNG_BASE64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let server: http.Server;
let baseUrl = '';
let superToken = '';
let adminToken = '';
let fajarToken = '';
let fajarKaryawanId = 0;

function resetLimiters() {
  loginIpLimiter.clear();
  loginFailLimiter.clear();
  registerLimiter.clear();
  passwordLimiter.clear();
  attendanceLimiter.clear();
}

async function apiJson<T = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T };
}

async function loginAs(identifier: string, password: string): Promise<{ token: string; user: Record<string, unknown> }> {
  resetLimiters();
  const res = await apiJson<{ token: string; user: Record<string, unknown> }>('/api/v1/auth/login', {
    method: 'POST',
    body: { identifier, password },
  });
  assert.equal(res.status, 200, `Login gagal untuk ${identifier}: ${JSON.stringify(res.data)}`);
  assert.ok(res.data.token);
  return res.data;
}

before(async () => {
  const db = getDb();
  seedDemoDataset(db);

  // Ensure today is a working day for Kantor A & B so attendance tests are deterministic even on Sundays
  db.prepare(`UPDATE kalender_kerja SET status_hari = 'HARI_KERJA', jumlah_sesi_khusus = NULL`).run();
  const today = getWibDateString();
  db.prepare(`DELETE FROM hari_libur WHERE tanggal = ?`).run(today);

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  registerApiRoutes(app);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  superToken = (await loginAs('superadmin', 'bignet123')).token;
  adminToken = (await loginAs('admin', 'bignet123')).token;
  const fajar = await loginAs('fajar', 'bignet123');
  fajarToken = fajar.token;
  fajarKaryawanId = Number(fajar.user.karyawan_id);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('1. Server Time, Public Settings, & Health endpoints', async () => {
  const health = await apiJson<{ status: string }>('/api/v1/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');

  const time = await apiJson<{ timezone: string; date: string; time: string; epochMs: number }>('/api/v1/time');
  assert.equal(time.status, 200);
  assert.equal(time.data.timezone, 'Asia/Jakarta');
  assert.match(time.data.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(time.data.time, /^\d{2}:\d{2}:\d{2}$/);
  assert.equal(typeof time.data.epochMs, 'number');

  const pub = await apiJson<{ settings: { nama_aplikasi: string; izin_demo_login: number } }>('/api/v1/settings/public');
  assert.equal(pub.status, 200);
  assert.ok(pub.data.settings.nama_aplikasi.length > 0);
});

test('2. Location Reverse Geocoding endpoint resolves coordinates & validates input', async () => {
  const invalid = await apiJson<{ error: string }>('/api/v1/location/reverse?lat=999&lng=106.84', {
    token: fajarToken,
  });
  assert.equal(invalid.status, 400);

  const ok = await apiJson<{ lat: number; lng: number; address: string | null; provider: string }>(
    '/api/v1/location/reverse?lat=-6.2088&lng=106.8456',
    { token: fajarToken }
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.data.lat, -6.2088);
  assert.equal(ok.data.lng, 106.8456);
  // When internet is reachable, Nominatim returns a real Indonesian address
  if (ok.data.provider !== 'none') {
    assert.ok(typeof ok.data.address === 'string' && ok.data.address.length > 5);
  }
});

test('3. Kebijakan Sesi: ALL levels (DEFAULT, BIDANG, KARYAWAN), validation, toggle, delete & hierarchy', async () => {
  // List initial policies
  const list1 = await apiJson<{ items: Array<{ id: number; level: string; nama: string; aktif: number }> }>(
    '/api/v1/policies',
    { token: adminToken }
  );
  assert.equal(list1.status, 200);
  assert.ok(list1.data.items.some((p) => p.level === 'DEFAULT'));
  assert.ok(list1.data.items.some((p) => p.level === 'BIDANG'));
  assert.ok(list1.data.items.some((p) => p.level === 'KARYAWAN'));

  // Reject invalid policy payload (jam_mulai >= jam_selesai)
  const badTime = await apiJson<{ error: string }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'BIDANG',
      bidang_id: 2,
      nama: 'Policy Jam Salah',
      jumlah_sesi: 2,
      min_sesi_hadir: 1,
      sesi: [
        { urutan: 1, nama: 'Sesi 1', jam_mulai: '10:00', jam_selesai: '09:00', wajib_foto: 1, wajib_aktivitas: 0, aktif: 1 },
        { urutan: 2, nama: 'Sesi 2', jam_mulai: '13:00', jam_selesai: '17:00', wajib_foto: 1, wajib_aktivitas: 0, aktif: 1 },
      ],
    },
  });
  assert.equal(badTime.status, 400);

  // Reject invalid bidang_id
  const badBidang = await apiJson<{ error: string }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'BIDANG',
      bidang_id: 9999,
      nama: 'Policy Bidang Tidak Ada',
      jumlah_sesi: 2,
      min_sesi_hadir: 1,
    },
  });
  assert.equal(badBidang.status, 400);

  // Protect last active DEFAULT policy from deletion or deactivation
  const defaultPolicy = list1.data.items.find((p) => p.level === 'DEFAULT')!;
  const blockDeactivate = await apiJson<{ error: string }>(`/api/v1/policies/${defaultPolicy.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { aktif: 0 },
  });
  assert.equal(blockDeactivate.status, 400);

  const blockDelete = await apiJson<{ error: string }>(`/api/v1/policies/${defaultPolicy.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(blockDelete.status, 400);

  // Create BIDANG policy for Bidang 2 (NOC - Fajar's bidang) with optional photo & activity
  const createBidang = await apiJson<{ id: number }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'BIDANG',
      bidang_id: 2,
      nama: 'Kebijakan Uji NOC (2 Sesi Opsional)',
      jumlah_sesi: 2,
      min_sesi_hadir: 2,
      toleransi_terlambat_menit: 10,
      aturan_lokasi: 'SESI_PERTAMA_KANTOR',
      wajib_foto_semua_sesi: false,
      wajib_aktivitas_sesi_lanjut: false,
      berlaku_mulai: '2026-01-01',
      sesi: [
        { urutan: 1, nama: 'NOC Masuk', jam_mulai: '00:00', jam_selesai: '23:59', wajib_foto: 0, wajib_aktivitas: 0, aktif: 1 },
        { urutan: 2, nama: 'NOC Pulang', jam_mulai: '00:00', jam_selesai: '23:59', wajib_foto: 0, wajib_aktivitas: 0, aktif: 1 },
      ],
    },
  });
  assert.equal(createBidang.status, 201);
  const bidangPolicyId = createBidang.data.id;

  // Verify Fajar now resolves to BIDANG policy (2 sessions, photo NOT required)
  const todayBidang = await apiJson<{
    day: { policySnapshot: { level: string; policyName: string; jumlahSesi: number; wajibFotoSemuaSesi: boolean; sesiList: Array<{ wajib_foto: number; wajib_aktivitas: number }> } };
  }>('/api/v1/attendance/today', { token: fajarToken });
  assert.equal(todayBidang.status, 200);
  assert.equal(todayBidang.data.day.policySnapshot.level, 'BIDANG');
  assert.equal(todayBidang.data.day.policySnapshot.jumlahSesi, 2);
  assert.equal(todayBidang.data.day.policySnapshot.wajibFotoSemuaSesi, false);
  assert.equal(todayBidang.data.day.policySnapshot.sesiList[0].wajib_foto, 0);
  assert.equal(todayBidang.data.day.policySnapshot.sesiList[1].wajib_aktivitas, 0);

  // Create KARYAWAN policy for Fajar (3 sessions, overrides BIDANG)
  const createEmp = await apiJson<{ id: number }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'KARYAWAN',
      karyawan_id: fajarKaryawanId,
      nama: 'Kebijakan Khusus Fajar (3 Sesi)',
      jumlah_sesi: 3,
      min_sesi_hadir: 2,
      toleransi_terlambat_menit: 15,
      aturan_lokasi: 'SESI_PERTAMA_KANTOR',
      wajib_foto_semua_sesi: true,
      wajib_aktivitas_sesi_lanjut: true,
      berlaku_mulai: '2026-01-01',
      sesi: [
        { urutan: 1, nama: 'Sesi 1 Masuk', jam_mulai: '00:00', jam_selesai: '23:59', wajib_foto: 1, wajib_aktivitas: 0, aktif: 1 },
        { urutan: 2, nama: 'Sesi 2 Siang', jam_mulai: '00:00', jam_selesai: '23:59', wajib_foto: 1, wajib_aktivitas: 1, aktif: 1 },
        { urutan: 3, nama: 'Sesi 3 Pulang', jam_mulai: '00:00', jam_selesai: '23:59', wajib_foto: 1, wajib_aktivitas: 1, aktif: 1 },
      ],
    },
  });
  assert.equal(createEmp.status, 201);
  const empPolicyId = createEmp.data.id;

  // Verify Fajar now resolves to KARYAWAN policy (priority KARYAWAN > BIDANG > DEFAULT)
  const todayEmp = await apiJson<{
    day: { policySnapshot: { level: string; jumlahSesi: number; aturanLokasi: string } };
  }>('/api/v1/attendance/today', { token: fajarToken });
  assert.equal(todayEmp.status, 200);
  assert.equal(todayEmp.data.day.policySnapshot.level, 'KARYAWAN');
  assert.equal(todayEmp.data.day.policySnapshot.jumlahSesi, 3);

  // Partial PUT toggle aktif = 0 on KARYAWAN policy -> Fajar falls back to BIDANG policy
  const toggleOff = await apiJson<{ ok: boolean }>(`/api/v1/policies/${empPolicyId}`, {
    method: 'PUT',
    token: adminToken,
    body: { aktif: 0 },
  });
  assert.equal(toggleOff.status, 200);

  const afterToggleOff = await apiJson<{ day: { policySnapshot: { level: string } } }>(
    '/api/v1/attendance/today',
    { token: fajarToken }
  );
  assert.equal(afterToggleOff.data.day.policySnapshot.level, 'BIDANG');

  // Re-activate KARYAWAN policy for Attendance Test #4
  const toggleOn = await apiJson<{ ok: boolean }>(`/api/v1/policies/${empPolicyId}`, {
    method: 'PUT',
    token: adminToken,
    body: { aktif: 1 },
  });
  assert.equal(toggleOn.status, 200);

  // Create & delete an extra DEFAULT policy to verify DELETE works cleanly
  const tempPol = await apiJson<{ id: number }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'DEFAULT',
      nama: 'Default Cadangan Uji',
      jumlah_sesi: 4,
      min_sesi_hadir: 3,
      berlaku_mulai: '2026-01-01',
    },
  });
  assert.equal(tempPol.status, 201);
  const delPol = await apiJson<{ ok: boolean }>(`/api/v1/policies/${tempPol.data.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(delPol.status, 200);
  assert.ok(bidangPolicyId > 0);

  // WILAYAH OPERASIONAL policy: reject invalid region, create region & policy, verify resolution & cleanup
  const badWilayahPol = await apiJson<{ error: string }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'WILAYAH',
      wilayah_id: 99999,
      nama: 'Policy Wilayah Tidak Ada',
      jumlah_sesi: 2,
      min_sesi_hadir: 1,
    },
  });
  assert.equal(badWilayahPol.status, 400);

  const regionRes = await apiJson<{ id: number }>('/api/v1/master/regions', {
    method: 'POST',
    token: adminToken,
    body: {
      kode: 'WLY-PTK',
      nama: 'Wilayah Pontianak Kota',
      kota_kabupaten: 'Kota Pontianak',
      provinsi: 'Kalimantan Barat',
      aktif: 1,
    },
  });
  assert.equal(regionRes.status, 201);
  const regionId = regionRes.data.id;

  const createWilayahPol = await apiJson<{ id: number }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'WILAYAH',
      wilayah_id: regionId,
      nama: 'Kebijakan Wilayah Pontianak (1 Sesi)',
      jumlah_sesi: 1,
      min_sesi_hadir: 1,
      toleransi_terlambat_menit: 15,
      berlaku_mulai: '2026-01-01',
      sesi: [
        { urutan: 1, nama: 'Sesi 1 Masuk Pontianak', jam_mulai: '07:30', jam_selesai: '09:30', wajib_foto: 1, wajib_aktivitas: 0, aktif: 1 },
      ],
    },
  });
  assert.equal(createWilayahPol.status, 201);
  const wilayahPolId = createWilayahPol.data.id;

  // Listed policy includes wilayah_nama
  const listWithWilayah = await apiJson<{
    items: Array<{ id: number; level: string; wilayah_id?: number | null; wilayah_nama?: string | null }>;
  }>('/api/v1/policies', { token: adminToken });
  const createdWilayahItem = listWithWilayah.data.items.find((item) => item.id === wilayahPolId);
  assert.ok(createdWilayahItem);
  assert.equal(createdWilayahItem.level, 'WILAYAH');
  assert.equal(createdWilayahItem.wilayah_id, regionId);
  assert.equal(createdWilayahItem.wilayah_nama, 'Wilayah Pontianak Kota');

  // Cannot delete region while referenced by a regional policy
  const blockRegionDelete = await apiJson<{ error: string }>(`/api/v1/master/regions/${regionId}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(blockRegionDelete.status, 409);

  // Assign Fajar temporarily to region -> while KARYAWAN policy is inactive, WILAYAH overrides BIDANG
  const db = getDb();
  const prevFajarPlacement = db
    .prepare(`SELECT wilayah_penempatan_id FROM karyawan WHERE id = ?`)
    .get(fajarKaryawanId) as { wilayah_penempatan_id: number | null };
  db.prepare(`UPDATE karyawan SET wilayah_penempatan_id = ? WHERE id = ?`).run(regionId, fajarKaryawanId);

  try {
    // KARYAWAN still overrides WILAYAH
    const withEmpOverride = await apiJson<{ day: { policySnapshot: { level: string } } }>(
      '/api/v1/attendance/today',
      { token: fajarToken }
    );
    assert.equal(withEmpOverride.data.day.policySnapshot.level, 'KARYAWAN');

    // Disable KARYAWAN -> resolves to WILAYAH (1 session) instead of BIDANG
    await apiJson(`/api/v1/policies/${empPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: { aktif: 0 },
    });
    const resolvedWilayah = await apiJson<{
      day: { policySnapshot: { level: string; policyName: string; jumlahSesi: number } };
    }>('/api/v1/attendance/today', { token: fajarToken });
    assert.equal(resolvedWilayah.data.day.policySnapshot.level, 'WILAYAH');
    assert.equal(resolvedWilayah.data.day.policySnapshot.jumlahSesi, 1);

    // Re-enable KARYAWAN for subsequent Attendance Test #4
    await apiJson(`/api/v1/policies/${empPolicyId}`, {
      method: 'PUT',
      token: adminToken,
      body: { aktif: 1 },
    });
  } finally {
    db.prepare(`UPDATE karyawan SET wilayah_penempatan_id = ? WHERE id = ?`).run(
      prevFajarPlacement.wilayah_penempatan_id ?? null,
      fajarKaryawanId
    );
    await apiJson(`/api/v1/policies/${wilayahPolId}`, { method: 'DELETE', token: adminToken });
    const cleanupRegion = await apiJson<{ ok: boolean }>(`/api/v1/master/regions/${regionId}`, {
      method: 'DELETE',
      token: adminToken,
    });
    assert.equal(cleanupRegion.status, 200);
  }
});

test('4. Attendance flow: geofence, accuracy, camera-only, flexible S2, strict S3, optional photo, & feed', async () => {
  // Fajar is at Kantor B (-6.9218, 107.6071, radius 250m) with active 3-session KARYAWAN policy
  resetLimiters();

  // 4a. Reject Session 1 outside geofence
  const outOfRadius = await apiJson<{ error: string }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 1,
      lat: -6.2088, // Jakarta (far from Bandung)
      lng: 106.8456,
      accuracyMeter: 15,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Tes luar radius',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(outOfRadius.status, 400);

  // 4b. Reject Session 1 with low GPS accuracy (>100m)
  const badAcc = await apiJson<{ error: string }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 1,
      lat: -6.9218,
      lng: 107.6071,
      accuracyMeter: 250,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Tes akurasi rendah',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(badAcc.status, 400);

  // 4c. Reject gallery upload (non BROWSER_CAMERA)
  const galleryUpload = await apiJson<{ error: string }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 1,
      lat: -6.9218,
      lng: 107.6071,
      accuracyMeter: 12,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Tes unggah galeri',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'FILE_UPLOAD',
    },
  });
  assert.equal(galleryUpload.status, 400);

  // 4d. Valid Session 1 check-in inside Kantor B
  const s1 = await apiJson<{ sessionId: number }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 1,
      lat: -6.9218,
      lng: 107.6071,
      accuracyMeter: 12,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Check-in pagi Bandung lancar',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(s1.status, 201, `Sesi 1 gagal: ${JSON.stringify(s1.data)}`);
  assert.ok(s1.data.sessionId > 0);

  // 4e. Session 2 flexible outside office (SESI_PERTAMA_KANTOR) succeeds
  resetLimiters();
  const s2 = await apiJson<{ sessionId: number }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 2,
      lat: -6.9001, // >2km away from office
      lng: 107.6186,
      accuracyMeter: 20,
      tipeAktivitas: 'AKTIVITAS',
      deskripsiAktivitas: 'Maintenance fiber di area Dago',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(s2.status, 201, `Sesi 2 fleksibel gagal: ${JSON.stringify(s2.data)}`);

  // 4f. Switch Fajar's policy to SEMUA_SESI_KANTOR -> Session 3 outside office MUST be rejected
  const policies = await apiJson<{ items: Array<{ id: number; level: string; karyawan_id: number | null }> }>(
    '/api/v1/policies',
    { token: adminToken }
  );
  const fajarPol = policies.data.items.find((p) => p.level === 'KARYAWAN' && p.karyawan_id === fajarKaryawanId)!;
  const tighten = await apiJson<{ ok: boolean }>(`/api/v1/policies/${fajarPol.id}`, {
    method: 'PUT',
    token: adminToken,
    body: { aturan_lokasi: 'SEMUA_SESI_KANTOR' },
  });
  assert.equal(tighten.status, 200);

  resetLimiters();
  const s3Outside = await apiJson<{ error: string }>('/api/v1/attendance/session', {
    method: 'POST',
    token: fajarToken,
    body: {
      urutanSesi: 3,
      lat: -6.9001,
      lng: 107.6186,
      accuracyMeter: 15,
      tipeAktivitas: 'STANDBY',
      deskripsiAktivitas: 'Standby di luar kantor',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(s3Outside.status, 400);

  // Inside office succeeds & marks day HADIR
  resetLimiters();
  const s3Inside = await apiJson<{ sessionId: number; day: { operationalStatus: string; payrollStatus: string } }>(
    '/api/v1/attendance/session',
    {
      method: 'POST',
      token: fajarToken,
      body: {
        urutanSesi: 3,
        lat: -6.9218,
        lng: 107.6071,
        accuracyMeter: 10,
        tipeAktivitas: 'AKTIVITAS',
        deskripsiAktivitas: 'Laporan akhir shift di kantor Bandung',
        fotoBase64: SAMPLE_PNG_BASE64,
        fotoSource: 'BROWSER_CAMERA',
      },
    }
  );
  assert.equal(s3Inside.status, 201);
  assert.equal(s3Inside.data.day.operationalStatus, 'HADIR');
  assert.equal(s3Inside.data.day.payrollStatus, 'DIHITUNG_MASUK');

  // 4g. Verify Beranda feed returns Fajar's newly created posts with photo & location
  const feed = await apiJson<{ posts: Array<{ id: number; hasFoto: boolean; lokasiAktualAlamat: string | null }> }>(
    '/api/v1/feed/today?scope=today',
    { token: fajarToken }
  );
  assert.equal(feed.status, 200);
  const posted = feed.data.posts.find((p) => p.id === s1.data.sessionId);
  assert.ok(posted, 'Postingan absensi baru harus muncul di Beranda hari ini');
  assert.equal(posted.hasFoto, true);

  // Verify per-employee feed query returns ALL sessions of that employee (e.g. 3/3)
  const fajarFeed = await apiJson<{
    roster: Array<{ karyawanId: number }>;
    posts: Array<{ id: number; karyawanId: number; urutanSesi: number }>;
  }>(`/api/v1/feed/today?scope=today&karyawanId=${fajarKaryawanId}`, {
    token: fajarToken,
  });
  assert.equal(fajarFeed.status, 200);
  assert.ok(fajarFeed.data.roster.length > 0, 'Roster tetap dikembalikan saat filter karyawanId');
  assert.equal(fajarFeed.data.posts.length, 3, 'Semua 3 sesi Fajar hari ini harus tampil lengkap');
  assert.ok(
    fajarFeed.data.posts.every((p) => p.karyawanId === fajarKaryawanId),
    'Filter karyawanId hanya mengembalikan postingan karyawan tersebut'
  );
  assert.deepEqual(
    fajarFeed.data.posts.map((p) => p.urutanSesi).sort((a, b) => a - b),
    [1, 2, 3]
  );

  // 4h. Verify optional photo & optional activity policy actually works for Dewi (Bidang 2 = NOC 2-sesi opsional)
  const dewi = await loginAs('dewi', 'bignet123');
  const db = getDb();
  const today = getWibDateString();
  // Clear Dewi's seeded session today so we test fresh check-in without photo/activity
  db.prepare(`DELETE FROM absensi_sesi WHERE karyawan_id = ? AND tanggal = ?`).run(
    Number(dewi.user.karyawan_id),
    today
  );
  resetLimiters();
  const dewiS1 = await apiJson<{ sessionId: number }>('/api/v1/attendance/session', {
    method: 'POST',
    token: dewi.token,
    body: {
      urutanSesi: 1,
      lat: -6.2088,
      lng: 106.8456,
      accuracyMeter: 15,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: '',
    },
  });
  assert.equal(dewiS1.status, 201, `Policy foto opsional gagal: ${JSON.stringify(dewiS1.data)}`);

  const dewiS2 = await apiJson<{ sessionId: number }>('/api/v1/attendance/session', {
    method: 'POST',
    token: dewi.token,
    body: {
      urutanSesi: 2,
      lat: -6.21,
      lng: 106.85,
      accuracyMeter: 20,
      tipeAktivitas: 'AKTIVITAS',
      deskripsiAktivitas: '',
    },
  });
  assert.equal(dewiS2.status, 201, `Policy aktivitas opsional gagal: ${JSON.stringify(dewiS2.data)}`);
});

test('5. Pengajuan, Approval, Holidays, Kerja Khusus, Payroll Summary, Override, & Closing', async () => {
  const today = getWibDateString();
  const ym = today.slice(0, 7);

  // Create & approve a CUTI request for Rina on a future date
  const rina = await loginAs('rina', 'bignet123');
  const reqCreate = await apiJson<{ id: number }>('/api/v1/requests', {
    method: 'POST',
    token: rina.token,
    body: {
      jenis: 'CUTI',
      tanggalMulai: '2026-12-21',
      tanggalAkhir: '2026-12-22',
      alasan: 'Cuti tahunan akhir tahun',
      catatan: 'Serah terima tugas selesai',
    },
  });
  assert.equal(reqCreate.status, 201);

  const reqApprove = await apiJson<{ ok: boolean }>(`/api/v1/requests/${reqCreate.data.id}/decide`, {
    method: 'POST',
    token: adminToken,
    body: { decision: 'APPROVED', alasanKeputusan: 'Disetujui sesuai kuota cuti' },
  });
  assert.equal(reqApprove.status, 200);

  // Create & delete a company holiday
  const holCreate = await apiJson<{ id: number }>('/api/v1/holidays', {
    method: 'POST',
    token: adminToken,
    body: {
      tanggal: '2026-12-25',
      nama: 'Libur Natal Uji',
      kantorId: null,
      dihitungMasuk: true,
      keterangan: 'Hari libur nasional',
    },
  });
  assert.equal(holCreate.status, 201);
  const holDel = await apiJson<{ ok: boolean }>(`/api/v1/holidays/${holCreate.data.id}`, {
    method: 'DELETE',
    token: adminToken,
  });
  assert.equal(holDel.status, 200);

  // Special Work creation
  const sw = await apiJson<{ id: number }>('/api/v1/special-work', {
    method: 'POST',
    token: adminToken,
    body: {
      karyawan_id: fajarKaryawanId,
      tanggal: '2026-12-27',
      nama_project: 'Upgrade Core Router Bandung',
      keterangan: 'Maintenance akhir pekan',
      jumlah_sesi: 2,
      min_sesi_hadir: 2,
      berhak_off_pengganti: true,
    },
  });
  assert.equal(sw.status, 201);

  // Payroll summary
  const payroll = await apiJson<{ items: Array<{ karyawanId: number; hariMasuk: number }> }>(
    `/api/v1/payroll/summary?bulan=${ym}`,
    { token: adminToken }
  );
  assert.equal(payroll.status, 200);
  assert.ok(payroll.data.items.length >= 6);

  // Admin Override Kehadiran
  const ov = await apiJson<{ ok: boolean }>('/api/v1/payroll/override', {
    method: 'POST',
    token: adminToken,
    body: {
      karyawanId: fajarKaryawanId,
      tanggal: today,
      hasilOverride: 'DIHITUNG_MASUK',
      alasan: 'Verifikasi manual admin untuk pengujian E2E',
    },
  });
  assert.ok(ov.status === 200 || ov.status === 201, `Override gagal: ${JSON.stringify(ov.data)}`);

  // Superadmin Audit Log & Accounts check
  const audit = await apiJson<{ items: Array<{ modul: string; aksi: string }> }>(
    '/api/v1/audit',
    { token: superToken }
  );
  assert.equal(audit.status, 200);
  assert.ok(audit.data.items.some((a) => a.modul === 'POLICY_SESI'));
  assert.ok(audit.data.items.some((a) => a.modul === 'OVERRIDE_KEHADIRAN'));

  const accounts = await apiJson<{ items: Array<{ username: string }> }>(
    '/api/v1/superadmin/accounts',
    { token: superToken }
  );
  assert.equal(accounts.status, 200);
  assert.ok(accounts.data.items.some((a) => a.username === 'superadmin'));
});

test('6. Strict Role Separation: SUPERADMIN vs ADMIN Operasional vs KARYAWAN (only KARYAWAN does attendance)', async () => {
  const superToken = (await loginAs('superadmin', 'bignet123')).token;
  const adminToken = (await loginAs('admin', 'bignet123')).token;
  const today = getWibDateString();
  const ym = today.slice(0, 7);

  // Neither ADMIN nor SUPERADMIN can access personal attendance check-in endpoints
  const adminAttToday = await apiJson('/api/v1/attendance/today', { token: adminToken });
  assert.equal(adminAttToday.status, 403);

  const superAttToday = await apiJson('/api/v1/attendance/today', { token: superToken });
  assert.equal(superAttToday.status, 403);

  const adminAttPost = await apiJson('/api/v1/attendance/session', {
    method: 'POST',
    token: adminToken,
    body: { urutanSesi: 1 },
  });
  assert.equal(adminAttPost.status, 403);

  const superAttPost = await apiJson('/api/v1/attendance/session', {
    method: 'POST',
    token: superToken,
    body: { urutanSesi: 1 },
  });
  assert.equal(superAttPost.status, 403);

  // ADMIN cannot access Superadmin overview
  const adminSuperOverview = await apiJson(`/api/v1/superadmin/overview?bulan=${ym}`, {
    token: adminToken,
  });
  assert.equal(adminSuperOverview.status, 403);

  // ADMIN Operasional (Siti Rahmawati / BG-002 / karyawan_id = 1) must NOT appear in employee rosters or payroll
  const workforce = await apiJson<{ items: Array<{ nik: string; namaLengkap: string }> }>(
    '/api/v1/workforce/today',
    { token: adminToken }
  );
  assert.equal(workforce.status, 200);
  assert.ok(!workforce.data.items.some((w) => w.nik === 'BG-002'));
  assert.equal(workforce.data.items.length, 6);

  const feed = await apiJson<{ roster: Array<{ nik: string }> }>(
    '/api/v1/feed/today',
    { token: adminToken }
  );
  assert.equal(feed.status, 200);
  assert.ok(!feed.data.roster.some((r) => r.nik === 'BG-002'));

  const employees = await apiJson<{ items: Array<{ nik: string; role?: string }> }>(
    '/api/v1/master/employees',
    { token: adminToken }
  );
  assert.equal(employees.status, 200);
  assert.ok(!employees.data.items.some((e) => e.nik === 'BG-002'));

  const payroll = await apiJson<{ items: Array<{ nik: string }> }>(
    `/api/v1/payroll/summary?bulan=${ym}`,
    { token: adminToken }
  );
  assert.equal(payroll.status, 200);
  assert.ok(!payroll.data.items.some((p) => p.nik === 'BG-002'));

  // ADMIN cannot submit a personal request without selecting a KARYAWAN or targeting an ADMIN
  const adminSelfReq = await apiJson('/api/v1/requests', {
    method: 'POST',
    token: adminToken,
    body: {
      jenis: 'CUTI',
      tanggalMulai: today,
      tanggalAkhir: today,
      alasan: 'Coba cuti pribadi admin',
    },
  });
  assert.equal(adminSelfReq.status, 400);

  const adminTargetSelfReq = await apiJson('/api/v1/requests', {
    method: 'POST',
    token: adminToken,
    body: {
      karyawanId: 1,
      jenis: 'CUTI',
      tanggalMulai: today,
      tanggalAkhir: today,
      alasan: 'Coba cuti untuk akun admin',
    },
  });
  assert.equal(adminTargetSelfReq.status, 403);
});

test('7. Kebijakan 1 Sesi (Masuk Saja): single check-in completes daily attendance as HADIR', async () => {
  const db = getDb();
  const today = getWibDateString();
  const dewiLogin = await loginAs('dewi', 'bignet123');
  const dewiToken = dewiLogin.token;
  const dewiKaryawanId = Number(dewiLogin.user.karyawan_id);
  const dewiLat = Number(dewiLogin.user.kantor_lat);
  const dewiLng = Number(dewiLogin.user.kantor_lng);

  // Clean today's attendance & requests for Dewi so test starts fresh
  db.prepare(`DELETE FROM absensi_sesi WHERE karyawan_id = ? AND tanggal = ?`).run(dewiKaryawanId, today);
  db.prepare(`DELETE FROM pengajuan WHERE karyawan_id = ? AND tanggal_mulai <= ? AND tanggal_akhir >= ?`).run(
    dewiKaryawanId,
    today,
    today
  );

  // Create a 1-session KARYAWAN policy for Dewi
  const createOneSession = await apiJson<{ id: number }>('/api/v1/policies', {
    method: 'POST',
    token: adminToken,
    body: {
      level: 'KARYAWAN',
      karyawan_id: dewiKaryawanId,
      nama: 'Kebijakan 1 Sesi Masuk Saja (Uji)',
      jumlah_sesi: 1,
      min_sesi_hadir: 1,
      toleransi_terlambat_menit: 15,
      aturan_lokasi: 'SESI_PERTAMA_KANTOR',
      wajib_foto_semua_sesi: true,
      wajib_aktivitas_sesi_lanjut: false,
      berlaku_mulai: '2026-01-01',
      sesi: [
        {
          urutan: 1,
          nama: 'Sesi 1 · Masuk',
          jam_mulai: '00:00',
          jam_selesai: '23:59',
          wajib_foto: 1,
          wajib_aktivitas: 0,
          aktif: 1,
        },
      ],
    },
  });
  assert.equal(createOneSession.status, 201, `Create 1-session policy failed: ${JSON.stringify(createOneSession.data)}`);

  // Verify Dewi's day resolves to 1 session required
  const beforeCheckin = await apiJson<{
    day: {
      operationalStatus: string;
      sessionsCompleted: number;
      policySnapshot: { jumlahSesi: number; minSesiHadir: number; sesiList: Array<{ urutan: number }> };
    };
  }>('/api/v1/attendance/today', { token: dewiToken });
  assert.equal(beforeCheckin.status, 200);
  assert.equal(beforeCheckin.data.day.policySnapshot.jumlahSesi, 1);
  assert.equal(beforeCheckin.data.day.policySnapshot.minSesiHadir, 1);
  assert.equal(beforeCheckin.data.day.policySnapshot.sesiList.length, 1);
  assert.equal(beforeCheckin.data.day.sessionsCompleted, 0);

  // Submit Sesi 1 check-in inside office geofence
  resetLimiters();
  const checkin = await apiJson<{ ok: boolean }>('/api/v1/attendance/session', {
    method: 'POST',
    token: dewiToken,
    body: {
      urutanSesi: 1,
      lat: dewiLat,
      lng: dewiLng,
      accuracyMeter: 10,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Masuk pagi 1 sesi',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(checkin.status, 201, `1-session check-in failed: ${JSON.stringify(checkin.data)}`);

  // Verify daily attendance is immediately HADIR & DIHITUNG_MASUK after 1 check-in
  const afterCheckin = await apiJson<{
    day: { operationalStatus: string; payrollStatus: string; sessionsCompleted: number };
  }>('/api/v1/attendance/today', { token: dewiToken });
  assert.equal(afterCheckin.status, 200);
  assert.equal(afterCheckin.data.day.sessionsCompleted, 1);
  assert.equal(afterCheckin.data.day.operationalStatus, 'HADIR');
  assert.equal(afterCheckin.data.day.payrollStatus, 'DIHITUNG_MASUK');

  // Verify attempting a second check-in is rejected because 1/1 is complete
  const secondAttempt = await apiJson<{ error: string }>('/api/v1/attendance/session', {
    method: 'POST',
    token: dewiToken,
    body: {
      urutanSesi: 2,
      lat: dewiLat,
      lng: dewiLng,
      accuracyMeter: 10,
      tipeAktivitas: 'AKTIVITAS',
      deskripsiAktivitas: 'Coba sesi kedua',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(secondAttempt.status, 400);

  // Also verify 1-session Kerja Khusus assignment succeeds
  const kkOne = await apiJson<{ id: number }>('/api/v1/special-work', {
    method: 'POST',
    token: adminToken,
    body: {
      karyawan_id: dewiKaryawanId,
      tanggal: '2026-12-27',
      nama_project: 'Standby 1 Sesi',
      keterangan: 'Uji kerja khusus 1 sesi',
      jumlah_sesi: 1,
      min_sesi_hadir: 1,
      berhak_off_pengganti: false,
    },
  });
  assert.equal(kkOne.status, 201);
});

test('8. Map Sebaran, Tren Kehadiran, Privasi No HP, & Backup Superadmin', async () => {
  // 8a. Workforce today phone privacy: KARYAWAN must NOT receive noHp; ADMIN receives noHp
  const wfEmp = await apiJson<{ items: Array<{ karyawanId: number; noHp?: string }> }>(
    '/api/v1/workforce/today',
    { token: fajarToken }
  );
  assert.equal(wfEmp.status, 200);
  assert.ok(wfEmp.data.items.length > 0);
  assert.equal(
    wfEmp.data.items.some((item) => item.noHp !== undefined),
    false,
    'KARYAWAN tidak boleh menerima nomor HP di endpoint workforce/today'
  );

  const wfAdmin = await apiJson<{ items: Array<{ karyawanId: number; noHp?: string }> }>(
    '/api/v1/workforce/today',
    { token: adminToken }
  );
  assert.equal(wfAdmin.status, 200);
  assert.ok(
    wfAdmin.data.items.some((item) => typeof item.noHp === 'string' && item.noHp.length > 0),
    'ADMIN harus menerima noHp untuk fitur pengingat WhatsApp'
  );

  // 8b. Today map endpoint: forbidden for KARYAWAN, accessible for ADMIN with offices & points
  const mapEmp = await apiJson<{ error: string }>('/api/v1/workforce/today-map', {
    token: fajarToken,
  });
  assert.equal(mapEmp.status, 403);

  const mapAdmin = await apiJson<{
    tanggal: string;
    serverTime: string;
    offices: Array<{ id: number; nama: string; lat: number; lng: number }>;
    points: Array<{ sessionId: number; lat: number; lng: number; urutanSesi: number }>;
  }>('/api/v1/workforce/today-map', { token: adminToken });
  assert.equal(mapAdmin.status, 200);
  assert.ok(mapAdmin.data.offices.length >= 2);
  assert.ok(mapAdmin.data.points.length >= 1, 'Minimal ada 1 titik GPS absensi hari ini');

  // 8c. Attendance trend analytics: forbidden for KARYAWAN, 7-day series for ADMIN
  const trendEmp = await apiJson<{ error: string }>('/api/v1/analytics/attendance-trend?days=7', {
    token: fajarToken,
  });
  assert.equal(trendEmp.status, 403);

  const trendAdmin = await apiJson<{
    days: number;
    series: Array<{ tanggal: string; tepatWaktu: number; terlambat: number }>;
    officeComparison: Array<{ kantorId: number; kantorNama: string; persenHadir: number }>;
  }>('/api/v1/analytics/attendance-trend?days=7', { token: adminToken });
  assert.equal(trendAdmin.status, 200);
  assert.equal(trendAdmin.data.days, 7);
  assert.equal(trendAdmin.data.series.length, 7);
  assert.ok(trendAdmin.data.officeComparison.length >= 1);

  // 8d. Superadmin Backup & Storage: forbidden for ADMIN, works end-to-end for SUPERADMIN
  const bkAdmin = await apiJson<{ error: string }>('/api/v1/superadmin/backups', {
    token: adminToken,
  });
  assert.equal(bkAdmin.status, 403);

  const bkListBefore = await apiJson<{
    storage: { dbSizeBytes: number; totalDataBytes: number };
    backups: Array<{ name: string; downloadFile: string }>;
  }>('/api/v1/superadmin/backups', { token: superToken });
  assert.equal(bkListBefore.status, 200);
  assert.ok(bkListBefore.data.storage.dbSizeBytes > 0);

  const bkCreate = await apiJson<{
    ok: boolean;
    backup: { name: string; downloadFile: string; sizeBytes: number };
  }>('/api/v1/superadmin/backups/create', {
    method: 'POST',
    token: superToken,
  });
  assert.equal(bkCreate.status, 201, `Backup creation failed: ${JSON.stringify(bkCreate.data)}`);
  assert.ok(bkCreate.data.backup.downloadFile.length > 0);
  assert.ok(bkCreate.data.backup.sizeBytes > 0);

  // Path traversal attempt must be rejected with 400
  const badDl = await fetch(`${baseUrl}/api/v1/superadmin/backups/..%2F..%2Fetc%2Fpasswd/download`, {
    headers: { Authorization: `Bearer ${superToken}` },
  });
  assert.equal(badDl.status, 400);

  // Legitimate archive download returns non-empty binary payload
  const goodDl = await fetch(
    `${baseUrl}/api/v1/superadmin/backups/${encodeURIComponent(bkCreate.data.backup.downloadFile)}/download`,
    { headers: { Authorization: `Bearer ${superToken}` } }
  );
  assert.equal(goodDl.status, 200);
  const buf = await goodDl.arrayBuffer();
  assert.ok(buf.byteLength > 1000, 'File arsip backup tidak boleh kosong');
});

test('9. Self-Initiated Holiday Emergency Work (Capture First, Verify Later): Start, Cancel, Field Check-in, Admin Approve (+Hak Off) & Reject', async () => {
  const today = getWibDateString();

  // Create a non-paid company holiday for today so employees resolve as HARI_LIBUR
  const hol = await apiJson<{ id: number }>('/api/v1/holidays', {
    method: 'POST',
    token: adminToken,
    body: {
      tanggal: today,
      nama: 'Hari Libur Uji Darurat',
      kantorId: null,
      dihitungMasuk: false,
      keterangan: 'Pengujian alur absen mandiri hari libur',
    },
  });
  assert.equal(hol.status, 201, `Gagal membuat hari libur uji: ${JSON.stringify(hol.data)}`);

  // Create two clean employees (no pre-seeded OFF_PENGGANTI or sessions today) for Approval & Rejection paths
  const appAccount = await apiJson<{ userId: number; karyawanId: number }>('/api/v1/superadmin/accounts', {
    method: 'POST',
    token: superToken,
    body: {
      role: 'KARYAWAN',
      nama_lengkap: 'Citra Uji Libur',
      username: 'citra_libur_test',
      email: 'citra.libur@bignet.id',
      no_hp: '081299990002',
      password: 'password123',
      jabatan: 'Teknisi Lapangan',
      kantor_id: 1,
      bidang_id: 1,
    },
  });
  assert.equal(appAccount.status, 201, `Gagal membuat akun uji approve: ${JSON.stringify(appAccount.data)}`);

  const rejAccount = await apiJson<{ userId: number; karyawanId: number }>('/api/v1/superadmin/accounts', {
    method: 'POST',
    token: superToken,
    body: {
      role: 'KARYAWAN',
      nama_lengkap: 'Budi Uji Libur',
      username: 'budi_libur_test',
      email: 'budi.libur@bignet.id',
      no_hp: '081299990001',
      password: 'password123',
      jabatan: 'Teknisi NOC',
      kantor_id: 1,
      bidang_id: 1,
    },
  });
  assert.equal(rejAccount.status, 201, `Gagal membuat akun uji libur: ${JSON.stringify(rejAccount.data)}`);

  const hendra = await loginAs('citra_libur_test', 'password123');
  const budi = await loginAs('budi_libur_test', 'password123');

  // 9a. Initially on HARI_LIBUR: mustCheckIn=false, canStartHolidayWork=true, payroll=TIDAK_DIHITUNG_MASUK
  const hendraBefore = await apiJson<{
    day: {
      dayType: string;
      mustCheckIn: boolean;
      canStartHolidayWork?: boolean;
      payrollStatus: string;
      sessionsCompleted: number;
    };
  }>('/api/v1/attendance/today', { token: hendra.token });
  assert.equal(hendraBefore.status, 200);
  assert.equal(hendraBefore.data.day.dayType, 'HARI_LIBUR');
  assert.equal(hendraBefore.data.day.mustCheckIn, false);
  assert.equal(hendraBefore.data.day.canStartHolidayWork, true);
  assert.equal(hendraBefore.data.day.payrollStatus, 'TIDAK_DIHITUNG_MASUK');
  assert.equal(hendraBefore.data.day.sessionsCompleted, 0);

  // 9b. Start holiday emergency work, then cancel before any check-in -> cleanly returns to HARI_LIBUR
  const startCancelTest = await apiJson<{ ok: boolean; requestId: number; day: { mustCheckIn: boolean } }>(
    '/api/v1/attendance/holiday-work/start',
    {
      method: 'POST',
      token: hendra.token,
      body: { alasan: 'Cek gangguan sementara (batal)' },
    }
  );
  assert.equal(startCancelTest.status, 201);
  assert.equal(startCancelTest.data.day.mustCheckIn, true);

  const cancelBeforeCheckin = await apiJson<{ ok: boolean }>(
    `/api/v1/requests/${startCancelTest.data.requestId}/cancel`,
    {
      method: 'POST',
      token: hendra.token,
      body: { alasan: 'Tidak jadi masuk' },
    }
  );
  assert.equal(cancelBeforeCheckin.status, 200);

  // 9c. Re-activate holiday emergency work -> check-in OUTSIDE office geofence succeeds (BEBAS_LOKASI)
  const startReal = await apiJson<{
    ok: boolean;
    requestId: number;
    day: {
      dayType: string;
      mustCheckIn: boolean;
      payrollStatus: string;
      policySnapshot: { aturanLokasi: string; jumlahSesi: number; minSesiHadir: number };
    };
  }>('/api/v1/attendance/holiday-work/start', {
    method: 'POST',
    token: hendra.token,
    body: {
      alasan: 'Perbaikan FO Putus Area Bekasi Timur',
      catatan: 'Koordinasi darurat dengan NOC',
    },
  });
  assert.equal(startReal.status, 201);
  assert.equal(startReal.data.day.dayType, 'HARI_LIBUR');
  assert.equal(startReal.data.day.mustCheckIn, true);
  assert.equal(startReal.data.day.payrollStatus, 'TIDAK_DIHITUNG_MASUK');
  assert.equal(startReal.data.day.policySnapshot.aturanLokasi, 'BEBAS_LOKASI');
  assert.equal(startReal.data.day.policySnapshot.minSesiHadir, 1);

  // Check in ~20km away from Jakarta office (field site) with live camera photo
  const hendraCheckin = await apiJson<{
    ok: boolean;
    sessionId: number;
    statusKetepatan: string;
    day: {
      dayType: string;
      payrollStatus: string;
      sessionsCompleted: number;
    };
  }>('/api/v1/attendance/session', {
    method: 'POST',
    token: hendra.token,
    body: {
      urutanSesi: 1,
      lat: -6.245,
      lng: 107.015,
      accuracyMeter: 25,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Splicing kabel FO putus di lokasi pelanggan',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(
    hendraCheckin.status,
    201,
    `Check-in lapangan kerja darurat gagal: ${JSON.stringify(hendraCheckin.data)}`
  );
  assert.equal(hendraCheckin.data.statusKetepatan, 'TEPAT_WAKTU');
  assert.equal(hendraCheckin.data.day.sessionsCompleted, 1);
  // Payroll gate: MUST NOT be DIHITUNG_MASUK before Admin approves!
  assert.equal(hendraCheckin.data.day.payrollStatus, 'TIDAK_DIHITUNG_MASUK');

  // Employee cannot cancel once attendance proof is already recorded
  const blockedCancel = await apiJson<{ error: string }>(
    `/api/v1/requests/${startReal.data.requestId}/cancel`,
    {
      method: 'POST',
      token: hendra.token,
      body: { alasan: 'Coba batalkan setelah absen' },
    }
  );
  assert.equal(blockedCancel.status, 400);

  // 9d. Admin lists KERJA_HARI_LIBUR requests -> receives attached attendanceProofs with photo
  const adminReqs = await apiJson<{
    items: Array<{
      id: number;
      jenis: string;
      status: string;
      attendanceProofs?: Array<{ id: number; urutan_sesi: number; has_foto: boolean }>;
    }>;
  }>('/api/v1/requests?jenis=KERJA_HARI_LIBUR&status=PENDING', { token: adminToken });
  assert.equal(adminReqs.status, 200);
  const hendraReq = adminReqs.data.items.find((r) => r.id === startReal.data.requestId);
  assert.ok(hendraReq, 'Pengajuan KERJA_HARI_LIBUR harus muncul di daftar approval Admin');
  assert.equal(hendraReq!.attendanceProofs?.length, 1);
  assert.equal(hendraReq!.attendanceProofs?.[0].has_foto, true);

  // Verify no Hak Off Pengganti exists for Hendra before approval
  const offBefore = await apiJson<{ items: Array<{ id: number; tanggal_kerja_sumber: string }> }>(
    '/api/v1/off-rights',
    { token: hendra.token }
  );
  const hadTodayOffBefore = offBefore.data.items.some((o) => o.tanggal_kerja_sumber === today);
  assert.equal(hadTodayOffBefore, false);

  // 9e. Admin approves with berhakOffPengganti = true -> converts to KERJA_KHUSUS (HADIR / DIHITUNG_MASUK) + issues 1 Hak Off Pengganti
  const approveRes = await apiJson<{ ok: boolean; linkedSpecialWorkId: number | null; issuedOffRightId: number | null }>(
    `/api/v1/requests/${startReal.data.requestId}/decide`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        decision: 'APPROVED',
        alasanKeputusan: 'Terverifikasi foto lapangan dan tiket gangguan NOC',
        berhakOffPengganti: true,
      },
    }
  );
  assert.equal(approveRes.status, 200);
  assert.ok(approveRes.data.linkedSpecialWorkId);
  assert.ok(approveRes.data.issuedOffRightId);

  const hendraAfter = await apiJson<{
    day: {
      dayType: string;
      operationalStatus: string;
      payrollStatus: string;
    };
  }>('/api/v1/attendance/today', { token: hendra.token });
  assert.equal(hendraAfter.status, 200);
  assert.equal(hendraAfter.data.day.dayType, 'KERJA_KHUSUS');
  assert.equal(hendraAfter.data.day.operationalStatus, 'HADIR');
  assert.equal(hendraAfter.data.day.payrollStatus, 'DIHITUNG_MASUK');

  const offAfter = await apiJson<{ items: Array<{ id: number; status: string; tanggal_kerja_sumber: string }> }>(
    '/api/v1/off-rights',
    { token: hendra.token }
  );
  assert.ok(
    offAfter.data.items.some((o) => o.tanggal_kerja_sumber === today && o.status === 'TERSEDIA'),
    'Hak Off Pengganti harus terbit dengan status TERSEDIA setelah Admin menyetujui'
  );

  // 9f. Rejection path on Budi: start -> check-in -> Admin REJECTS -> stays HARI_LIBUR, no DIHITUNG_MASUK, no Hak Off Pengganti
  const budiStart = await apiJson<{ ok: boolean; requestId: number }>(
    '/api/v1/attendance/holiday-work/start',
    {
      method: 'POST',
      token: budi.token,
      body: { alasan: 'Cek perangkat tanpa tiket gangguan' },
    }
  );
  assert.equal(budiStart.status, 201);

  const budiCheckin = await apiJson<{ ok: boolean }>('/api/v1/attendance/session', {
    method: 'POST',
    token: budi.token,
    body: {
      urutanSesi: 1,
      lat: -6.2088,
      lng: 106.8456,
      accuracyMeter: 15,
      tipeAktivitas: 'CHECK_IN',
      deskripsiAktivitas: 'Pengecekan mandiri',
      fotoBase64: SAMPLE_PNG_BASE64,
      fotoSource: 'BROWSER_CAMERA',
    },
  });
  assert.equal(budiCheckin.status, 201);

  const budiReject = await apiJson<{ ok: boolean }>(
    `/api/v1/requests/${budiStart.data.requestId}/decide`,
    {
      method: 'POST',
      token: adminToken,
      body: {
        decision: 'REJECTED',
        alasanKeputusan: 'Tidak ada eskalasi atau instruksi kerja hari libur',
      },
    }
  );
  assert.equal(budiReject.status, 200);

  const budiAfter = await apiJson<{
    day: {
      dayType: string;
      operationalStatus: string;
      payrollStatus: string;
      mustCheckIn: boolean;
      holidayEmergencyRequest?: { status: string; alasan_keputusan: string | null } | null;
    };
  }>('/api/v1/attendance/today', { token: budi.token });
  assert.equal(budiAfter.status, 200);
  assert.equal(budiAfter.data.day.dayType, 'HARI_LIBUR');
  assert.equal(budiAfter.data.day.operationalStatus, 'HARI_LIBUR');
  assert.equal(budiAfter.data.day.payrollStatus, 'TIDAK_DIHITUNG_MASUK');
  assert.equal(budiAfter.data.day.mustCheckIn, false);
  assert.equal(budiAfter.data.day.holidayEmergencyRequest?.status, 'REJECTED');

  const budiOff = await apiJson<{ items: Array<{ id: number }> }>('/api/v1/off-rights', {
    token: budi.token,
  });
  assert.equal(budiOff.data.items.length, 0);

  // Clean up test holiday so database state stays tidy
  await apiJson(`/api/v1/holidays/${hol.data.id}`, { method: 'DELETE', token: adminToken });
});





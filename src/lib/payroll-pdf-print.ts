import type { MonthlySummary, PeriodePayroll, SystemSettings } from '../shared/types';
import { getServerWibDateString, getServerWibTimeString } from './server-clock-client';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const MONTHS_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

const MONTHS_SHORT_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

function formatMonthLabelId(ym: string): string {
  const [yearStr, monthStr] = ym.split('-');
  const m = Number(monthStr);
  if (!yearStr || !Number.isInteger(m) || m < 1 || m > 12) return ym;
  return `${MONTHS_ID[m - 1]} ${yearStr}`;
}

function formatShortDateId(ymd: string): string {
  const [yearStr, monthStr, dayStr] = ymd.split('-');
  const m = Number(monthStr);
  const d = Number(dayStr);
  if (!yearStr || !Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(d)) return ymd;
  return `${d} ${MONTHS_SHORT_ID[m - 1]} ${yearStr}`;
}

function formatDecimalId(val: number): string {
  return val.toFixed(1).replace('.', ',');
}

export interface PayrollPrintOptions {
  bulan: string;
  summaries: MonthlySummary[];
  period: PeriodePayroll | null;
  settings: SystemSettings | null;
  officeLabel?: string;
  bidangLabel?: string;
  printedByName?: string;
}

/**
 * Generates an official, signature-ready printable / Save-as-PDF payroll report
 * rendered inside a hidden iframe (no window.open / popup blockers).
 */
export function printOfficialPayrollReport(options: PayrollPrintOptions): void {
  const {
    bulan,
    summaries,
    period,
    settings,
    officeLabel = 'Semua Kantor',
    bidangLabel = 'Semua Bidang',
    printedByName = 'Admin Operasional',
  } = options;

  const appName = settings?.nama_aplikasi || 'Absensi BIGNET';
  const subtitle = settings?.subjudul_login || 'Sistem Kehadiran & Rekap Payroll Terpadu';
  const logoUrl = `${window.location.origin}/api/v1/assets/logo?v=${encodeURIComponent(
    settings?.logo_updated_at || '1'
  )}`;
  const printedDate = getServerWibDateString();
  const printedTime = getServerWibTimeString();
  const monthLabel = formatMonthLabelId(bulan);

  // Determine exact evaluated date coverage from resolved days (avoid misreading mid-month data as full month)
  const sampleDays = summaries.find((s) => s.days.length > 0)?.days ?? [];
  const firstEvaluatedDate = sampleDays[0]?.tanggal || `${bulan}-01`;
  const lastEvaluatedDate = sampleDays[sampleDays.length - 1]?.tanggal || printedDate;
  const dateCoverageLabel =
    firstEvaluatedDate === lastEvaluatedDate
      ? formatShortDateId(firstEvaluatedDate)
      : `${formatShortDateId(firstEvaluatedDate)} s/d ${formatShortDateId(lastEvaluatedDate)}`;

  const employeeCount = summaries.length;
  const totalMasuk = summaries.reduce((acc, s) => acc + s.hariMasuk, 0);
  const totalTidakHadir = summaries.reduce((acc, s) => acc + s.tidakHadir, 0);
  const employeesWithAbsence = summaries.filter((s) => s.tidakHadir > 0).length;
  const avgMasukPerEmployee = employeeCount > 0 ? totalMasuk / employeeCount : 0;

  const totalHadirAbsensi = summaries.reduce((acc, s) => acc + s.rincian.hadirAbsensi, 0);
  const totalLibur = summaries.reduce((acc, s) => acc + s.rincian.liburDihitungMasuk, 0);
  const totalOff = summaries.reduce((acc, s) => acc + s.rincian.offDihitungMasuk, 0);
  const totalIsc = summaries.reduce(
    (acc, s) => acc + s.rincian.izin + s.rincian.sakit + s.rincian.cuti,
    0
  );
  const totalOverride = summaries.reduce((acc, s) => acc + s.rincian.totalOverride, 0);

  const isClosed = period?.status === 'CLOSED';
  const closedAtLabel = period?.ditutup_pada
    ? `${formatShortDateId(period.ditutup_pada.slice(0, 10))} ${period.ditutup_pada.slice(11, 16)} WIB`
    : '';

  const rowsHtml = summaries
    .map((s, idx) => {
      const isc = s.rincian.izin + s.rincian.sakit + s.rincian.cuti;
      const ovr = s.rincian.totalOverride;
      return `
      <tr>
        <td class="c muted">${idx + 1}</td>
        <td class="mono">${escapeHtml(s.nik)}</td>
        <td>
          <strong>${escapeHtml(s.karyawanNama)}</strong><br/>
          <span class="sub">${escapeHtml(s.kantorNama.split('(')[0].trim())} · ${escapeHtml(s.bidangNama)}</span>
        </td>
        <td class="r masuk-cell">
          <strong class="green">${s.hariMasuk} hari</strong>
        </td>
        <td class="r ${s.tidakHadir > 0 ? 'bold red' : 'muted'}">
          ${s.tidakHadir > 0 ? `${s.tidakHadir} hari` : '0'}
        </td>
        <td class="r">${s.rincian.hadirAbsensi}</td>
        <td class="r ${s.rincian.liburDihitungMasuk === 0 ? 'muted' : ''}">${s.rincian.liburDihitungMasuk}</td>
        <td class="r ${s.rincian.offDihitungMasuk === 0 ? 'muted' : ''}">${s.rincian.offDihitungMasuk}</td>
        <td class="r ${isc === 0 ? 'muted' : ''}">${isc}</td>
        <td class="c ${ovr > 0 ? 'bold amber' : 'muted'}">${ovr > 0 ? `${ovr}x` : '0'}</td>
      </tr>`;
    })
    .join('');

  // IMPORTANT: Place grand total row inside <tbody> (NOT <tfoot>) so it ONLY prints once
  // at the very end of the full employee list and never repeats misleadingly on Page 1.
  const grandTotalRowHtml = `
    <tr class="total-row">
      <td colspan="3">
        <strong>AKUMULASI SELURUH KARYAWAN (${employeeCount} ORANG)</strong><br/>
        <span class="sub">Rata-rata ${formatDecimalId(avgMasukPerEmployee)} hari masuk per karyawan · Cakupan ${escapeHtml(dateCoverageLabel)}</span>
      </td>
      <td class="r masuk-total"><strong class="green">${totalMasuk} hari</strong></td>
      <td class="r ${totalTidakHadir > 0 ? 'bold red' : 'muted'}">${totalTidakHadir > 0 ? `${totalTidakHadir} hari` : '0'}</td>
      <td class="r bold">${totalHadirAbsensi}</td>
      <td class="r bold">${totalLibur}</td>
      <td class="r bold">${totalOff}</td>
      <td class="r bold">${totalIsc}</td>
      <td class="c bold ${totalOverride > 0 ? 'amber' : ''}">${totalOverride > 0 ? `${totalOverride}x` : '0'}</td>
    </tr>`;

  const statusNoticeHtml = isClosed
    ? `<div class="notice notice-closed">
        <strong>Status Final (CLOSED):</strong> Rekap periode ${escapeHtml(monthLabel)} telah dikunci${
          period?.ditutup_oleh_nama ? ` oleh <strong>${escapeHtml(period.ditutup_oleh_nama)}</strong>` : ''
        }${closedAtLabel ? ` pada ${escapeHtml(closedAtLabel)}` : ''}. Siap digunakan sebagai dasar penggajian.
      </div>`
    : `<div class="notice notice-open">
        <strong>Periode Masih Berjalan (OPEN):</strong> Angka di bawah adalah akumulasi sementara dari tanggal <strong>${escapeHtml(dateCoverageLabel)}</strong> dan masih dapat berubah sampai akhir bulan / periode ditutup (CLOSED).
      </div>`;

  const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Rekap Total Hari Masuk Payroll — ${escapeHtml(monthLabel)} — ${escapeHtml(appName)}</title>
  <style>
    @page { size: A4 portrait; margin: 13mm 11mm; }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      color: #0f172a;
      margin: 0;
      padding: 0;
      font-size: 10.5px;
      line-height: 1.4;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 3px solid #c0392b;
      padding-bottom: 10px;
      margin-bottom: 12px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand img {
      height: 42px;
      max-width: 110px;
      object-fit: contain;
    }
    .brand h1 {
      margin: 0;
      font-size: 16.5px;
      color: #0f172a;
      letter-spacing: -0.2px;
    }
    .brand p {
      margin: 2px 0 0;
      color: #475569;
      font-size: 10px;
    }
    .doc-meta {
      text-align: right;
      font-size: 9.5px;
      color: #334155;
      line-height: 1.45;
    }
    .doc-meta .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 4px;
      font-weight: 700;
      font-size: 9px;
      text-transform: uppercase;
      background: ${isClosed ? '#ecfdf5' : '#fef3c7'};
      color: ${isClosed ? '#047857' : '#92400e'};
      border: 1px solid ${isClosed ? '#a7f3d0' : '#fde68a'};
      margin-bottom: 4px;
    }
    .title-bar {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 9px 12px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .title-bar h2 {
      margin: 0;
      font-size: 13px;
      color: #0f172a;
      letter-spacing: 0.1px;
    }
    .title-bar p {
      margin: 3px 0 0;
      font-size: 10px;
      color: #475569;
    }
    .title-right {
      text-align: right;
      white-space: nowrap;
      font-size: 10px;
      color: #334155;
    }
    .notice {
      border-radius: 6px;
      padding: 7px 11px;
      font-size: 9.8px;
      margin-bottom: 10px;
      line-height: 1.4;
    }
    .notice-open {
      background: #fffbeb;
      border: 1px solid #fcd34d;
      color: #78350f;
    }
    .notice-closed {
      background: #ecfdf5;
      border: 1px solid #6ee7b7;
      color: #065f46;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 8px;
      margin-bottom: 12px;
    }
    .kpi {
      border: 1px solid #cbd5e1;
      border-radius: 6px;
      padding: 8px 10px;
      background: #ffffff;
    }
    .kpi-primary {
      background: #ecfdf5;
      border-color: #6ee7b7;
    }
    .kpi .kpi-label {
      display: block;
      font-size: 8.8px;
      color: #475569;
      text-transform: uppercase;
      font-weight: 700;
      letter-spacing: 0.2px;
    }
    .kpi strong {
      display: block;
      font-size: 15px;
      margin-top: 2px;
      font-variant-numeric: tabular-nums;
      line-height: 1.2;
    }
    .kpi .kpi-sub {
      display: block;
      font-size: 8.8px;
      color: #64748b;
      margin-top: 3px;
    }
    .green { color: #047857; }
    .red { color: #b91c1c; }
    .amber { color: #b45309; }
    .muted { color: #64748b; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
    }
    thead {
      display: table-header-group;
    }
    tr {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    th {
      background: #1e293b;
      color: #ffffff;
      font-weight: 700;
      font-size: 9px;
      text-transform: uppercase;
      padding: 6px 5px;
      border: 1px solid #334155;
      text-align: left;
      vertical-align: middle;
    }
    th.th-brand {
      background: #c0392b;
      border-color: #a93226;
    }
    th.th-masuk {
      background: #047857;
      border-color: #065f46;
    }
    th .th-sub {
      display: block;
      font-size: 7.5px;
      font-weight: 500;
      opacity: 0.85;
      text-transform: none;
      margin-top: 1px;
    }
    td {
      padding: 5.5px 6px;
      border: 1px solid #e2e8f0;
      vertical-align: middle;
    }
    tbody tr:nth-child(even) { background: #f8fafc; }
    td.masuk-cell {
      background: #ecfdf5;
      border-left: 2px solid #6ee7b7;
      border-right: 2px solid #6ee7b7;
      font-size: 11px;
      white-space: nowrap;
    }
    tr.total-row td {
      background: #f1f5f9 !important;
      border-top: 2px solid #475569;
      border-bottom: 2px solid #475569;
      padding: 7px 6px;
    }
    tr.total-row td.masuk-total {
      background: #d1fae5 !important;
      border-left: 2px solid #10b981;
      border-right: 2px solid #10b981;
      font-size: 11.5px;
      white-space: nowrap;
    }
    .c { text-align: center; }
    .r { text-align: right; font-variant-numeric: tabular-nums; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5px; white-space: nowrap; }
    .bold { font-weight: 700; }
    .sub { font-size: 8.8px; color: #64748b; }
    .legend-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 6px;
      padding: 8px 11px;
      font-size: 9.2px;
      color: #334155;
      line-height: 1.5;
      margin-bottom: 16px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .legend-box p {
      margin: 0;
    }
    .legend-box p + p {
      margin-top: 3px;
    }
    .signatures {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 18px;
      margin-top: 18px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .sig-box {
      text-align: center;
      font-size: 10px;
    }
    .sig-space {
      height: 54px;
      border-bottom: 1px solid #334155;
      margin: 8px 14px 6px;
    }
    .footer-note {
      margin-top: 16px;
      padding-top: 7px;
      border-top: 1px solid #e2e8f0;
      font-size: 8.8px;
      color: #64748b;
      display: flex;
      justify-content: space-between;
      gap: 10px;
      page-break-inside: avoid;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="brand">
      <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(appName)}" />
      <div>
        <h1>${escapeHtml(appName)}</h1>
        <p>${escapeHtml(subtitle)}</p>
      </div>
    </div>
    <div class="doc-meta">
      <div class="badge">${isClosed ? 'Periode Final (Closed)' : 'Periode Berjalan (Open)'}</div>
      <div>Dicetak: ${escapeHtml(formatShortDateId(printedDate))} · ${escapeHtml(printedTime)} WIB</div>
      <div>Sumber Waktu: Server Resmi Asia/Jakarta</div>
    </div>
  </div>

  <div class="title-bar">
    <div>
      <h2>LAPORAN REKAP TOTAL HARI MASUK &amp; PAYROLL BULANAN</h2>
      <p>
        Periode: <strong>${escapeHtml(monthLabel)}</strong>
        · Cakupan Data: <strong>${escapeHtml(dateCoverageLabel)}</strong>
        · Lokasi: <strong>${escapeHtml(officeLabel)}</strong>
        · Bidang: <strong>${escapeHtml(bidangLabel)}</strong>
      </p>
    </div>
    <div class="title-right mono">
      <strong>${employeeCount} Karyawan</strong>
    </div>
  </div>

  ${statusNoticeHtml}

  <div class="kpi-grid">
    <div class="kpi">
      <span class="kpi-label">Total Karyawan</span>
      <strong>${employeeCount} orang</strong>
      <span class="kpi-sub">${escapeHtml(officeLabel)}</span>
    </div>
    <div class="kpi kpi-primary">
      <span class="kpi-label">Akumulasi Hari Masuk</span>
      <strong class="green">${totalMasuk} hari</strong>
      <span class="kpi-sub">Gabungan ${employeeCount} org · Rata-rata ${formatDecimalId(avgMasukPerEmployee)} hari/org</span>
    </div>
    <div class="kpi">
      <span class="kpi-label">Akumulasi Tidak Hadir</span>
      <strong class="${totalTidakHadir > 0 ? 'red' : ''}">${totalTidakHadir} hari</strong>
      <span class="kpi-sub">${
        employeesWithAbsence > 0
          ? `${employeesWithAbsence} karyawan memiliki catatan tidak hadir`
          : 'Nihil catatan tidak hadir'
      }</span>
    </div>
    <div class="kpi">
      <span class="kpi-label">Koreksi Override</span>
      <strong class="${totalOverride > 0 ? 'amber' : ''}">${totalOverride} kasus</strong>
      <span class="kpi-sub">Penyesuaian manual admin (Audit Trail)</span>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th class="c th-brand" style="width:26px;">No</th>
        <th class="th-brand" style="width:66px;">NIK</th>
        <th class="th-brand">Nama Karyawan &amp; Penempatan</th>
        <th class="r th-masuk" style="width:76px;">
          Total Hari<br/>Masuk
          <span class="th-sub">Dihitung Gaji</span>
        </th>
        <th class="r th-brand" style="width:62px;">
          Tidak<br/>Hadir
          <span class="th-sub">Alpa</span>
        </th>
        <th class="r" style="width:48px;">
          Hadir
          <span class="th-sub">Absensi</span>
        </th>
        <th class="r" style="width:48px;">
          Libur
          <span class="th-sub">Dibayar</span>
        </th>
        <th class="r" style="width:48px;">
          Off
          <span class="th-sub">Pengganti</span>
        </th>
        <th class="r" style="width:50px;">
          I/S/C
          <span class="th-sub">Izin/Skt/Ct</span>
        </th>
        <th class="c" style="width:48px;">
          Ovr
          <span class="th-sub">Koreksi</span>
        </th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
      ${grandTotalRowHtml}
    </tbody>
  </table>

  <div class="legend-box">
    <p>
      <strong>Rumus Total Hari Masuk per Karyawan:</strong>
      Hadir (Absensi Harian) + Libur Dibayar + Off Pengganti + Izin/Sakit/Cuti yang dihitung masuk ± Koreksi Override Admin.
    </p>
    <p>
      <strong>Keterangan Kolom:</strong>
      <strong>Total Hari Masuk</strong> = jumlah akhir hari masuk karyawan untuk dasar payroll ·
      <strong>Hadir</strong> = hadir melalui absensi sesi ·
      <strong>Libur</strong> = hari libur nasional/perusahaan yang dibayar ·
      <strong>Off</strong> = hak Off Pengganti dari kerja khusus ·
      <strong>I/S/C</strong> = Izin / Sakit / Cuti disetujui ·
      <strong>Ovr</strong> = koreksi manual payroll oleh Admin.
    </p>
  </div>

  <div class="signatures">
    <div class="sig-box">
      <div>Dibuat Oleh,</div>
      <div><strong>Admin Operasional / HRD</strong></div>
      <div class="sig-space"></div>
      <div>${escapeHtml(printedByName)}</div>
    </div>
    <div class="sig-box">
      <div>Diperiksa Oleh,</div>
      <div><strong>Manajer Operasional</strong></div>
      <div class="sig-space"></div>
      <div>( _______________________ )</div>
    </div>
    <div class="sig-box">
      <div>Disetujui Oleh,</div>
      <div><strong>Pimpinan / Owner</strong></div>
      <div class="sig-space"></div>
      <div>( _______________________ )</div>
    </div>
  </div>

  <div class="footer-note">
    <span>Dokumen resmi dihasilkan oleh ${escapeHtml(appName)} berdasarkan data kehadiran &amp; audit trail server.</span>
    <span>Periode ${escapeHtml(monthLabel)} (${escapeHtml(dateCoverageLabel)})</span>
  </div>
</body>
</html>`;

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.setAttribute('aria-hidden', 'true');
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    iframe.remove();
    return;
  }

  doc.open();
  doc.write(html);
  doc.close();

  const triggerPrint = () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(() => iframe.remove(), 1500);
    }
  };

  // Give logo image a brief moment to load before invoking print dialog
  window.setTimeout(triggerPrint, 350);
}

import { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Eye,
  FileSpreadsheet,
  History,
  Home,
  Image as ImageIcon,
  LogOut,
  Menu,
  Printer,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, buildApiUrl, getAuthorizedPhotoUrl, getStoredToken } from '../../lib/api';
import { exportPayrollToExcel, exportPayrollToImage } from '../../lib/exportUtils';
import { printOfficialPayrollReport } from '../../lib/payroll-pdf-print';
import { useResetScroll } from '../../lib/scroll';
import { getServerWibYearMonth, useServerClock } from '../../lib/server-clock-client';
import type {
  AuditLog,
  AuthUser,
  MonthlySummary,
  OverrideKehadiran,
  PendaftaranAkun,
  PeriodePayroll,
  SystemSettings,
} from '../../shared/types';
import { AttendanceTrendChart } from '../AttendanceTrendChart';
import { DataTable, type ColumnDef } from '../DataTable';
import { AttendanceFeedView } from '../AttendanceFeedView';
import { ProfileSettingsPanel } from '../ProfileSettingsPanel';
import { ServerClock } from '../ServerClock';
import { StatusBadge } from '../StatusBadge';
import { ThemeToggle } from '../ThemeToggle';
import { UserAvatar } from '../UserAvatar';
import { PWAInstallButton } from '../PWAInstallButton';
import { SuperadminAccountsTab } from './SuperadminAccountsTab';
import { SuperadminBackupTab } from './SuperadminBackupTab';
import { SuperadminSettingsTab } from './SuperadminSettingsTab';

type SuperTab =
  | 'beranda'
  | 'overview'
  | 'accounts'
  | 'settings'
  | 'backup'
  | 'audit'
  | 'evidence'
  | 'payroll'
  | 'profile';

interface EvidenceRow {
  id: number;
  karyawan_id: number;
  nama_lengkap: string;
  nik: string;
  kantor_nama: string;
  bidang_nama: string;
  tanggal: string;
  urutan_sesi: number;
  nama_sesi: string;
  waktu_server: string;
  status_ketepatan: string;
  jarak_kantor_meter: number | null;
  dalam_geofence: number;
  tipe_aktivitas: string;
  deskripsi_aktivitas: string;
  foto_path: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracy_meter?: number | null;
  lokasi_alamat?: string | null;
  status_wilayah_absensi?: string | null;
  wilayah_penempatan_nama_snapshot?: string | null;
  wilayah_terdeteksi_nama?: string | null;
  kantor_validasi_nama?: string | null;
  alasan_pengecualian_geofence?: string | null;
}

interface OverviewPayload {
  bulan: string;
  metrics: {
    totalKaryawan: number;
    totalHariMasuk: number;
    totalTidakHadir: number;
    totalNormalMasuk: number;
    totalOverrideMasuk: number;
    totalOverrideTidakMasuk: number;
    totalAbsensiDalamWilayah?: number;
    totalAbsensiLuarWilayah?: number;
    totalAbsensiBelumTerkonfigurasi?: number;
    totalKaryawanBelumLengkap?: number;
  };
  recentOverrides: OverrideKehadiran[];
  recentEvidence: EvidenceRow[];
}

interface SuperadminConsoleProps {
  user: AuthUser;
  settings: SystemSettings | null;
  onUserUpdated: (user: AuthUser) => void;
  onSettingsUpdated: (settings: SystemSettings) => void;
  onLogout: () => void;
}

function formatAuditJson(raw: string | null): string {
  if (!raw) return 'null';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

export function SuperadminConsole({
  user,
  settings,
  onUserUpdated,
  onSettingsUpdated,
  onLogout,
}: SuperadminConsoleProps) {
  const { yearMonthWib: serverYearMonth } = useServerClock(60000);
  const [tab, setTab] = useState<SuperTab>('beranda');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [bulan, setBulan] = useState(() => getServerWibYearMonth());

  useResetScroll([tab]);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [audits, setAudits] = useState<AuditLog[]>([]);
  const [modulFilter, setModulFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [summaries, setSummaries] = useState<MonthlySummary[]>([]);
  const [period, setPeriod] = useState<PeriodePayroll | null>(null);
  const [pendingRegCount, setPendingRegCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);

  const [selectedAudit, setSelectedAudit] = useState<AuditLog | null>(null);
  const [selectedEvidence, setSelectedEvidence] = useState<EvidenceRow | null>(null);

  const evidenceList = overview?.recentEvidence || [];
  const selectedEvidenceIdx = selectedEvidence
    ? evidenceList.findIndex((item) => item.id === selectedEvidence.id)
    : -1;

  const navigateEvidence = useCallback(
    (delta: -1 | 1) => {
      if (!selectedEvidence || evidenceList.length <= 1) return;
      const idx = evidenceList.findIndex((item) => item.id === selectedEvidence.id);
      if (idx === -1) return;
      const nextIdx = (idx + delta + evidenceList.length) % evidenceList.length;
      setSelectedEvidence(evidenceList[nextIdx]);
    },
    [evidenceList, selectedEvidence]
  );

  useEffect(() => {
    if (!selectedEvidence) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedEvidence(null);
      else if (e.key === 'ArrowLeft') navigateEvidence(-1);
      else if (e.key === 'ArrowRight') navigateEvidence(1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedEvidence, navigateEvidence]);

  useEffect(() => {
    if (!bulan && serverYearMonth) {
      setBulan(serverYearMonth);
    }
  }, [bulan, serverYearMonth]);

  const loadAll = useCallback(async () => {
    if (!bulan) return;
    setLoading(true);
    setLoadError(null);
    try {
      const auditQs = new URLSearchParams();
      if (modulFilter) auditQs.set('modul', modulFilter);
      if (roleFilter) auditQs.set('actorRole', roleFilter);

      const [ov, au, pay, regs] = await Promise.all([
        apiFetch<OverviewPayload>(`/api/v1/superadmin/overview?bulan=${encodeURIComponent(bulan)}`),
        apiFetch<{ items: AuditLog[] }>(`/api/v1/audit?${auditQs.toString()}`),
        apiFetch<{ period: PeriodePayroll | null; items: MonthlySummary[] }>(
          `/api/v1/payroll/summary?bulan=${encodeURIComponent(bulan)}`
        ),
        apiFetch<{ items: PendaftaranAkun[] }>(`/api/v1/superadmin/registrations?status=PENDING`),
      ]);
      setOverview(ov);
      setAudits(au.items);
      setSummaries(pay.items);
      setPeriod(pay.period);
      setPendingRegCount(regs.items.length);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Gagal memuat data konsol Superadmin.');
    } finally {
      setLoading(false);
    }
  }, [bulan, modulFilter, roleFilter]);

  const handleExport = async (kind: 'excel' | 'png' | 'jpeg') => {
    if (exporting || loading || summaries.length === 0) return;
    setExporting(true);
    setExportErr(null);
    try {
      if (kind === 'excel') {
        await exportPayrollToExcel(bulan, summaries);
      } else {
        await exportPayrollToImage(bulan, summaries, kind);
      }
    } catch (err) {
      setExportErr(err instanceof Error ? err.message : 'Gagal mengekspor laporan.');
    } finally {
      setExporting(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Live refresh of pending account registration badge via SSE + 60s polling
  useEffect(() => {
    const refreshPendingRegs = async () => {
      try {
        const regs = await apiFetch<{ items: PendaftaranAkun[] }>(
          '/api/v1/superadmin/registrations?status=PENDING'
        );
        setPendingRegCount(regs.items.length);
      } catch {
        // Ignore transient network errors
      }
    };

    const timer = window.setInterval(() => {
      void refreshPendingRegs();
    }, 60000);

    let es: EventSource | null = null;
    const connectStream = () => {
      if (es) {
        es.close();
        es = null;
      }
      const token = getStoredToken();
      const streamUrl = buildApiUrl(
        token
          ? `/api/v1/workforce/stream?token=${encodeURIComponent(token)}`
          : '/api/v1/workforce/stream'
      );
      es = new EventSource(streamUrl);
      es.addEventListener('workforce', () => {
        void refreshPendingRegs();
      });
    };

    connectStream();
    window.addEventListener('bignet-auth-token-updated', connectStream);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('bignet-auth-token-updated', connectStream);
      es?.close();
    };
  }, []);

  const handlePrintPdf = () => {
    if (loading || summaries.length === 0) return;
    printOfficialPayrollReport({
      bulan,
      summaries,
      period,
      settings,
      officeLabel: 'Semua Kantor',
      bidangLabel: 'Semua Bidang',
      printedByName: user.nama_lengkap,
    });
  };

  const overrideCols: ColumnDef<OverrideKehadiran>[] = [
    {
      key: 'tanggal',
      header: 'Tanggal Terdampak',
      sortValue: (r) => r.tanggal,
      render: (r) => (
        <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
          {r.tanggal}
        </span>
      ),
    },
    {
      key: 'karyawan',
      header: 'Karyawan',
      sortValue: (r) => r.karyawan_nama || '',
      render: (r) => (
        <div className="flex items-center gap-2.5 min-w-0">
          <UserAvatar
            karyawanId={r.karyawan_id}
            name={r.karyawan_nama || 'Karyawan'}
            role="KARYAWAN"
            size="xs"
            className="!rounded-full"
          />
          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
            {r.karyawan_nama}
          </span>
        </div>
      ),
    },
    {
      key: 'perubahan',
      header: 'Awal → Override',
      render: (r) => (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="font-mono text-slate-600 dark:text-slate-400">{r.hasil_awal}</span>
          <span className="text-slate-400">→</span>
          <StatusBadge status={r.hasil_override} />
        </div>
      ),
    },
    {
      key: 'alasan',
      header: 'Alasan Admin',
      render: (r) => <span className="text-xs text-slate-700 dark:text-slate-300">{r.alasan}</span>,
    },
    {
      key: 'actor',
      header: 'Dieksekusi Oleh',
      render: (r) => (
        <div className="text-xs">
          <p className="font-semibold text-slate-800 dark:text-slate-200">@{r.admin_nama}</p>
          <p className="font-mono text-slate-500 dark:text-slate-400">
            {r.created_at.slice(0, 16).replace('T', ' ')}
          </p>
        </div>
      ),
    },
  ];

  const auditCols: ColumnDef<AuditLog>[] = [
    {
      key: 'waktu',
      header: 'Waktu Server',
      sortValue: (r) => r.waktu_server,
      render: (r) => (
        <span className="font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
          {r.waktu_server.slice(0, 19).replace('T', ' ')}
        </span>
      ),
    },
    {
      key: 'actor',
      header: 'Aktor & Role',
      sortValue: (r) => r.actor_name,
      render: (r) => (
        <div className="flex items-center gap-2.5 text-xs min-w-0">
          <UserAvatar
            userId={r.actor_id}
            name={r.actor_name}
            role={r.actor_role}
            subtitle={r.actor_role === 'ADMIN' ? 'Operator' : r.actor_role}
            size="xs"
            className="!rounded-full"
          />
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">{r.actor_name}</p>
            <p className="font-mono text-slate-500 dark:text-slate-400">
              {r.actor_role === 'ADMIN' ? 'OPERATOR' : r.actor_role}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'aksi',
      header: 'Modul & Aksi',
      sortValue: (r) => r.modul,
      render: (r) => (
        <div className="text-xs">
          <p className="font-bold text-navy-900 dark:text-brand-400">{r.modul}</p>
          <p className="font-mono text-slate-600 dark:text-slate-400">{r.aksi}</p>
        </div>
      ),
    },
    {
      key: 'target',
      header: 'Target / Karyawan',
      render: (r) => (
        <div className="text-xs text-slate-700 dark:text-slate-300">
          <p>{r.karyawan_nama || `${r.target_entity} #${r.target_id}`}</p>
          {r.tanggal_terdampak && (
            <p className="font-mono text-slate-500 dark:text-slate-400">Tgl: {r.tanggal_terdampak}</p>
          )}
        </div>
      ),
    },
    {
      key: 'alasan',
      header: 'Alasan',
      render: (r) => (
        <span className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 max-w-xs">
          {r.alasan || '—'}
        </span>
      ),
    },
    {
      key: 'detail',
      header: 'Before / After',
      align: 'right',
      render: (r) => (
        <button
          type="button"
          onClick={() => setSelectedAudit(r)}
          className="inline-flex items-center gap-1 min-h-[36px] px-2 text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline"
        >
          <Eye className="w-3.5 h-3.5" />
          Inspeksi
        </button>
      ),
    },
  ];

  const evidenceCols: ColumnDef<EvidenceRow>[] = [
    {
      key: 'waktu',
      header: 'Waktu Server',
      sortValue: (r) => r.waktu_server,
      render: (r) => (
        <span className="font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums">
          {r.tanggal} · {r.waktu_server.slice(11, 16)}
        </span>
      ),
    },
    {
      key: 'karyawan',
      header: 'Karyawan',
      sortValue: (r) => r.nama_lengkap,
      render: (r) => (
        <div className="flex items-center gap-2.5 text-xs min-w-0">
          <UserAvatar
            karyawanId={r.karyawan_id}
            name={r.nama_lengkap}
            role="KARYAWAN"
            subtitle={`${r.bidang_nama} · ${r.kantor_nama.split('(')[0].trim()}`}
            size="sm"
            className="!rounded-full"
          />
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">{r.nama_lengkap}</p>
            <p className="text-slate-500 dark:text-slate-400 truncate">
              {r.nik} · {r.kantor_nama.split('(')[0].trim()}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'sesi',
      header: 'Sesi & Aktivitas',
      render: (r) => (
        <div className="text-xs max-w-xs">
          <p className="font-semibold text-slate-800 dark:text-slate-200">{r.nama_sesi}</p>
          <p className="text-slate-500 dark:text-slate-400 truncate">
            {r.tipe_aktivitas} · {r.deskripsi_aktivitas}
          </p>
        </div>
      ),
    },
    {
      key: 'geo',
      header: 'Wilayah, Geofence & Ketepatan',
      render: (r) => (
        <div className="space-y-1 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <StatusBadge status={r.status_ketepatan} />
            {r.status_wilayah_absensi === 'DI_LUAR_WILAYAH' ? (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-900 dark:bg-sky-950/60 dark:text-sky-300">
                Luar Wilayah · Bebas Geofence
              </span>
            ) : r.status_wilayah_absensi === 'DI_DALAM_WILAYAH' ? (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-300">
                Dalam Wilayah
              </span>
            ) : null}
          </div>
          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
            {r.status_wilayah_absensi === 'DI_LUAR_WILAYAH'
              ? r.wilayah_terdeteksi_nama
                ? `Terdeteksi: ${r.wilayah_terdeteksi_nama}`
                : 'GPS & selfie terekam'
              : r.jarak_kantor_meter !== null
                ? `${r.jarak_kantor_meter}m${r.kantor_validasi_nama ? ` (${r.kantor_validasi_nama})` : ''}`
                : 'No GPS'}
          </p>
        </div>
      ),
    },
    {
      key: 'foto',
      header: 'Bukti Foto',
      align: 'right',
      render: (r) =>
        r.foto_path ? (
          <button
            type="button"
            onClick={() => setSelectedEvidence(r)}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-2 text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline"
          >
            <ImageIcon className="w-3.5 h-3.5" />
            Lihat Foto
          </button>
        ) : (
          <span className="text-xs text-slate-400 dark:text-slate-500">Tanpa foto</span>
        ),
    },
  ];

  const payrollCols: ColumnDef<MonthlySummary>[] = [
    {
      key: 'nik',
      header: 'NIK',
      sortValue: (r) => r.nik,
      render: (r) => (
        <span className="font-mono text-xs text-slate-600 dark:text-slate-400">{r.nik}</span>
      ),
    },
    {
      key: 'nama',
      header: 'Karyawan',
      sortValue: (r) => r.karyawanNama,
      render: (r) => (
        <div>
          <p className="font-semibold text-slate-900 dark:text-slate-100">{r.karyawanNama}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {r.kantorNama.split('(')[0].trim()} · {r.bidangNama}
          </p>
        </div>
      ),
    },
    {
      key: 'masuk',
      header: 'HARI MASUK',
      align: 'right',
      sortValue: (r) => r.hariMasuk,
      render: (r) => (
        <span className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
          {r.hariMasuk} hari
        </span>
      ),
    },
    {
      key: 'absen',
      header: 'TIDAK HADIR',
      align: 'right',
      sortValue: (r) => r.tidakHadir,
      render: (r) => (
        <span
          className={`font-mono text-sm font-bold tabular-nums ${
            r.tidakHadir > 0
              ? 'text-red-700 dark:text-red-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          {r.tidakHadir} hari
        </span>
      ),
    },
    {
      key: 'ov',
      header: 'Override',
      align: 'center',
      sortValue: (r) => r.rincian.totalOverride,
      render: (r) => (
        <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-400">
          {r.rincian.totalOverride}
        </span>
      ),
    },
  ];

  const menuItems: { id: SuperTab; label: string; Icon: typeof ShieldCheck; badge?: number }[] = [
    { id: 'beranda', label: 'Beranda Absensi', Icon: Home },
    { id: 'overview', label: 'Ringkasan & Override', Icon: ShieldAlert },
    { id: 'accounts', label: 'Kelola Akun & ACC', Icon: Users, badge: pendingRegCount },
    { id: 'settings', label: 'Pengaturan Sistem', Icon: Settings },
    { id: 'backup', label: 'Backup & Penyimpanan', Icon: Database },
    { id: 'audit', label: 'Audit Trail Append-Only', Icon: History },
    { id: 'evidence', label: 'Bukti Foto & GPS', Icon: Camera },
    { id: 'payroll', label: 'Rekap Payroll & Export', Icon: FileSpreadsheet },
    { id: 'profile', label: 'Profil & Akun Saya', Icon: UserCog },
  ];

  const appName = settings?.nama_aplikasi || 'Absensi BIGNET';
  const logoSrc = `/api/v1/assets/logo?v=${encodeURIComponent(
    settings?.logo_updated_at || '1'
  )}`;

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex transition-colors">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-40 lg:flex lg:flex-col lg:h-screen w-64 bg-gradient-to-b from-[#3d0c07] via-[#4f110b] to-[#2b0906] text-white shrink-0">
        <div className="h-16 px-5 border-b border-white/10 flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-white p-1 flex items-center justify-center shrink-0 shadow-xs">
            <img
              src={logoSrc}
              alt={appName}
              className="w-full h-full object-contain"
            />
          </div>
          <span className="font-display text-base font-bold tracking-tight truncate">
            {appName}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setTab('profile')}
          className="px-4 py-4 border-b border-white/10 text-xs text-left hover:bg-white/5 transition-colors flex items-center gap-3"
        >
          <UserAvatar
            karyawanId={user.karyawan_id}
            userId={user.karyawan_id === null ? user.id : null}
            name={user.nama_lengkap}
            role={user.role}
            version={user.foto_profil_updated_at}
            size="md"
            previewable={false}
          />
          <div className="min-w-0">
            <p className="font-semibold text-white truncate">{user.nama_lengkap}</p>
            <p className="text-amber-300 mt-0.5 font-semibold">SUPERADMIN · OWNER</p>
            <p className="text-white/60 mt-0.5 text-[11px]">Kelola Profil & Foto</p>
          </div>
        </button>
        <nav className="min-h-0 flex-1 p-3 space-y-1 overflow-y-auto overscroll-contain">
          {menuItems.map((m) => {
            const Icon = m.Icon;
            const active = tab === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setTab(m.id)}
                className={`w-full px-3 py-2.5 rounded-lg text-xs font-medium flex items-center justify-between gap-2 text-left transition-colors ${
                  active
                    ? 'bg-[#c0392b] text-white shadow-sm'
                    : 'text-white/75 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{m.label}</span>
                </span>
                {m.badge && m.badge > 0 ? (
                  <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-400 text-brand-950 shrink-0">
                    {m.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
        <div className="p-3 border-t border-white/10">
          <button
            type="button"
            onClick={onLogout}
            className="w-full px-3 py-2.5 rounded-lg text-xs font-medium text-red-200 hover:bg-red-500/20 hover:text-white flex items-center gap-2.5 transition-colors"
          >
            <LogOut className="w-4 h-4" />
            Keluar Akun
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 lg:hidden flex"
          onClick={() => setDrawerOpen(false)}
        >
          <aside
            className="w-72 bg-gradient-to-b from-[#3d0c07] via-[#4f110b] to-[#2b0906] text-white h-full flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="h-14 px-4 border-b border-white/10 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-md bg-white p-0.5 flex items-center justify-center shrink-0">
                  <img
                    src={logoSrc}
                    alt={appName}
                    className="w-full h-full object-contain"
                  />
                </div>
                <span className="font-display text-sm font-bold truncate">{appName}</span>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center"
              >
                <X className="w-5 h-5 text-white/75" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setTab('profile');
                setDrawerOpen(false);
              }}
              className="px-4 py-3 border-b border-white/10 flex items-center gap-3 text-left"
            >
              <UserAvatar
                karyawanId={user.karyawan_id}
                userId={user.karyawan_id === null ? user.id : null}
                name={user.nama_lengkap}
                role={user.role}
                version={user.foto_profil_updated_at}
                size="sm"
                previewable={false}
              />
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-white truncate">{user.nama_lengkap}</p>
                <p className="text-amber-300 text-[11px]">SUPERADMIN · Profil</p>
              </div>
            </button>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {menuItems.map((m) => {
                const Icon = m.Icon;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setTab(m.id);
                      setDrawerOpen(false);
                    }}
                    className={`w-full px-3 py-3 rounded-lg text-xs font-medium flex items-center justify-between gap-2 text-left ${
                      tab === m.id ? 'bg-[#c0392b] text-white' : 'text-white/75'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      <span>{m.label}</span>
                    </span>
                    {m.badge && m.badge > 0 ? (
                      <span className="font-mono text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-400 text-brand-950">
                        {m.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-white/10">
              <button
                type="button"
                onClick={onLogout}
                className="w-full px-3 py-3 rounded-lg text-xs font-medium text-red-200 hover:bg-red-500/20 flex items-center gap-2.5"
              >
                <LogOut className="w-4 h-4" />
                Keluar Akun
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col lg:ml-64">
        <header className="sticky top-0 z-30 h-14 lg:h-16 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-5 lg:px-6 flex items-center justify-between gap-2 sm:gap-3 transition-colors">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label="Buka menu navigasi"
              className="lg:hidden h-9 w-9 flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 truncate">
              <span className="hidden xl:inline text-slate-400 dark:text-slate-500 font-medium">
                Konsol Owner ·{' '}
              </span>
              {menuItems.find((m) => m.id === tab)?.label}
            </span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {tab !== 'beranda' &&
              tab !== 'profile' &&
              tab !== 'accounts' &&
              tab !== 'settings' &&
              tab !== 'backup' && (
              <input
                type="month"
                value={bulan}
                onChange={(e) => setBulan(e.target.value)}
                className="h-9 px-2.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 hidden xl:block"
              />
            )}
            <PWAInstallButton />
            <ServerClock compact />
            <ThemeToggle />
            <button
              type="button"
              onClick={() => setTab('profile')}
              className="inline-flex items-center justify-center gap-2 h-8 sm:h-9 px-1 sm:px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
              aria-label="Profil Saya"
              title="Profil & Akun Saya"
            >
              <UserAvatar
                karyawanId={user.karyawan_id}
                userId={user.karyawan_id === null ? user.id : null}
                name={user.nama_lengkap}
                role={user.role}
                version={user.foto_profil_updated_at}
                size="xs"
                previewable={false}
              />
              <span className="hidden xl:inline">Profil</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center justify-center gap-1.5 h-8 sm:h-9 px-2 sm:px-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/60 text-xs font-semibold text-red-800 dark:text-red-300 whitespace-nowrap shrink-0"
              aria-label="Keluar Akun"
              title="Keluar Akun"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Keluar</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-3.5 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto space-y-5 sm:space-y-6">
          {tab === 'beranda' ? (
            <AttendanceFeedView
              user={user}
              onNavigateAudit={() => setTab('evidence')}
            />
          ) : tab === 'profile' ? (
            <ProfileSettingsPanel
              user={user}
              onUserUpdated={onUserUpdated}
              onLogout={onLogout}
            />
          ) : tab === 'accounts' ? (
            <SuperadminAccountsTab
              currentUser={user}
              settings={settings}
              onCurrentUserUpdated={onUserUpdated}
              onPendingCountChange={setPendingRegCount}
            />
          ) : tab === 'settings' ? (
            <SuperadminSettingsTab onSettingsUpdated={onSettingsUpdated} />
          ) : tab === 'backup' ? (
            <SuperadminBackupTab />
          ) : (
            <>
              {/* Mobile & Tablet Month Selector */}
              <div className="xl:hidden flex items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5">
                <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                  Periode Data
                </span>
                <input
                  type="month"
                  value={bulan}
                  onChange={(e) => setBulan(e.target.value)}
                  className="h-10 px-2.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-lg bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                />
              </div>

              {loadError && (
                <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3">
                  <span>{loadError}</span>
                  <button
                    type="button"
                    onClick={() => void loadAll()}
                    className="px-3 py-1.5 rounded-lg bg-red-700 text-white font-semibold shrink-0"
                  >
                    Coba Lagi
                  </button>
                </div>
              )}

              {/* Executive Metrics Strip */}
              {overview && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
                  <div className="bg-navy-900 text-white rounded-xl p-4 sm:p-5">
                    <p className="text-[11px] sm:text-xs text-brand-200 font-medium">
                      TOTAL KARYAWAN
                    </p>
                    <p className="font-mono text-2xl sm:text-3xl font-bold tabular-nums mt-1">
                      {summaries.length}{' '}
                      <span className="text-sm font-sans font-medium text-slate-300">orang</span>
                    </p>
                    <p className="text-[11px] text-slate-300 mt-1">
                      Hadir penuh (0 alpa):{' '}
                      {summaries.filter((s) => s.tidakHadir === 0).length} orang
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5">
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-semibold">
                      ADA CATATAN TIDAK HADIR
                    </p>
                    <p className="font-mono text-2xl sm:text-3xl font-bold text-red-700 dark:text-red-400 tabular-nums mt-1">
                      {summaries.filter((s) => s.tidakHadir > 0).length}{' '}
                      <span className="text-sm font-sans font-medium text-slate-500 dark:text-slate-400">
                        orang
                      </span>
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Override Tidak Masuk: {overview.metrics.totalOverrideTidakMasuk} kasus
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5">
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-semibold">
                      TOTAL ADMIN OVERRIDE
                    </p>
                    <p className="font-mono text-2xl sm:text-3xl font-bold text-amber-700 dark:text-amber-400 tabular-nums mt-1">
                      {overview.recentOverrides.length}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      Semua bukti asli tetap utuh
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5">
                    <p className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-semibold">
                      STATUS PERIODE {bulan}
                    </p>
                    <div className="mt-2">
                      <StatusBadge status={period?.status === 'CLOSED' ? 'CLOSED' : 'OPEN'} />
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2">
                      {audits.length} entri audit tercatat
                    </p>
                  </div>
                </div>
              )}

              {overview && (tab === 'overview' || tab === 'evidence') && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                        Absensi Dalam Wilayah
                      </p>
                      <p className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {overview.metrics.totalAbsensiDalamWilayah ?? 0}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Validasi geofence kantor
                    </span>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                        Absensi Luar Wilayah
                      </p>
                      <p className="font-mono text-lg font-bold text-sky-700 dark:text-sky-400 tabular-nums">
                        {overview.metrics.totalAbsensiLuarWilayah ?? 0}
                      </p>
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Pengecualian otomatis
                    </span>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                    <div>
                      <p className="text-[10px] font-semibold text-slate-500 dark:text-slate-400 uppercase">
                        Penempatan Belum Lengkap
                      </p>
                      <p
                        className={`font-mono text-lg font-bold tabular-nums ${
                          (overview.metrics.totalKaryawanBelumLengkap ?? 0) > 0
                            ? 'text-amber-700 dark:text-amber-400'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {overview.metrics.totalKaryawanBelumLengkap ?? 0}
                      </p>
                    </div>
                    {(overview.metrics.totalKaryawanBelumLengkap ?? 0) > 0 ? (
                      <button
                        type="button"
                        onClick={() => setTab('accounts')}
                        className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 hover:underline"
                      >
                        Lengkapi →
                      </button>
                    ) : (
                      <span className="text-[11px] text-emerald-700 dark:text-emerald-400 font-medium">
                        Semua lengkap
                      </span>
                    )}
                  </div>
                </div>
              )}

              {tab === 'overview' && (
                <div className="space-y-5">
                  <AttendanceTrendChart title="Tren Kehadiran & Kedisiplinan Perusahaan" />
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                        Daftar Perubahan & Admin Override Terbaru
                      </h2>
                    </div>
                    <DataTable
                      data={overview?.recentOverrides ?? []}
                      columns={overrideCols}
                      getRowId={(r) => r.id}
                      loading={loading}
                      error={loadError}
                      onRetry={loadAll}
                      searchPlaceholder="Cari nama karyawan atau alasan override..."
                      searchFilter={(r, q) =>
                        (r.karyawan_nama || '').toLowerCase().includes(q) ||
                        r.alasan.toLowerCase().includes(q)
                      }
                    />
                  </div>
                </div>
              )}

              {tab === 'audit' && (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl bg-navy-900 dark:bg-slate-900 border border-transparent dark:border-slate-800 text-white text-xs flex items-center gap-3">
                    <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                    <span>
                      Audit trail bersifat <strong>append-only</strong> pada level database SQLite. Admin tidak memiliki akses untuk mengubah atau menghapus catatan audit mana pun.
                    </span>
                  </div>
                  <DataTable
                    data={audits}
                    columns={auditCols}
                    getRowId={(r) => r.id}
                    loading={loading}
                    searchPlaceholder="Cari aktor, aksi, atau alasan..."
                    searchFilter={(r, q) =>
                      r.actor_name.toLowerCase().includes(q) ||
                      r.aksi.toLowerCase().includes(q) ||
                      (r.alasan || '').toLowerCase().includes(q) ||
                      (r.karyawan_nama || '').toLowerCase().includes(q)
                    }
                    filterToolbar={
                      <>
                        <select
                          value={modulFilter}
                          onChange={(e) => setModulFilter(e.target.value)}
                          className="h-11 sm:h-9 px-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 rounded-lg w-full sm:w-auto"
                        >
                          <option value="">Semua Modul</option>
                          <option value="OVERRIDE_KEHADIRAN">OVERRIDE KEHADIRAN</option>
                          <option value="CLOSING_KOREKSI">KOREKSI CLOSING</option>
                          <option value="MONTHLY_CLOSING">MONTHLY CLOSING</option>
                          <option value="MANAJEMEN_AKUN">MANAJEMEN AKUN & ACC</option>
                          <option value="PENEMPATAN_KARYAWAN">PENEMPATAN KARYAWAN</option>
                          <option value="WILAYAH_OPERASIONAL">WILAYAH OPERASIONAL</option>
                          <option value="PENDAFTARAN_AKUN">PENDAFTARAN AKUN</option>
                          <option value="PENGATURAN_SISTEM">PENGATURAN SISTEM</option>
                          <option value="PROFIL_AKUN">PROFIL AKUN</option>
                          <option value="ABSENSI">ABSENSI</option>
                          <option value="PENGAJUAN">PENGAJUAN</option>
                          <option value="POLICY_SESI">POLICY SESI</option>
                          <option value="KALENDER_LIBUR">KALENDER LIBUR</option>
                          <option value="KERJA_KHUSUS">KERJA KHUSUS</option>
                          <option value="EXPORT_LAPORAN">EXPORT LAPORAN</option>
                        </select>
                        <select
                          value={roleFilter}
                          onChange={(e) => setRoleFilter(e.target.value)}
                          className="h-11 sm:h-9 px-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 rounded-lg w-full sm:w-auto"
                        >
                          <option value="">Semua Role</option>
                          <option value="ADMIN">ADMIN</option>
                          <option value="KARYAWAN">KARYAWAN</option>
                          <option value="SUPERADMIN">SUPERADMIN</option>
                        </select>
                      </>
                    }
                  />
                </div>
              )}

              {tab === 'evidence' && (
                <DataTable
                  data={overview?.recentEvidence ?? []}
                  columns={evidenceCols}
                  getRowId={(r) => r.id}
                  loading={loading}
                  error={loadError}
                  onRetry={loadAll}
                  searchPlaceholder="Cari nama, NIK, atau aktivitas..."
                  searchFilter={(r, q) =>
                    r.nama_lengkap.toLowerCase().includes(q) ||
                    r.nik.toLowerCase().includes(q) ||
                    r.deskripsi_aktivitas.toLowerCase().includes(q)
                  }
                />
              )}

              {tab === 'payroll' && (
                <div className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                      Rekap Kehadiran Bulanan ({bulan})
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={loading || exporting || summaries.length === 0}
                        onClick={() => void handleExport('excel')}
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <FileSpreadsheet className="w-4 h-4" />
                        Excel
                      </button>
                      <button
                        type="button"
                        disabled={loading || exporting || summaries.length === 0}
                        onClick={() => void handleExport('png')}
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <ImageIcon className="w-4 h-4" />
                        PNG
                      </button>
                      <button
                        type="button"
                        disabled={loading || exporting || summaries.length === 0}
                        onClick={() => void handleExport('jpeg')}
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Download className="w-4 h-4" />
                        JPG
                      </button>
                      <button
                        type="button"
                        disabled={loading || summaries.length === 0}
                        onClick={handlePrintPdf}
                        className="min-h-[42px] sm:min-h-[36px] px-3.5 bg-[#c0392b] hover:bg-[#a93226] text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <Printer className="w-4 h-4" />
                        Cetak / PDF
                      </button>
                    </div>
                  </div>
                  {exportErr && (
                    <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300">
                      {exportErr}
                    </div>
                  )}
                  <DataTable
                    data={summaries}
                    columns={payrollCols}
                    getRowId={(r) => r.karyawanId}
                    loading={loading}
                    searchPlaceholder="Cari NIK atau nama..."
                    searchFilter={(r, q) =>
                      r.karyawanNama.toLowerCase().includes(q) || r.nik.toLowerCase().includes(q)
                    }
                  />
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Audit Snapshot Modal */}
      {selectedAudit && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedAudit(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl max-w-2xl w-full border border-slate-200 dark:border-slate-800 overflow-hidden max-h-[92vh] sm:max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-display text-base font-bold text-slate-900 dark:text-slate-100 truncate">
                  Audit #{selectedAudit.id} · {selectedAudit.modul} ({selectedAudit.aksi})
                </p>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {selectedAudit.waktu_server} · {selectedAudit.actor_name} ({selectedAudit.actor_role})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAudit(null)}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center shrink-0"
              >
                <X className="w-5 h-5 text-slate-500 dark:text-slate-400" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 rounded-lg">
                <div>
                  <span className="text-slate-500 dark:text-slate-400">IP Address:</span>{' '}
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    {selectedAudit.ip_address}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400">Tanggal Terdampak:</span>{' '}
                  <span className="font-mono text-slate-900 dark:text-slate-100">
                    {selectedAudit.tanggal_terdampak || '—'}
                  </span>
                </div>
                <div className="sm:col-span-2">
                  <span className="text-slate-500 dark:text-slate-400">Alasan:</span>{' '}
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {selectedAudit.alasan || '—'}
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Before Snapshot
                  </p>
                  <pre className="p-3 rounded-lg bg-slate-950 text-slate-200 font-mono text-[11px] overflow-x-auto">
                    {formatAuditJson(selectedAudit.before_json)}
                  </pre>
                </div>
                <div>
                  <p className="font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    After Snapshot
                  </p>
                  <pre className="p-3 rounded-lg bg-slate-950 text-emerald-300 font-mono text-[11px] overflow-x-auto">
                    {formatAuditJson(selectedAudit.after_json)}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Photo Proof Lightbox with Prev/Next Gallery Navigation */}
      {selectedEvidence && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setSelectedEvidence(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl max-w-xl w-full overflow-hidden border border-slate-200 dark:border-slate-800 max-h-[92vh] flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                  {selectedEvidence.nama_lengkap} · {selectedEvidence.nama_sesi}
                </p>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  {selectedEvidence.tanggal} · {selectedEvidence.waktu_server.slice(11, 19)} WIB
                  {selectedEvidenceIdx >= 0 && evidenceList.length > 1
                    ? ` · ${selectedEvidenceIdx + 1}/${evidenceList.length}`
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {evidenceList.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => navigateEvidence(-1)}
                      className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200"
                      aria-label="Bukti sebelumnya"
                      title="Sebelumnya (Panah Kiri)"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateEvidence(1)}
                      className="min-w-[36px] min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-700 dark:text-slate-200"
                      aria-label="Bukti berikutnya"
                      title="Berikutnya (Panah Kanan)"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedEvidence(null)}
                  className="min-w-[36px] min-h-[36px] rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center"
                  aria-label="Tutup pratinjau"
                >
                  <X className="w-5 h-5 text-slate-500 dark:text-slate-400" />
                </button>
              </div>
            </div>
            <div className="relative bg-slate-950 flex items-center justify-center max-h-[60vh]">
              <img
                src={getAuthorizedPhotoUrl(selectedEvidence.id)}
                alt="Bukti absensi"
                className="max-h-[60vh] w-full object-contain"
              />
            </div>
            <div className="p-4 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/80 space-y-1">
              <p>
                <strong>Kantor & Bidang:</strong> {selectedEvidence.kantor_nama.split('(')[0].trim()} ·{' '}
                {selectedEvidence.bidang_nama}
              </p>
              <p>
                <strong>Aktivitas:</strong> {selectedEvidence.tipe_aktivitas} —{' '}
                {selectedEvidence.deskripsi_aktivitas}
              </p>
              {selectedEvidence.status_wilayah_absensi && (
                <p>
                  <strong>Status Wilayah:</strong>{' '}
                  {selectedEvidence.status_wilayah_absensi === 'DI_LUAR_WILAYAH'
                    ? `Di Luar Wilayah Penempatan (${selectedEvidence.wilayah_penempatan_nama_snapshot || '-'})`
                    : selectedEvidence.status_wilayah_absensi === 'DI_DALAM_WILAYAH'
                      ? `Dalam Wilayah (${selectedEvidence.wilayah_penempatan_nama_snapshot || '-'}${
                          selectedEvidence.kantor_validasi_nama
                            ? ` · ${selectedEvidence.kantor_validasi_nama}`
                            : ''
                        })`
                      : selectedEvidence.status_wilayah_absensi}
                </p>
              )}
              {selectedEvidence.alasan_pengecualian_geofence && (
                <p className="text-sky-700 dark:text-sky-300">
                  <strong>Pengecualian:</strong> {selectedEvidence.alasan_pengecualian_geofence}
                </p>
              )}
              {selectedEvidence.lokasi_alamat && (
                <p>
                  <strong>Alamat GPS:</strong> {selectedEvidence.lokasi_alamat}
                </p>
              )}
              <p className="font-mono">
                <strong>Geofence & GPS:</strong>{' '}
                {selectedEvidence.status_wilayah_absensi === 'DI_LUAR_WILAYAH'
                  ? `Bebas Geofence (${
                      selectedEvidence.lat != null && selectedEvidence.lng != null
                        ? `${selectedEvidence.lat}, ${selectedEvidence.lng}`
                        : 'GPS terekam'
                    }${selectedEvidence.accuracy_meter != null ? ` ±${selectedEvidence.accuracy_meter}m` : ''})`
                  : selectedEvidence.jarak_kantor_meter !== null
                    ? `${selectedEvidence.jarak_kantor_meter}m (${
                        selectedEvidence.dalam_geofence ? 'Dalam Radius' : 'Luar Radius'
                      })`
                    : 'Koordinat tidak ada'}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Calendar as CalendarIcon,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Download,
  ExternalLink,
  FileSpreadsheet,
  HelpCircle,
  Image as ImageIcon,
  Info,
  Lock,
  MapPin,
  Printer,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Table as TableIcon,
  Users,
  X,
  XCircle,
  ZoomIn,
} from 'lucide-react';
import { apiFetch, getAuthorizedPhotoUrl } from '../../lib/api';
import { exportPayrollToExcel, exportPayrollToImage } from '../../lib/exportUtils';
import { printOfficialPayrollReport } from '../../lib/payroll-pdf-print';
import { getServerWibYearMonth, useServerClock } from '../../lib/server-clock-client';
import type {
  AbsensiSesiRecord,
  BidangKerja,
  Kantor,
  MonthlySummary,
  PeriodePayroll,
  ResolvedDay,
  SystemSettings,
  WilayahOperasional,
} from '../../shared/types';
import { DataTable, type ColumnDef } from '../DataTable';
import { StatusBadge } from '../StatusBadge';
import { UserAvatar } from '../UserAvatar';

interface AdminPayrollTabProps {
  settings?: SystemSettings | null;
  printedByName?: string;
}

interface PhotoPreviewState {
  sessionId: number;
  karyawanNama: string;
  tanggal: string;
  namaSesi: string;
  urutanSesi: number;
  waktuWib: string;
  ketepatan: 'TEPAT_WAKTU' | 'TERLAMBAT';
  keterlambatanMenit: number;
  deskripsi: string;
  alamat: string | null;
}

type PayrollViewMode = 'summary' | 'calendar';
type CalendarDayFilter = 'ALL' | 'MASUK' | 'TIDAK_HADIR' | 'IZIN_LIBUR' | 'OVERRIDE';

const INDONESIAN_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const INDONESIAN_MONTHS = [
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
const WEEKDAY_HEADERS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];

const OVERRIDE_REASON_PRESETS = [
  'Kendala HP / baterai habis saat bertugas',
  'Gangguan sinyal / GPS di lokasi kerja',
  'Tugas lapangan darurat (terverifikasi koordinator)',
  'Lupa absen namun hadir penuh sesuai laporan',
  'Koreksi kesalahan jadwal / shift',
];

function formatBulanLabel(bulan: string): string {
  const [yStr, mStr] = bulan.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return bulan;
  return `${INDONESIAN_MONTHS[m - 1]} ${y}`;
}

function formatFullIndonesianDate(ymd: string): string {
  const [yStr, mStr, dStr] = ymd.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return ymd;
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayName = INDONESIAN_DAYS[dt.getUTCDay()];
  const monthName = INDONESIAN_MONTHS[m - 1] ?? mStr;
  return `${dayName}, ${d} ${monthName} ${y}`;
}

function formatShortDate(ymd: string): string {
  const [yStr, mStr, dStr] = ymd.split('-');
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(m) || !Number.isFinite(d)) return ymd;
  return `${d} ${INDONESIAN_MONTHS[m - 1]?.slice(0, 3) ?? mStr} ${yStr}`;
}

function shiftYearMonth(bulan: string, deltaMonths: number): string {
  const [yStr, mStr] = bulan.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return bulan;
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const nextY = dt.getUTCFullYear();
  const nextM = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${nextY}-${nextM}`;
}

function buildMonthCalendarCells(bulan: string): (string | null)[] {
  const [yStr, mStr] = bulan.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return [];

  const firstDay = new Date(Date.UTC(y, m - 1, 1));
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  // Monday-first offset: Sun(0)->6, Mon(1)->0, ..., Sat(6)->5
  const leadingBlanks = (firstDay.getUTCDay() + 6) % 7;

  const cells: (string | null)[] = [];
  for (let i = 0; i < leadingBlanks; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${yStr}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function getPayrollSourceLabel(source: ResolvedDay['payrollSource']): string {
  switch (source) {
    case 'ABSENSI':
      return 'Absensi Harian';
    case 'LIBUR_DIBAYAR':
      return 'Hari Libur (Dibayar)';
    case 'LIBUR_TIDAK_DIBAYAR':
      return 'Hari Libur (Tidak Dibayar)';
    case 'OFF_PENGGANTI':
      return 'Off Pengganti (Dibayar)';
    case 'CUTI':
      return 'Cuti Disetujui';
    case 'IZIN':
      return 'Izin Disetujui';
    case 'SAKIT':
      return 'Sakit Disetujui';
    case 'OFF':
      return 'Off Jadwal';
    case 'OVERRIDE':
      return 'Koreksi Override Admin';
    case 'TIDAK_HADIR':
      return 'Tidak Hadir / Alpa';
    case 'BELUM_SELESAI':
      return 'Belum Selesai / Berjalan';
    default:
      return source;
  }
}

function getPayrollStatusPlainLabel(status: string): string {
  if (status === 'DIHITUNG_MASUK') return 'Dihitung Masuk';
  if (status === 'TIDAK_DIHITUNG_MASUK') return 'Tidak Dihitung Masuk';
  return status.replace(/_/g, ' ');
}

function isLeaveOrOffDay(day: ResolvedDay): boolean {
  return (
    day.payrollSource === 'IZIN' ||
    day.payrollSource === 'SAKIT' ||
    day.payrollSource === 'CUTI' ||
    day.payrollSource === 'OFF' ||
    day.payrollSource === 'OFF_PENGGANTI' ||
    day.payrollSource === 'LIBUR_DIBAYAR' ||
    day.payrollSource === 'LIBUR_TIDAK_DIBAYAR'
  );
}

function isDayCountedAsTidakHadir(day: ResolvedDay): boolean {
  if (day.isOverridden && day.overrideInfo) {
    return (
      day.overrideInfo.hasil_override === 'TIDAK_DIHITUNG_MASUK' &&
      (day.dayType === 'HARI_KERJA' || day.dayType === 'KERJA_KHUSUS')
    );
  }
  return (
    day.operationalStatus === 'TIDAK_HADIR' ||
    day.operationalStatus === 'IZIN' ||
    day.operationalStatus === 'SAKIT' ||
    day.operationalStatus === 'CUTI' ||
    day.operationalStatus === 'OFF' ||
    (day.operationalStatus === 'OFF_PENGGANTI' && day.payrollStatus === 'TIDAK_DIHITUNG_MASUK')
  );
}

function formatWibTime(waktuServer: string): string {
  if (!waktuServer) return '--:--';
  const match = waktuServer.match(/(\d{2}:\d{2})/);
  return match ? `${match[1]} WIB` : waktuServer.slice(11, 16) + ' WIB';
}

function formatDateTimeStamp(iso: string | null): string {
  if (!iso) return '-';
  const datePart = iso.slice(0, 10);
  const timePart = iso.slice(11, 16);
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
    return `${formatShortDate(datePart)}${timePart ? ` · ${timePart} WIB` : ''}`;
  }
  return iso;
}

export function AdminPayrollTab({ settings = null, printedByName }: AdminPayrollTabProps) {
  const { yearMonthWib: serverYearMonth, dateWib: serverDateWib } = useServerClock(60000);
  const [bulan, setBulan] = useState(() => getServerWibYearMonth());

  const [summaries, setSummaries] = useState<MonthlySummary[]>([]);
  const [period, setPeriod] = useState<PeriodePayroll | null>(null);
  const [regions, setRegions] = useState<WilayahOperasional[]>([]);
  const [offices, setOffices] = useState<Kantor[]>([]);
  const [bidangList, setBidangList] = useState<BidangKerja[]>([]);
  const [wilayahId, setWilayahId] = useState('');
  const [kantorId, setKantorId] = useState('');
  const [bidangId, setBidangId] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Navigation & Guide
  const [viewMode, setViewMode] = useState<PayrollViewMode>('summary');
  const [showOverrideGuide, setShowOverrideGuide] = useState(false);

  // Calendar Explorer State
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [calendarSearch, setCalendarSearch] = useState('');
  const [calendarStatusFilter, setCalendarStatusFilter] = useState<CalendarDayFilter>('ALL');
  const [expandedEmployees, setExpandedEmployees] = useState<Record<number, boolean>>({});

  // Employee Detail & Override Drawer
  const [inspectSummary, setInspectSummary] = useState<MonthlySummary | null>(null);
  const [drawerSelectedDate, setDrawerSelectedDate] = useState<string | null>(null);

  // Override Modal
  const [overrideTarget, setOverrideTarget] = useState<{
    karyawanId: number;
    karyawanNama: string;
    nik?: string;
    day: ResolvedDay;
  } | null>(null);
  const [hasilOverride, setHasilOverride] = useState<'DIHITUNG_MASUK' | 'TIDAK_DIHITUNG_MASUK'>(
    'DIHITUNG_MASUK'
  );
  const [overrideAlasan, setOverrideAlasan] = useState('');
  const [postClosingConfirm, setPostClosingConfirm] = useState(false);
  const [overrideErr, setOverrideErr] = useState<string | null>(null);
  const [savingOverride, setSavingOverride] = useState(false);

  // Photo Preview Lightbox
  const [photoPreview, setPhotoPreview] = useState<PhotoPreviewState | null>(null);

  // Closing Modal
  const [closeModal, setCloseModal] = useState(false);
  const [closeNote, setCloseNote] = useState('Rekap kehadiran dan override telah divalidasi.');
  const [closing, setClosing] = useState(false);
  const [closeErr, setCloseErr] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportErr, setExportErr] = useState<string | null>(null);

  useEffect(() => {
    if (!bulan && serverYearMonth) {
      setBulan(serverYearMonth);
    }
  }, [bulan, serverYearMonth]);

  // Keep selectedDate valid for the currently chosen `bulan`
  useEffect(() => {
    if (!bulan) return;
    if (selectedDate && selectedDate.startsWith(`${bulan}-`)) return;

    if (serverDateWib && serverDateWib.startsWith(`${bulan}-`)) {
      setSelectedDate(serverDateWib);
      return;
    }

    const sampleDays = summaries[0]?.days;
    if (sampleDays && sampleDays.length > 0) {
      setSelectedDate(sampleDays[sampleDays.length - 1].tanggal);
      return;
    }

    setSelectedDate(`${bulan}-01`);
  }, [bulan, serverDateWib, summaries, selectedDate]);

  // Close topmost overlay with Escape key
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (photoPreview) {
        setPhotoPreview(null);
      } else if (overrideTarget) {
        setOverrideTarget(null);
      } else if (closeModal) {
        setCloseModal(false);
      } else if (inspectSummary) {
        setInspectSummary(null);
        setDrawerSelectedDate(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [photoPreview, overrideTarget, closeModal, inspectSummary]);

  // Collapse expanded daily rows when date, month, or region changes so list stays tidy
  useEffect(() => {
    setExpandedEmployees({});
  }, [selectedDate, bulan, wilayahId]);

  const loadSummary = useCallback(async () => {
    if (!bulan) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ bulan });
      if (wilayahId) qs.set('wilayahId', wilayahId);
      if (kantorId) qs.set('kantorId', kantorId);
      if (bidangId) qs.set('bidangId', bidangId);
      const [res, reg, off, bid] = await Promise.all([
        apiFetch<{ bulan: string; period: PeriodePayroll | null; items: MonthlySummary[] }>(
          `/api/v1/payroll/summary?${qs.toString()}`
        ),
        apiFetch<{ items: WilayahOperasional[] }>('/api/v1/master/regions').catch(() => ({
          items: [] as WilayahOperasional[],
        })),
        apiFetch<{ items: Kantor[] }>('/api/v1/master/offices'),
        apiFetch<{ items: BidangKerja[] }>('/api/v1/master/bidang'),
      ]);
      setSummaries(res.items);
      setPeriod(res.period);
      setRegions(reg.items);
      setOffices(off.items);
      setBidangList(bid.items);

      setInspectSummary((prev) =>
        prev ? res.items.find((s) => s.karyawanId === prev.karyawanId) || null : null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat rekap payroll.');
    } finally {
      setLoading(false);
    }
  }, [bulan, wilayahId, kantorId, bidangId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const visibleOffices = useMemo(() => {
    if (!wilayahId) return offices;
    if (wilayahId === 'UNASSIGNED') return offices.filter((o) => !o.wilayah_id);
    return offices.filter((o) => String(o.wilayah_id ?? '') === wilayahId);
  }, [offices, wilayahId]);

  const handleWilayahChange = useCallback(
    (nextWilayahId: string) => {
      setWilayahId(nextWilayahId);
      if (!nextWilayahId || !kantorId) return;
      const office = offices.find((o) => String(o.id) === kantorId);
      if (!office) return;
      const matches =
        nextWilayahId === 'UNASSIGNED'
          ? !office.wilayah_id
          : String(office.wilayah_id ?? '') === nextWilayahId;
      if (!matches) setKantorId('');
    },
    [kantorId, offices]
  );

  const toggleEmployeeExpanded = useCallback((karyawanId: number) => {
    setExpandedEmployees((prev) => ({
      ...prev,
      [karyawanId]: !prev[karyawanId],
    }));
  }, []);

  const openOverrideModal = useCallback(
    (target: { karyawanId: number; karyawanNama: string; nik?: string; day: ResolvedDay }) => {
      setOverrideTarget(target);
      setHasilOverride(
        target.day.payrollStatus === 'DIHITUNG_MASUK' ? 'TIDAK_DIHITUNG_MASUK' : 'DIHITUNG_MASUK'
      );
      setOverrideAlasan(target.day.overrideInfo?.alasan || '');
      setPostClosingConfirm(false);
      setOverrideErr(null);
    },
    []
  );

  const openEmployeeDrawer = useCallback((summary: MonthlySummary, focusDate: string | null = null) => {
    setInspectSummary(summary);
    setDrawerSelectedDate(focusDate);
  }, []);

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
      setExportErr(err instanceof Error ? err.message : 'Gagal mengekspor laporan payroll.');
    } finally {
      setExporting(false);
    }
  };

  const handlePrintPdf = () => {
    if (loading || summaries.length === 0) return;
    const regionLabel =
      wilayahId === 'UNASSIGNED'
        ? 'Belum Diatur Wilayah'
        : wilayahId
          ? regions.find((r) => String(r.id) === wilayahId)?.nama || 'Wilayah Terpilih'
          : '';
    const officeName = kantorId
      ? offices.find((o) => String(o.id) === kantorId)?.nama.split('(')[0].trim() || 'Kantor Terpilih'
      : '';
    const officeLabel = [regionLabel, officeName].filter(Boolean).join(' · ') || 'Semua Wilayah & Kantor';
    const bidangLabel = bidangId
      ? bidangList.find((b) => String(b.id) === bidangId)?.nama || 'Bidang Terpilih'
      : 'Semua Bidang';
    printOfficialPayrollReport({
      bulan,
      summaries,
      period,
      settings,
      officeLabel,
      bidangLabel,
      printedByName,
    });
  };

  const submitOverride = async (e: FormEvent) => {
    e.preventDefault();
    if (!overrideTarget) return;
    setSavingOverride(true);
    setOverrideErr(null);
    try {
      await apiFetch('/api/v1/payroll/override', {
        method: 'POST',
        body: JSON.stringify({
          karyawanId: overrideTarget.karyawanId,
          tanggal: overrideTarget.day.tanggal,
          hasilOverride,
          alasan: overrideAlasan.trim(),
          koreksiSetelahClosing: postClosingConfirm,
        }),
      });
      setOverrideTarget(null);
      setOverrideAlasan('');
      setPostClosingConfirm(false);
      await loadSummary();
    } catch (err) {
      setOverrideErr(err instanceof Error ? err.message : 'Gagal menyimpan koreksi override.');
    } finally {
      setSavingOverride(false);
    }
  };

  const handleClosePeriod = async (e: FormEvent) => {
    e.preventDefault();
    setClosing(true);
    setCloseErr(null);
    try {
      await apiFetch('/api/v1/payroll/close', {
        method: 'POST',
        body: JSON.stringify({ bulan, catatan: closeNote }),
      });
      setCloseModal(false);
      await loadSummary();
    } catch (err) {
      setCloseErr(err instanceof Error ? err.message : 'Gagal menutup periode payroll.');
    } finally {
      setClosing(false);
    }
  };

  // Headcount & period metrics (never sum attendance days across different employees)
  const metrics = useMemo(() => {
    const totalEmployees = summaries.length;
    const workingDaysInPeriod = summaries.reduce(
      (maxDays, s) => Math.max(maxDays, s.rincian.hariKerja),
      0
    );
    const totalOverrides = summaries.reduce((acc, s) => acc + s.rincian.totalOverride, 0);
    const totalOverrideMasuk = summaries.reduce((acc, s) => acc + s.rincian.overrideMasuk, 0);
    const totalOverrideTidakMasuk = summaries.reduce(
      (acc, s) => acc + s.rincian.overrideTidakMasuk,
      0
    );
    const employeesWithAbsence = summaries.filter((s) => s.tidakHadir > 0).length;
    const fullAttendanceEmployees = totalEmployees - employeesWithAbsence;

    const sampleDays = summaries.find((s) => s.days.length > 0)?.days ?? [];
    const firstDate = sampleDays[0]?.tanggal || '';
    const lastDate = sampleDays[sampleDays.length - 1]?.tanggal || '';
    const dateRangeLabel =
      firstDate && lastDate
        ? firstDate === lastDate
          ? formatShortDate(firstDate)
          : `${formatShortDate(firstDate)} – ${formatShortDate(lastDate)}`
        : formatBulanLabel(bulan);

    return {
      totalEmployees,
      workingDaysInPeriod,
      fullAttendanceEmployees,
      employeesWithAbsence,
      totalOverrides,
      totalOverrideMasuk,
      totalOverrideTidakMasuk,
      dateRangeLabel,
    };
  }, [summaries, bulan]);

  // Index all employee days by date (YYYY-MM-DD) for instant calendar & daily history inspection
  const dailyIndex = useMemo(() => {
    const map = new Map<
      string,
      {
        tanggal: string;
        masukCount: number;
        tidakHadirCount: number;
        izinLiburCount: number;
        overrideCount: number;
        hadirAbsenCount: number;
        holidayNames: Set<string>;
        entries: { summary: MonthlySummary; day: ResolvedDay }[];
      }
    >();

    for (const summary of summaries) {
      for (const day of summary.days) {
        let bucket = map.get(day.tanggal);
        if (!bucket) {
          bucket = {
            tanggal: day.tanggal,
            masukCount: 0,
            tidakHadirCount: 0,
            izinLiburCount: 0,
            overrideCount: 0,
            hadirAbsenCount: 0,
            holidayNames: new Set<string>(),
            entries: [],
          };
          map.set(day.tanggal, bucket);
        }
        bucket.entries.push({ summary, day });
        if (day.payrollStatus === 'DIHITUNG_MASUK') bucket.masukCount += 1;
        if (isDayCountedAsTidakHadir(day)) bucket.tidakHadirCount += 1;
        if (day.payrollSource === 'ABSENSI') bucket.hadirAbsenCount += 1;
        if (isLeaveOrOffDay(day)) bucket.izinLiburCount += 1;
        if (day.isOverridden) bucket.overrideCount += 1;
        if (day.holidayInfo?.nama) bucket.holidayNames.add(day.holidayInfo.nama);
      }
    }

    return map;
  }, [summaries]);

  const calendarCells = useMemo(() => buildMonthCalendarCells(bulan), [bulan]);

  const selectedDateBucket = useMemo(
    () => (selectedDate ? dailyIndex.get(selectedDate) ?? null : null),
    [dailyIndex, selectedDate]
  );

  const filteredSelectedDateEntries = useMemo(() => {
    if (!selectedDateBucket) return [];
    const q = calendarSearch.trim().toLowerCase();
    return selectedDateBucket.entries.filter(({ summary, day }) => {
      if (q) {
        const hit =
          summary.karyawanNama.toLowerCase().includes(q) ||
          summary.nik.toLowerCase().includes(q) ||
          summary.kantorNama.toLowerCase().includes(q) ||
          summary.bidangNama.toLowerCase().includes(q) ||
          (summary.wilayahNama || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      if (calendarStatusFilter === 'MASUK') return day.payrollStatus === 'DIHITUNG_MASUK';
      if (calendarStatusFilter === 'TIDAK_HADIR') return isDayCountedAsTidakHadir(day);
      if (calendarStatusFilter === 'IZIN_LIBUR') return isLeaveOrOffDay(day);
      if (calendarStatusFilter === 'OVERRIDE') return day.isOverridden;
      return true;
    });
  }, [selectedDateBucket, calendarSearch, calendarStatusFilter]);

  const areAllVisibleExpanded = useMemo(() => {
    if (filteredSelectedDateEntries.length === 0) return false;
    return filteredSelectedDateEntries.every(({ summary }) => Boolean(expandedEmployees[summary.karyawanId]));
  }, [filteredSelectedDateEntries, expandedEmployees]);

  const toggleExpandAllVisible = useCallback(() => {
    if (areAllVisibleExpanded) {
      setExpandedEmployees({});
      return;
    }
    const next: Record<number, boolean> = {};
    for (const { summary } of filteredSelectedDateEntries) {
      next[summary.karyawanId] = true;
    }
    setExpandedEmployees(next);
  }, [areAllVisibleExpanded, filteredSelectedDateEntries]);

  // Drawer per-employee day map & filtered day list
  const drawerDayMap = useMemo(() => {
    const map = new Map<string, ResolvedDay>();
    if (!inspectSummary) return map;
    for (const d of inspectSummary.days) map.set(d.tanggal, d);
    return map;
  }, [inspectSummary]);

  const drawerDaysToRender = useMemo(() => {
    if (!inspectSummary) return [];
    if (drawerSelectedDate) {
      const found = drawerDayMap.get(drawerSelectedDate);
      return found ? [found] : [];
    }
    return [...inspectSummary.days].reverse();
  }, [inspectSummary, drawerSelectedDate, drawerDayMap]);

  const activeScopeLabel = useMemo(() => {
    const parts: string[] = [];
    if (wilayahId === 'UNASSIGNED') {
      parts.push('Belum Diatur Wilayah');
    } else if (wilayahId) {
      const region = regions.find((r) => String(r.id) === wilayahId);
      if (region) parts.push(region.nama);
    }
    if (kantorId) {
      const office = offices.find((o) => String(o.id) === kantorId);
      if (office) parts.push(office.nama.split('(')[0].trim());
    }
    if (bidangId) {
      const bidang = bidangList.find((b) => String(b.id) === bidangId);
      if (bidang) parts.push(bidang.nama);
    }
    return parts.length > 0 ? parts.join(' · ') : 'Semua Wilayah, Kantor & Bidang';
  }, [wilayahId, kantorId, bidangId, regions, offices, bidangList]);

  const columns: ColumnDef<MonthlySummary>[] = [
    {
      key: 'nama',
      header: 'Karyawan',
      sortValue: (r) => r.karyawanNama,
      render: (r) => (
        <div className="flex items-center gap-2.5 min-w-0">
          <UserAvatar
            karyawanId={r.karyawanId}
            name={r.karyawanNama}
            role="KARYAWAN"
            subtitle={`${r.bidangNama} · ${r.kantorNama.split('(')[0].trim()}`}
            size="sm"
            className="!rounded-full shrink-0"
          />
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
              {r.karyawanNama}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              <span className="font-mono">{r.nik}</span> · {r.bidangNama} ·{' '}
              {r.kantorNama.split('(')[0].trim()}
              {r.wilayahNama ? ` · ${r.wilayahNama}` : ''}
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'rincian',
      header: 'Rincian Kehadiran',
      render: (r) => {
        const izinSakitCuti = r.rincian.izin + r.rincian.sakit + r.rincian.cuti;
        return (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium tabular-nums">
              Hadir: <strong className="font-mono">{r.rincian.hadirAbsensi}</strong>
            </span>
            {r.rincian.liburDihitungMasuk > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 font-medium tabular-nums">
                Libur Dibayar: <strong className="font-mono">{r.rincian.liburDihitungMasuk}</strong>
              </span>
            )}
            {r.rincian.offDihitungMasuk > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-medium tabular-nums">
                Off Pengganti: <strong className="font-mono">{r.rincian.offDihitungMasuk}</strong>
              </span>
            )}
            {izinSakitCuti > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-purple-50 dark:bg-purple-950/50 text-purple-700 dark:text-purple-300 font-medium tabular-nums">
                Izin/Sakit/Cuti: <strong className="font-mono">{izinSakitCuti}</strong>
              </span>
            )}
            {r.rincian.terlambat > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-300 font-medium tabular-nums">
                Telat: <strong className="font-mono">{r.rincian.terlambat}x</strong>
              </span>
            )}
            {r.rincian.totalOverride > 0 && (
              <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 border border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-300 font-semibold tabular-nums">
                Override: <strong className="font-mono">{r.rincian.totalOverride}x</strong>
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'tidakHadir',
      header: 'Tidak Hadir',
      align: 'right',
      sortValue: (r) => r.tidakHadir,
      render: (r) =>
        r.tidakHadir > 0 ? (
          <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 font-mono text-sm font-bold text-red-700 dark:text-red-300 tabular-nums">
            {r.tidakHadir} hari
          </span>
        ) : (
          <span className="font-mono text-xs text-slate-400 dark:text-slate-500 tabular-nums">
            0 hari
          </span>
        ),
    },
    {
      key: 'hariMasuk',
      header: 'Total Hari Masuk',
      align: 'right',
      sortValue: (r) => r.hariMasuk,
      render: (r) => (
        <div className="inline-flex flex-col items-end">
          <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 font-mono text-sm font-bold text-emerald-700 dark:text-emerald-300 tabular-nums">
            {r.hariMasuk} hari
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
            dari {r.days.length} hari kalender
          </span>
        </div>
      ),
    },
    {
      key: 'aksi',
      header: 'Detail & Koreksi',
      align: 'right',
      render: (r) => (
        <button
          type="button"
          onClick={() => openEmployeeDrawer(r, null)}
          className="min-h-[38px] sm:min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-navy-900 dark:text-slate-100 whitespace-nowrap"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          Detail & Override
        </button>
      ),
    },
  ];

  const renderSessionProofCard = (
    s: AbsensiSesiRecord,
    karyawanNama: string,
    tanggal: string
  ) => {
    const waktuWib = formatWibTime(s.waktu_server);
    const hasCoords = typeof s.lat === 'number' && typeof s.lng === 'number';
    const mapsUrl = hasCoords ? `https://www.google.com/maps?q=${s.lat},${s.lng}` : null;

    return (
      <div
        key={s.id}
        className="flex items-start gap-3 py-2.5 first:pt-1 last:pb-1 text-xs min-w-0"
      >
        {s.has_foto ? (
          <button
            type="button"
            onClick={() =>
              setPhotoPreview({
                sessionId: s.id,
                karyawanNama,
                tanggal,
                namaSesi: s.nama_sesi,
                urutanSesi: s.urutan_sesi,
                waktuWib,
                ketepatan: s.status_ketepatan,
                keterlambatanMenit: s.keterlambatan_menit,
                deskripsi: s.deskripsi_aktivitas,
                alamat: s.alasan_pengecualian_geofence || s.lokasi_alamat || null,
              })
            }
            className="group relative w-11 h-11 rounded-lg overflow-hidden shrink-0 border border-slate-200 dark:border-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            title="Klik untuk perbesar foto absensi"
          >
            <img
              src={getAuthorizedPhotoUrl(s.id)}
              alt={s.nama_sesi}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform"
            />
            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition-colors flex items-center justify-center">
              <ZoomIn className="w-4 h-4 text-white opacity-0 group-hover:opacity-100 transition-opacity" />
            </span>
          </button>
        ) : (
          <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center shrink-0 text-slate-400">
            <Clock className="w-4 h-4" />
          </div>
        )}

        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
              <span className="font-semibold text-slate-900 dark:text-slate-100">
                Sesi {s.urutan_sesi} · {s.nama_sesi}
              </span>
              <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                /
              </span>
              <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                {waktuWib}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
              {s.status_ketepatan === 'TERLAMBAT' ? (
                <span className="font-semibold text-amber-700 dark:text-amber-400 tabular-nums">
                  Terlambat {s.keterlambatan_menit > 0 ? `+${s.keterlambatan_menit}m` : ''}
                </span>
              ) : (
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  Tepat Waktu
                </span>
              )}
              {(s.status_wilayah_absensi === 'DI_LUAR_WILAYAH' ||
                s.status_wilayah_absensi === 'DI_DALAM_WILAYAH' ||
                s.jarak_kantor_meter !== null) && (
                <>
                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  {s.status_wilayah_absensi === 'DI_LUAR_WILAYAH' ? (
                    <span className="font-medium text-sky-700 dark:text-sky-400">
                      Luar Wilayah (Bebas Geofence)
                    </span>
                  ) : s.status_wilayah_absensi === 'DI_DALAM_WILAYAH' ? (
                    <span className="font-medium text-slate-600 dark:text-slate-300">
                      Dalam Wilayah{s.kantor_validasi_nama ? ` · ${s.kantor_validasi_nama}` : ''}
                    </span>
                  ) : (
                    <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                      {Math.round(s.jarak_kantor_meter ?? 0)} m ({s.dalam_geofence ? 'Dalam Radius' : 'Luar Radius'})
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          {s.deskripsi_aktivitas && (
            <p className="text-slate-700 dark:text-slate-300 break-words leading-snug">
              {s.deskripsi_aktivitas}
            </p>
          )}

          {(s.alasan_pengecualian_geofence || s.lokasi_alamat || mapsUrl) && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
              {(s.alasan_pengecualian_geofence || s.lokasi_alamat) && (
                <span className="inline-flex items-start gap-1 min-w-0 break-words">
                  <MapPin className="w-3 h-3 mt-0.5 shrink-0 text-slate-400" />
                  <span>{s.alasan_pengecualian_geofence || s.lokasi_alamat}</span>
                </span>
              )}
              {mapsUrl && (
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 font-semibold text-brand-600 dark:text-brand-400 hover:underline shrink-0 whitespace-nowrap"
                >
                  Peta
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderDayContextBanners = (day: ResolvedDay) => (
    <div className="space-y-1.5">
      {day.holidayInfo && (
        <div className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/70 text-[11px] text-sky-900 dark:text-sky-200">
          <strong>Hari Libur:</strong> {day.holidayInfo.nama} (
          {day.holidayInfo.dihitung_masuk ? 'Dihitung Masuk' : 'Tidak Dihitung Masuk'})
        </div>
      )}
      {day.kerjaKhususInfo && (
        <div className="px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-[11px] text-indigo-900 dark:text-indigo-200">
          <strong>Kerja Khusus:</strong> {day.kerjaKhususInfo.nama_project}
          {day.kerjaKhususInfo.keterangan ? ` · ${day.kerjaKhususInfo.keterangan}` : ''}
        </div>
      )}
      {day.offPenggantiInfo && (
        <div className="px-2.5 py-1.5 rounded-lg bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800/70 text-[11px] text-violet-900 dark:text-violet-200">
          <strong>Off Pengganti:</strong> Hak dari kerja khusus {day.offPenggantiInfo.namaProject} (
          {formatShortDate(day.offPenggantiInfo.tanggalKerjaSumber)})
        </div>
      )}
      {day.pengajuanInfo && !day.offPenggantiInfo && (
        <div className="px-2.5 py-1.5 rounded-lg bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/70 text-[11px] text-purple-900 dark:text-purple-200">
          <strong>Pengajuan {day.pengajuanInfo.jenis.replace(/_/g, ' ')}:</strong>{' '}
          {day.pengajuanInfo.alasan || '-'}
        </div>
      )}
      {day.isOverridden && day.overrideInfo && (
        <div className="px-3 py-2 rounded-lg bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-xs text-amber-950 dark:text-amber-200 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <strong>Koreksi Override Aktif:</strong>
            <span>{getPayrollStatusPlainLabel(day.overrideInfo.hasil_awal)}</span>
            <span>→</span>
            <strong className="underline">
              {getPayrollStatusPlainLabel(day.overrideInfo.hasil_override)}
            </strong>
          </div>
          <p className="text-[11px] text-amber-900/90 dark:text-amber-200/90">
            Alasan: {day.overrideInfo.alasan}
            {day.overrideInfo.admin_nama ? ` · Oleh ${day.overrideInfo.admin_nama}` : ''}
          </p>
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Page Header & Action Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
                Rekap Payroll, Override & Closing
              </h1>
              <StatusBadge status={period?.status === 'CLOSED' ? 'CLOSED' : 'OPEN'} />
            </div>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400">
              Lihat total <strong>Hari Masuk</strong> masing-masing karyawan untuk dasar
              penggajian bulan <strong>{formatBulanLabel(bulan)}</strong>, cek riwayat absen per
              tanggal di kalender, dan lakukan koreksi override bila diperlukan.
            </p>
          </div>

          {/* Month Picker + Closing Action */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 p-1">
              <button
                type="button"
                onClick={() => setBulan((prev) => shiftYearMonth(prev, -1))}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                title="Bulan sebelumnya"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <input
                type="month"
                value={bulan}
                onChange={(e) => {
                  if (e.target.value) setBulan(e.target.value);
                }}
                aria-label="Pilih bulan payroll"
                className="h-8 px-2 text-xs sm:text-sm font-mono font-semibold bg-transparent text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setBulan((prev) => shiftYearMonth(prev, 1))}
                className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-white dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                title="Bulan berikutnya"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {period?.status !== 'CLOSED' && (
              <button
                type="button"
                disabled={loading || summaries.length === 0}
                onClick={() => {
                  setCloseErr(null);
                  setCloseModal(true);
                }}
                className="h-10 px-4 bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Lock className="w-3.5 h-3.5" />
                Tutup Periode
              </button>
            )}
          </div>
        </div>

        {/* Closed Period Banner */}
        {period?.status === 'CLOSED' && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300">
            <div className="flex items-center gap-2 min-w-0">
              <Lock className="w-4 h-4 text-slate-600 dark:text-slate-400 shrink-0" />
              <span className="break-words">
                Periode <strong>{formatBulanLabel(bulan)}</strong> sudah dikunci (CLOSED)
                {period.ditutup_oleh_nama ? ` oleh ${period.ditutup_oleh_nama}` : ''}
                {period.ditutup_pada ? ` pada ${formatDateTimeStamp(period.ditutup_pada)}` : ''}.
                {period.catatan_closing ? ` Catatan: "${period.catatan_closing}"` : ''}
              </span>
            </div>
          </div>
        )}

        {/* Shared Filters + Export Toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={wilayahId}
              onChange={(e) => handleWilayahChange(e.target.value)}
              aria-label="Filter wilayah operasional"
              className="h-9 px-3 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
            >
              <option value="">Semua Wilayah Operasional</option>
              {regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.nama}
                  {r.aktif === 0 ? ' (Nonaktif)' : ''}
                </option>
              ))}
              <option value="UNASSIGNED">Belum Diatur Wilayah</option>
            </select>
            <select
              value={kantorId}
              onChange={(e) => setKantorId(e.target.value)}
              aria-label="Filter kantor"
              className="h-9 px-3 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
            >
              <option value="">{wilayahId ? 'Semua Kantor di Wilayah Ini' : 'Semua Kantor'}</option>
              {visibleOffices.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.nama}
                </option>
              ))}
            </select>
            <select
              value={bidangId}
              onChange={(e) => setBidangId(e.target.value)}
              aria-label="Filter bidang"
              className="h-9 px-3 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
            >
              <option value="">Semua Bidang</option>
              {bidangList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.nama}
                </option>
              ))}
            </select>
            {(wilayahId || kantorId || bidangId) && (
              <button
                type="button"
                onClick={() => {
                  setWilayahId('');
                  setKantorId('');
                  setBidangId('');
                }}
                className="h-9 px-2.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg whitespace-nowrap"
              >
                Reset Filter
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hidden sm:inline">
              Unduh Laporan:
            </span>
            <button
              type="button"
              disabled={loading || exporting || summaries.length === 0}
              onClick={() => void handleExport('excel')}
              className="h-9 px-3 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 flex-1 sm:flex-none disabled:opacity-50"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              disabled={loading || exporting || summaries.length === 0}
              onClick={() => void handleExport('png')}
              className="h-9 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 flex-1 sm:flex-none disabled:opacity-50"
            >
              <ImageIcon className="w-3.5 h-3.5" />
              PNG
            </button>
            <button
              type="button"
              disabled={loading || exporting || summaries.length === 0}
              onClick={() => void handleExport('jpeg')}
              className="h-9 px-3 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 flex-1 sm:flex-none disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              JPG
            </button>
            <button
              type="button"
              disabled={loading || summaries.length === 0}
              onClick={handlePrintPdf}
              className="h-9 px-3 bg-[#c0392b] hover:bg-[#a93226] text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 flex-1 sm:flex-none disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak / PDF
            </button>
          </div>
        </div>
      </div>

      {exportErr && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{exportErr}</span>
        </div>
      )}

      {/* 4 Headcount & Period KPI Cards (no misleading cross-employee day summation) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        {/* Total Karyawan */}
        <div className="bg-navy-900 dark:bg-slate-900 border border-navy-800 dark:border-brand-700/60 text-white rounded-2xl p-4 sm:p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-brand-200 font-semibold">
              Total Karyawan
            </p>
            <Users className="w-4 h-4 text-brand-300 shrink-0" />
          </div>
          <div className="mt-2">
            <p className="font-mono text-2xl sm:text-3xl font-bold tabular-nums">
              {metrics.totalEmployees}{' '}
              <span className="text-sm font-sans font-medium text-slate-300">orang</span>
            </p>
            <p className="text-[11px] text-slate-300 mt-1 truncate">
              Cakupan: {activeScopeLabel}
            </p>
          </div>
        </div>

        {/* Hari Kerja Tercatat pada Periode */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
              Hari Kerja Tercatat
            </p>
            <CalendarDays className="w-4 h-4 text-brand-600 dark:text-brand-400 shrink-0" />
          </div>
          <div className="mt-2">
            <p className="font-mono text-2xl sm:text-3xl font-bold text-slate-900 dark:text-slate-100 tabular-nums">
              {metrics.workingDaysInPeriod}{' '}
              <span className="text-sm font-sans font-medium text-slate-500 dark:text-slate-400">
                hari
              </span>
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 truncate">
              Data: {metrics.dateRangeLabel}
            </p>
          </div>
        </div>

        {/* Karyawan Hadir Penuh (0 Tidak Hadir) */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
              Hadir Penuh (0 Alpa)
            </p>
            <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
          </div>
          <div className="mt-2">
            <p className="font-mono text-2xl sm:text-3xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {metrics.fullAttendanceEmployees}{' '}
              <span className="text-sm font-sans font-medium text-slate-500 dark:text-slate-400">
                orang
              </span>
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              {metrics.employeesWithAbsence > 0
                ? `${metrics.employeesWithAbsence} karyawan memiliki catatan tidak hadir`
                : 'Semua karyawan nihil tidak hadir'}
            </p>
          </div>
        </div>

        {/* Koreksi Override */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 font-semibold">
              Koreksi Override
            </p>
            <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
          </div>
          <div className="mt-2">
            <p className="font-mono text-2xl sm:text-3xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">
              {metrics.totalOverrides}{' '}
              <span className="text-sm font-sans font-medium text-slate-500 dark:text-slate-400">
                kasus
              </span>
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
              {metrics.totalOverrides > 0
                ? `+${metrics.totalOverrideMasuk} jadi masuk · ${metrics.totalOverrideTidakMasuk} tidak masuk`
                : 'Koreksi manual tercatat di Audit Trail'}
            </p>
          </div>
        </div>
      </div>

      {/* Plain-Language "Apa itu Override?" Guide Card */}
      <div className="rounded-2xl border border-amber-200/90 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/25 overflow-hidden">
        <button
          type="button"
          onClick={() => setShowOverrideGuide((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-amber-100/50 dark:hover:bg-amber-950/40 transition-colors"
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <HelpCircle className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-bold text-amber-950 dark:text-amber-200">
                Apa itu Override (Koreksi Payroll)?
              </p>
              <p className="text-xs text-amber-900/85 dark:text-amber-200/80 mt-0.5">
                Fitur koreksi manual oleh Admin untuk mengubah hitungan gaji tanggal tertentu
                (menjadi <strong>Dihitung Masuk</strong> atau <strong>Tidak Dihitung Masuk</strong>)
                saat ada kendala teknis seperti HP rusak, sinyal/GPS error, atau lupa absen.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800 dark:text-amber-300 shrink-0">
            {showOverrideGuide ? 'Sembunyikan' : 'Detail Panduan'}
            {showOverrideGuide ? (
              <ChevronUp className="w-4 h-4" />
            ) : (
              <ChevronDown className="w-4 h-4" />
            )}
          </span>
        </button>

        {showOverrideGuide && (
          <div className="px-4 pb-4 pt-1 border-t border-amber-200/70 dark:border-amber-800/60 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-amber-950/90 dark:text-amber-100/90">
            <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-amber-200/60 dark:border-amber-800/50 space-y-1">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                1. Kapan Override digunakan?
              </p>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                Gunakan saat karyawan terbukti bekerja namun tidak sempat absen (HP mati, GPS/sinyal
                gangguan, tugas darurat), atau sebaliknya bila data absensi perlu dibatalkan dari
                hitungan gaji.
              </p>
            </div>
            <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-amber-200/60 dark:border-amber-800/50 space-y-1">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                2. Tidak memalsukan bukti absensi
              </p>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                Override <strong>hanya mengubah status hitungan gaji (Payroll)</strong>, tidak
                membuat foto/GPS palsu dan tidak menghapus riwayat asli. Nama admin, waktu, dan
                alasan otomatis tercatat di <strong>Audit Trail Superadmin</strong>.
              </p>
            </div>
            <div className="p-3 rounded-xl bg-white/80 dark:bg-slate-900/70 border border-amber-200/60 dark:border-amber-800/50 space-y-1">
              <p className="font-bold text-slate-900 dark:text-slate-100">
                3. Apa bedanya dengan Closing?
              </p>
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                <strong>Tutup Periode (Closing)</strong> mengunci rekap bulanan setelah semua data
                dicek. Jika masih perlu Override setelah Closing, admin wajib mencentang konfirmasi{' '}
                <em>Koreksi Pasca-Closing</em>.
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Mode Switcher: Rekap Akumulasi vs Kalender & Riwayat per Tanggal */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setViewMode('summary')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              viewMode === 'summary'
                ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <TableIcon className="w-4 h-4" />
            Rekap Hari Masuk per Karyawan
          </button>
          <button
            type="button"
            onClick={() => setViewMode('calendar')}
            className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
              viewMode === 'calendar'
                ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            <CalendarDays className="w-4 h-4" />
            Kalender & Riwayat Tanggal
          </button>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          {viewMode === 'summary'
            ? 'Klik "Detail & Override" pada karyawan untuk melihat kalender & koreksi harian.'
            : 'Pilih tanggal pada kalender untuk melihat riwayat absen lengkap seluruh karyawan.'}
        </p>
      </div>

      {/* VIEW 1: Rekap Akumulasi Karyawan */}
      {viewMode === 'summary' && (
        <DataTable
          data={summaries}
          columns={columns}
          getRowId={(r) => r.karyawanId}
          loading={loading}
          error={error}
          onRetry={loadSummary}
          searchPlaceholder="Cari nama karyawan, NIK, wilayah, kantor, atau bidang..."
          searchFilter={(r, q) =>
            r.karyawanNama.toLowerCase().includes(q) ||
            r.nik.toLowerCase().includes(q) ||
            r.kantorNama.toLowerCase().includes(q) ||
            r.bidangNama.toLowerCase().includes(q) ||
            (r.wilayahNama || '').toLowerCase().includes(q)
          }
        />
      )}

      {/* VIEW 2: Interactive Monthly Calendar & Daily Attendance History */}
      {viewMode === 'calendar' && (
        <div className="space-y-4">
          {error && (
            <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => void loadSummary()}
                className="px-3 py-1.5 rounded-lg bg-red-700 text-white font-semibold"
              >
                Coba Lagi
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 sm:gap-5 items-start">
            {/* Interactive Calendar Grid */}
            <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <CalendarIcon className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                    {formatBulanLabel(bulan)}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Klik tanggal untuk melihat detail riwayat absen karyawan
                  </p>
                </div>
                {serverDateWib && serverDateWib.startsWith(`${bulan}-`) && (
                  <button
                    type="button"
                    onClick={() => setSelectedDate(serverDateWib)}
                    className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-brand-50 dark:bg-brand-950/50 text-brand-700 dark:text-brand-300 hover:bg-brand-100 dark:hover:bg-brand-900/60"
                  >
                    Hari Ini
                  </button>
                )}
              </div>

              {/* Weekday Headers */}
              <div className="grid grid-cols-7 gap-1.5 text-center">
                {WEEKDAY_HEADERS.map((dayName, idx) => (
                  <div
                    key={dayName}
                    className={`text-[11px] font-bold py-1 ${
                      idx === 6
                        ? 'text-red-500 dark:text-red-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {dayName}
                  </div>
                ))}
              </div>

              {/* Calendar Day Cells */}
              {loading ? (
                <div className="grid grid-cols-7 gap-1.5">
                  {Array.from({ length: 35 }).map((_, i) => (
                    <div
                      key={i}
                      className="h-16 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                    />
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-7 gap-1.5">
                  {calendarCells.map((ymd, idx) => {
                    if (!ymd) {
                      return <div key={`blank-${idx}`} className="h-16 rounded-xl" />;
                    }
                    const dayNum = Number(ymd.slice(8, 10));
                    const bucket = dailyIndex.get(ymd);
                    const isSelected = ymd === selectedDate;
                    const isToday = ymd === serverDateWib;
                    const isHoliday = (bucket?.holidayNames.size ?? 0) > 0;
                    const isSunday = idx % 7 === 6;

                    return (
                      <button
                        key={ymd}
                        type="button"
                        onClick={() => setSelectedDate(ymd)}
                        className={`relative h-16 sm:h-[72px] p-1.5 rounded-xl border text-left flex flex-col justify-between transition-all focus:outline-none focus:ring-2 focus:ring-brand-500 ${
                          isSelected
                            ? 'bg-navy-900 dark:bg-brand-600 text-white border-navy-900 dark:border-brand-500 shadow-sm'
                            : isHoliday
                              ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800/60 hover:border-sky-400 dark:hover:border-sky-600 text-slate-900 dark:text-slate-100'
                              : 'bg-slate-50/70 dark:bg-slate-800/50 border-slate-200/80 dark:border-slate-700/70 hover:border-slate-400 dark:hover:border-slate-500 text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-0.5 w-full">
                          <span
                            className={`font-mono text-xs font-bold leading-none ${
                              isSelected
                                ? 'text-white'
                                : isSunday || isHoliday
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-800 dark:text-slate-100'
                            }`}
                          >
                            {dayNum}
                          </span>
                          <div className="flex items-center gap-0.5">
                            {isToday && (
                              <span
                                className={`w-1.5 h-1.5 rounded-full ${
                                  isSelected ? 'bg-emerald-300' : 'bg-brand-600 dark:bg-brand-400'
                                }`}
                                title="Hari ini"
                              />
                            )}
                            {bucket && bucket.overrideCount > 0 && (
                              <span
                                className="w-1.5 h-1.5 rounded-full bg-amber-400"
                                title={`${bucket.overrideCount} override`}
                              />
                            )}
                          </div>
                        </div>

                        {bucket ? (
                          <div className="space-y-0.5 w-full">
                            <div className="flex items-center gap-1 text-[10px] font-mono font-bold leading-none">
                              <span
                                className={
                                  isSelected
                                    ? 'text-emerald-300'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }
                              >
                                {bucket.masukCount}M
                              </span>
                              {bucket.tidakHadirCount > 0 && (
                                <span
                                  className={
                                    isSelected ? 'text-red-300' : 'text-red-600 dark:text-red-400'
                                  }
                                >
                                  {bucket.tidakHadirCount}A
                                </span>
                              )}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[10px] text-slate-400">-</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Compact Calendar Legend */}
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1">
                  <strong className="font-mono text-emerald-700 dark:text-emerald-400">M</strong>=
                  Dihitung Masuk
                </span>
                <span className="inline-flex items-center gap-1">
                  <strong className="font-mono text-red-600 dark:text-red-400">A</strong>= Tidak
                  Hadir
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  Ada Override
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded bg-sky-100 border border-sky-300 dark:bg-sky-950/60 dark:border-sky-700" />
                  Hari Libur
                </span>
              </div>
            </div>

            {/* Daily Attendance History Detail Panel */}
            <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
              {/* Selected Date Header */}
              <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-600 dark:text-brand-400">
                      Riwayat Absensi Tanggal Terpilih
                    </p>
                    <h3 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                      {selectedDate ? formatFullIndonesianDate(selectedDate) : 'Pilih Tanggal'}
                    </h3>
                  </div>
                  {selectedDateBucket && selectedDateBucket.holidayNames.size > 0 && (
                    <span className="px-2.5 py-1 rounded-lg bg-sky-100 dark:bg-sky-950/60 text-sky-900 dark:text-sky-200 text-xs font-semibold">
                      Libur: {Array.from(selectedDateBucket.holidayNames).join(', ')}
                    </span>
                  )}
                </div>

                {/* Daily Counter Chips */}
                {selectedDateBucket && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200/80 dark:border-emerald-800/60">
                      <p className="text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                        Dihitung Masuk
                      </p>
                      <p className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {selectedDateBucket.masukCount}
                      </p>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200/80 dark:border-red-800/60">
                      <p className="text-[10px] font-semibold text-red-800 dark:text-red-300">
                        Tidak Hadir
                      </p>
                      <p className="font-mono text-lg font-bold text-red-700 dark:text-red-400 tabular-nums">
                        {selectedDateBucket.tidakHadirCount}
                      </p>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-purple-50 dark:bg-purple-950/40 border border-purple-200/80 dark:border-purple-800/60">
                      <p className="text-[10px] font-semibold text-purple-800 dark:text-purple-300">
                        Izin / Off / Libur
                      </p>
                      <p className="font-mono text-lg font-bold text-purple-700 dark:text-purple-400 tabular-nums">
                        {selectedDateBucket.izinLiburCount}
                      </p>
                    </div>
                    <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60">
                      <p className="text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                        Koreksi Override
                      </p>
                      <p className="font-mono text-lg font-bold text-amber-700 dark:text-amber-400 tabular-nums">
                        {selectedDateBucket.overrideCount}
                      </p>
                    </div>
                  </div>
                )}

                {/* Search + Operational Region + Status Filter for Selected Date */}
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <div className="relative sm:col-span-7">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={calendarSearch}
                        onChange={(e) => setCalendarSearch(e.target.value)}
                        placeholder="Cari nama, NIK, kantor, atau wilayah..."
                        className="w-full h-9 pl-9 pr-3 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                      />
                    </div>
                    <div className="sm:col-span-5">
                      <select
                        value={wilayahId}
                        onChange={(e) => handleWilayahChange(e.target.value)}
                        aria-label="Pilih operasional wilayah"
                        className="w-full h-9 px-3 text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-brand-500/30 focus:border-brand-500"
                      >
                        <option value="">Semua Wilayah Operasional</option>
                        {regions.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.nama}
                            {r.aktif === 0 ? ' (Nonaktif)' : ''}
                          </option>
                        ))}
                        <option value="UNASSIGNED">Belum Diatur Wilayah</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100/90 dark:bg-slate-900/70 border border-slate-200/80 dark:border-slate-700/70">
                      {(
                        [
                          { id: 'ALL', label: 'Semua' },
                          { id: 'MASUK', label: 'Masuk' },
                          { id: 'TIDAK_HADIR', label: 'Tidak Hadir' },
                          { id: 'IZIN_LIBUR', label: 'Izin/Libur' },
                          { id: 'OVERRIDE', label: 'Override' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setCalendarStatusFilter(f.id)}
                          className={`px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                            calendarStatusFilter === f.id
                              ? 'bg-white dark:bg-slate-800 text-navy-900 dark:text-white shadow-sm'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>

                    {filteredSelectedDateEntries.length > 0 && (
                      <div className="flex items-center gap-2.5 text-xs">
                        <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                          <strong className="font-mono text-slate-800 dark:text-slate-200">
                            {filteredSelectedDateEntries.length}
                          </strong>{' '}
                          karyawan
                        </span>
                        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={toggleExpandAllVisible}
                          className="font-semibold text-brand-600 dark:text-brand-400 hover:underline whitespace-nowrap shrink-0"
                        >
                          {areAllVisibleExpanded ? 'Tutup Semua' : 'Buka Semua'}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Collapsible Employee Attendance Accordion List (Hidden by Default) */}
              <div className="max-h-[680px] overflow-y-auto overscroll-contain">
                {loading ? (
                  <div className="p-4 sm:p-5 space-y-2.5">
                    {Array.from({ length: 6 }).map((_, i) => (
                      <div
                        key={i}
                        className="h-14 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                      />
                    ))}
                  </div>
                ) : filteredSelectedDateEntries.length === 0 ? (
                  <div className="py-12 px-5 text-center space-y-1.5">
                    <Info className="w-6 h-6 text-slate-400 mx-auto" />
                    <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">
                      Tidak ada data absensi untuk filter ini
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Coba ubah wilayah operasional, filter status, atau pilih tanggal lain pada kalender.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-slate-800">
                    {filteredSelectedDateEntries.map(({ summary, day }) => {
                      const isExpanded = Boolean(expandedEmployees[summary.karyawanId]);
                      const officeShort = summary.kantorNama.split('(')[0].trim();

                      return (
                        <div key={`${summary.karyawanId}-${day.tanggal}`} className="bg-white dark:bg-slate-900">
                          {/* Clickable Summary Row — Click to Reveal/Hide Details */}
                          <button
                            type="button"
                            onClick={() => toggleEmployeeExpanded(summary.karyawanId)}
                            aria-expanded={isExpanded}
                            className={`w-full text-left px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
                              isExpanded
                                ? 'bg-slate-50/90 dark:bg-slate-800/55'
                                : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/35'
                            }`}
                          >
                            <div className="flex items-center gap-3 min-w-0 flex-1">
                              <UserAvatar
                                karyawanId={summary.karyawanId}
                                name={summary.karyawanNama}
                                role="KARYAWAN"
                                subtitle={`${summary.bidangNama} · ${officeShort}`}
                                size="sm"
                                previewable={false}
                                className="!rounded-full shrink-0"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2 min-w-0">
                                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                                    {summary.karyawanNama}
                                  </p>
                                </div>
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                                  <span className="font-mono">{summary.nik}</span>
                                  <span aria-hidden="true"> · </span>
                                  <span>{summary.bidangNama}</span>
                                  <span aria-hidden="true"> · </span>
                                  <span>{officeShort}</span>
                                  {summary.wilayahNama && (
                                    <>
                                      <span aria-hidden="true"> · </span>
                                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                                        {summary.wilayahNama}
                                      </span>
                                    </>
                                  )}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
                              <span className="hidden sm:inline-block font-mono text-xs font-semibold text-slate-600 dark:text-slate-300 tabular-nums whitespace-nowrap">
                                {day.sessionsCompleted}/{day.policySnapshot.jumlahSesi} sesi
                              </span>
                              <div className="hidden md:flex items-center gap-1.5">
                                <StatusBadge status={day.operationalStatus} />
                                <StatusBadge status={day.payrollStatus} />
                              </div>
                              <div className="flex md:hidden items-center">
                                <StatusBadge status={day.operationalStatus} />
                              </div>
                              <ChevronDown
                                className={`w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-180 text-slate-700 dark:text-slate-200' : ''
                                }`}
                              />
                            </div>
                          </button>

                          {/* Expandable Attendance Details */}
                          {isExpanded && (
                            <div className="px-4 sm:px-5 pb-4 pt-3 bg-slate-50/60 dark:bg-slate-800/25 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
                              {/* Compact Meta & Quick Actions Strip */}
                              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200/80 dark:border-slate-700/70 text-xs">
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-slate-600 dark:text-slate-300">
                                  <span className="md:hidden">
                                    <StatusBadge status={day.payrollStatus} />
                                  </span>
                                  <span className="tabular-nums">
                                    Sesi:{' '}
                                    <strong className="font-mono text-slate-900 dark:text-slate-100">
                                      {day.sessionsCompleted}/{day.policySnapshot.jumlahSesi}
                                    </strong>
                                  </span>
                                  <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                                    ·
                                  </span>
                                  <span>
                                    Sumber Hitungan:{' '}
                                    <strong className="text-slate-900 dark:text-slate-100">
                                      {getPayrollSourceLabel(day.payrollSource)}
                                    </strong>
                                  </span>
                                </div>

                                <div className="flex items-center gap-3 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => openEmployeeDrawer(summary, day.tanggal)}
                                    className="text-xs font-semibold text-slate-700 dark:text-slate-200 hover:text-navy-900 dark:hover:text-white underline-offset-2 hover:underline whitespace-nowrap"
                                  >
                                    Lihat 1 Bulan
                                  </button>
                                  <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                                    |
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openOverrideModal({
                                        karyawanId: summary.karyawanId,
                                        karyawanNama: summary.karyawanNama,
                                        nik: summary.nik,
                                        day,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap"
                                  >
                                    <SlidersHorizontal className="w-3.5 h-3.5" />
                                    Koreksi Override
                                  </button>
                                </div>
                              </div>

                              {renderDayContextBanners(day)}

                              {/* Session Check-in Proofs */}
                              {day.sessionRecords.length > 0 ? (
                                <div className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
                                  {day.sessionRecords.map((s) =>
                                    renderSessionProofCard(s, summary.karyawanNama, day.tanggal)
                                  )}
                                </div>
                              ) : (
                                <p className="text-xs text-slate-500 dark:text-slate-400 italic py-1">
                                  Tidak ada log absensi sesi pada tanggal ini ({day.dayLabel}).
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Employee Monthly Detail & Interactive Calendar Drawer (z-50) */}
      {inspectSummary && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex justify-end"
          onClick={() => {
            setInspectSummary(null);
            setDrawerSelectedDate(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="bg-white dark:bg-slate-900 w-full max-w-2xl h-full flex flex-col border-l border-slate-200 dark:border-slate-800 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-navy-900 dark:bg-slate-950 text-white shrink-0">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <UserAvatar
                    karyawanId={inspectSummary.karyawanId}
                    name={inspectSummary.karyawanNama}
                    role="KARYAWAN"
                    size="sm"
                    className="!rounded-full shrink-0"
                  />
                  <div className="min-w-0">
                    <h2 className="font-display text-base font-bold truncate">
                      {inspectSummary.karyawanNama}
                    </h2>
                    <p className="text-xs text-slate-300 truncate">
                      <span className="font-mono">{inspectSummary.nik}</span> ·{' '}
                      {inspectSummary.bidangNama} · {inspectSummary.kantorNama.split('(')[0].trim()}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setInspectSummary(null);
                    setDrawerSelectedDate(null);
                  }}
                  aria-label="Tutup panel detail"
                  className="min-w-[40px] min-h-[40px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-lg hover:bg-white/10 shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Employee Monthly Summary Chips */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3.5">
                <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/10">
                  <p className="text-[10px] text-slate-300 uppercase font-semibold">Hari Masuk</p>
                  <p className="font-mono text-base font-bold text-emerald-300 tabular-nums">
                    {inspectSummary.hariMasuk} hari
                  </p>
                </div>
                <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/10">
                  <p className="text-[10px] text-slate-300 uppercase font-semibold">Tidak Hadir</p>
                  <p className="font-mono text-base font-bold text-red-300 tabular-nums">
                    {inspectSummary.tidakHadir} hari
                  </p>
                </div>
                <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/10">
                  <p className="text-[10px] text-slate-300 uppercase font-semibold">Hadir Absen</p>
                  <p className="font-mono text-base font-bold text-white tabular-nums">
                    {inspectSummary.rincian.hadirAbsensi} hari
                  </p>
                </div>
                <div className="px-3 py-2 rounded-xl bg-white/10 border border-white/10">
                  <p className="text-[10px] text-slate-300 uppercase font-semibold">Override</p>
                  <p className="font-mono text-base font-bold text-amber-300 tabular-nums">
                    {inspectSummary.rincian.totalOverride}x
                  </p>
                </div>
              </div>
            </div>

            {/* Scrollable Body: Mini Interactive Calendar + Daily History Cards */}
            <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
              {/* Mini Calendar for This Employee */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                    <CalendarDays className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                    Kalender {formatBulanLabel(inspectSummary.bulan)} — Pilih Tanggal
                  </p>
                  {drawerSelectedDate && (
                    <button
                      type="button"
                      onClick={() => setDrawerSelectedDate(null)}
                      className="text-[11px] font-semibold text-brand-600 dark:text-brand-400 hover:underline"
                    >
                      Tampilkan Semua Tanggal
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-7 gap-1 text-center">
                  {WEEKDAY_HEADERS.map((h) => (
                    <div
                      key={h}
                      className="text-[10px] font-bold text-slate-500 dark:text-slate-400 py-0.5"
                    >
                      {h}
                    </div>
                  ))}
                  {calendarCells.map((ymd, idx) => {
                    if (!ymd) return <div key={`dblank-${idx}`} className="h-9" />;
                    const d = drawerDayMap.get(ymd);
                    const isPicked = drawerSelectedDate === ymd;
                    const dayNum = Number(ymd.slice(8, 10));

                    let cellStyle =
                      'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300';
                    if (isPicked) {
                      cellStyle =
                        'bg-navy-900 dark:bg-brand-600 border-navy-900 dark:border-brand-500 text-white font-bold ring-2 ring-brand-400/50';
                    } else if (d) {
                      if (d.payrollStatus === 'DIHITUNG_MASUK') {
                        cellStyle =
                          'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 font-semibold';
                      } else if (d.payrollSource === 'TIDAK_HADIR') {
                        cellStyle =
                          'bg-red-50 dark:bg-red-950/50 border-red-300 dark:border-red-800 text-red-900 dark:text-red-200 font-semibold';
                      } else if (isLeaveOrOffDay(d)) {
                        cellStyle =
                          'bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 text-sky-900 dark:text-sky-200';
                      }
                    }

                    return (
                      <button
                        key={ymd}
                        type="button"
                        disabled={!d}
                        onClick={() => setDrawerSelectedDate((prev) => (prev === ymd ? null : ymd))}
                        className={`relative h-9 rounded-lg border text-xs font-mono transition-all disabled:opacity-40 ${cellStyle}`}
                        title={
                          d
                            ? `${formatFullIndonesianDate(ymd)} — ${getPayrollSourceLabel(d.payrollSource)}`
                            : ymd
                        }
                      >
                        {dayNum}
                        {d?.isOverridden && (
                          <span
                            className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-amber-500"
                            title="Ada Override"
                          />
                        )}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500 dark:text-slate-400 pt-1">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded bg-emerald-100 border border-emerald-400 dark:bg-emerald-950 dark:border-emerald-700" />
                    Dihitung Masuk
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded bg-red-100 border border-red-400 dark:bg-red-950 dark:border-red-700" />
                    Tidak Hadir
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded bg-sky-100 border border-sky-300 dark:bg-sky-950 dark:border-sky-700" />
                    Izin / Off / Libur
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    Override
                  </span>
                </div>
              </div>

              {/* Day Detail Cards */}
              <div className="space-y-3">
                {drawerDaysToRender.map((day) => (
                  <div
                    key={day.tanggal}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                          {formatFullIndonesianDate(day.tanggal)}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {day.dayLabel} · Sumber Hitungan:{' '}
                          <strong className="text-slate-700 dark:text-slate-200">
                            {getPayrollSourceLabel(day.payrollSource)}
                          </strong>
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={day.operationalStatus} />
                        <StatusBadge status={day.payrollStatus} />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300 pt-0.5">
                      <span>
                        Sesi Tercatat:{' '}
                        <strong className="font-mono text-slate-900 dark:text-slate-100">
                          {day.sessionsCompleted}/{day.policySnapshot.jumlahSesi}
                        </strong>
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          openOverrideModal({
                            karyawanId: inspectSummary.karyawanId,
                            karyawanNama: inspectSummary.karyawanNama,
                            nik: inspectSummary.nik,
                            day,
                          })
                        }
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-xs font-semibold text-amber-900 dark:text-amber-200"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5" />
                        Koreksi Override
                      </button>
                    </div>

                    {renderDayContextBanners(day)}

                    {day.sessionRecords.length > 0 && (
                      <div className="divide-y divide-slate-200/80 dark:divide-slate-700/70 pt-1">
                        {day.sessionRecords.map((s) =>
                          renderSessionProofCard(s, inspectSummary.karyawanNama, day.tanggal)
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Admin Override Modal (z-[60]) */}
      {overrideTarget && (
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setOverrideTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl max-w-lg w-full border border-slate-200 dark:border-slate-800 overflow-hidden max-h-[92dvh] flex flex-col shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                Koreksi Override Payroll
              </h2>
              <button
                type="button"
                onClick={() => setOverrideTarget(null)}
                aria-label="Tutup modal override"
                className="min-w-[40px] min-h-[40px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={submitOverride} className="p-5 space-y-4 overflow-y-auto overscroll-contain">
              {overrideErr && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
                  {overrideErr}
                </div>
              )}

              {/* Context Box */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-bold text-slate-900 dark:text-slate-100">
                    {overrideTarget.karyawanNama}
                    {overrideTarget.nik ? ` (${overrideTarget.nik})` : ''}
                  </p>
                  <span className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    {formatFullIndonesianDate(overrideTarget.day.tanggal)}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-slate-500 dark:text-slate-400">Status saat ini:</span>
                  <StatusBadge status={overrideTarget.day.operationalStatus} />
                  <StatusBadge status={overrideTarget.day.payrollStatus} />
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1 border-t border-slate-200/70 dark:border-slate-700">
                  <strong>Catatan:</strong> Override hanya mengoreksi hitungan gaji (Payroll) tanpa
                  membuat foto/GPS palsu. Alasan, nama admin, dan waktu perubahan otomatis dicatat
                  pada <strong>Audit Trail Superadmin</strong>.
                </p>
              </div>

              {/* Visual Result Selection Cards */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Pilih Hasil Hitungan Payroll
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setHasilOverride('DIHITUNG_MASUK')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      hasilOverride === 'DIHITUNG_MASUK'
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500 ring-2 ring-emerald-500/20'
                        : 'bg-white dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <CheckCircle2
                        className={`w-4 h-4 ${
                          hasilOverride === 'DIHITUNG_MASUK'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-400'
                        }`}
                      />
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        Dihitung Masuk (+1)
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                      Tanggal ini dimasukkan ke total Hari Masuk gaji karyawan.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setHasilOverride('TIDAK_DIHITUNG_MASUK')}
                    className={`p-3 rounded-xl border text-left transition-all ${
                      hasilOverride === 'TIDAK_DIHITUNG_MASUK'
                        ? 'bg-red-50 dark:bg-red-950/50 border-red-500 ring-2 ring-red-500/20'
                        : 'bg-white dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <XCircle
                        className={`w-4 h-4 ${
                          hasilOverride === 'TIDAK_DIHITUNG_MASUK'
                            ? 'text-red-600 dark:text-red-400'
                            : 'text-slate-400'
                        }`}
                      />
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                        Tidak Dihitung Masuk
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1">
                      Tanggal ini tidak masuk hitungan gaji (dihitung tidak hadir).
                    </p>
                  </button>
                </div>
              </div>

              {/* Reason + Quick Presets */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Alasan Override (Wajib diisi)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {OVERRIDE_REASON_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setOverrideAlasan(preset)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 text-left"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={3}
                  required
                  minLength={5}
                  value={overrideAlasan}
                  onChange={(e) => setOverrideAlasan(e.target.value)}
                  placeholder="Tuliskan alasan jelas koreksi payroll ini (min. 5 karakter)..."
                  className="w-full p-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100"
                />
              </div>

              {period?.status === 'CLOSED' && (
                <label className="flex items-start gap-2.5 text-xs text-amber-950 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800 p-3 rounded-xl cursor-pointer">
                  <input
                    type="checkbox"
                    required
                    checked={postClosingConfirm}
                    onChange={(e) => setPostClosingConfirm(e.target.checked)}
                    className="w-4 h-4 accent-navy-900 dark:accent-brand-500 mt-0.5 shrink-0"
                  />
                  <span>
                    Periode <strong>{formatBulanLabel(bulan)}</strong> sudah berstatus{' '}
                    <strong>CLOSED</strong>. Saya mengonfirmasi perubahan ini sebagai{' '}
                    <strong>Koreksi Khusus Pasca-Closing</strong>.
                  </span>
                </label>
              )}

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setOverrideTarget(null)}
                  className="min-h-[42px] sm:h-10 px-4 text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingOverride}
                  className="min-h-[42px] sm:h-10 px-5 text-xs font-semibold bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white rounded-xl disabled:opacity-50"
                >
                  {savingOverride ? 'Menyimpan...' : 'Simpan Koreksi Override'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Monthly Closing Modal (z-[60]) */}
      {closeModal && (
        <div
          className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setCloseModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl max-w-md w-full border border-slate-200 dark:border-slate-800 overflow-hidden max-h-[92dvh] flex flex-col shadow-2xl"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Lock className="w-4 h-4 text-navy-900 dark:text-brand-400" />
                Tutup Periode Payroll ({formatBulanLabel(bulan)})
              </h2>
              <button
                type="button"
                onClick={() => setCloseModal(false)}
                aria-label="Tutup modal closing"
                className="min-w-[40px] min-h-[40px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleClosePeriod} className="p-5 space-y-4 overflow-y-auto overscroll-contain">
              {closeErr && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300">
                  {closeErr}
                </div>
              )}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 text-xs space-y-1.5 text-slate-700 dark:text-slate-300">
                <p>
                  Total Karyawan:{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {metrics.totalEmployees} orang
                  </strong>
                </p>
                <p>
                  Hari Kerja Tercatat:{' '}
                  <strong className="text-slate-900 dark:text-slate-100">
                    {metrics.workingDaysInPeriod} hari ({metrics.dateRangeLabel})
                  </strong>
                </p>
                <p>
                  Hadir Penuh (0 Alpa):{' '}
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    {metrics.fullAttendanceEmployees} orang
                  </strong>
                </p>
                <p>
                  Memiliki Tidak Hadir:{' '}
                  <strong className="text-red-700 dark:text-red-400">
                    {metrics.employeesWithAbsence} orang
                  </strong>
                </p>
                <p>
                  Total Override Tercatat:{' '}
                  <strong className="text-amber-700 dark:text-amber-400">
                    {metrics.totalOverrides} kasus
                  </strong>
                </p>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Catatan Penutupan (Closing)
                </label>
                <textarea
                  rows={2}
                  required
                  value={closeNote}
                  onChange={(e) => setCloseNote(e.target.value)}
                  className="w-full p-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCloseModal(false)}
                  className="min-h-[42px] sm:h-10 px-4 text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={closing}
                  className="min-h-[42px] sm:h-10 px-5 text-xs font-semibold bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white rounded-xl disabled:opacity-50"
                >
                  {closing ? 'Menutup...' : 'Kunci & Simpan Snapshot'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Photo Preview Lightbox (z-[70]) */}
      {photoPreview && (
        <div
          className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          onClick={() => setPhotoPreview(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-2xl max-w-lg w-full overflow-hidden border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[92dvh]"
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                  {photoPreview.karyawanNama}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {formatFullIndonesianDate(photoPreview.tanggal)} · Sesi {photoPreview.urutanSesi}{' '}
                  ({photoPreview.namaSesi}) · {photoPreview.waktuWib}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPhotoPreview(null)}
                aria-label="Tutup foto"
                className="w-9 h-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-950 flex items-center justify-center overflow-hidden">
              <img
                src={getAuthorizedPhotoUrl(photoPreview.sessionId)}
                alt={`${photoPreview.karyawanNama} - ${photoPreview.namaSesi}`}
                className="max-h-[60dvh] w-auto object-contain"
              />
            </div>
            <div className="p-4 space-y-1.5 text-xs bg-white dark:bg-slate-900 overflow-y-auto">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                  {photoPreview.waktuWib}
                </span>
                {photoPreview.ketepatan === 'TERLAMBAT' ? (
                  <span className="px-2 py-0.5 rounded bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300 font-bold text-[11px]">
                    Terlambat{' '}
                    {photoPreview.keterlambatanMenit > 0
                      ? `+${photoPreview.keterlambatanMenit} menit`
                      : ''}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 font-bold text-[11px]">
                    Tepat Waktu
                  </span>
                )}
              </div>
              {photoPreview.deskripsi && (
                <p className="text-slate-700 dark:text-slate-300">{photoPreview.deskripsi}</p>
              )}
              {photoPreview.alamat && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 flex items-start gap-1">
                  <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{photoPreview.alamat}</span>
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

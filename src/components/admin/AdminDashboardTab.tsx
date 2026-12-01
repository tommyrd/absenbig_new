import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Globe,
  Image as ImageIcon,
  Loader2,
  MapPin,
  MessageCircle,
  RefreshCw,
  Share2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { formatIndonesianDate } from '../../lib/attendance-share';
import { canCopyImageToClipboard, copyPngFileToClipboard } from '../../lib/clipboard-image';
import { getServerWibDateString } from '../../lib/server-clock-client';
import {
  buildMonitoringCheckInRows,
  createMonitoringCheckInImage,
  type EarlyReportRow,
} from '../../lib/monitoring-snapshot';
import {
  buildGroupMissingCheckInMessage,
  buildIndividualWaReminderUrl,
} from '../../lib/whatsapp-reminder';
import type {
  BidangKerja,
  Kantor,
  Pengajuan,
  WilayahOperasional,
  WorkforceMember,
} from '../../shared/types';
import { AttendanceTrendChart } from '../AttendanceTrendChart';
import { DataTable, type ColumnDef } from '../DataTable';
import { StatusBadge } from '../StatusBadge';
import { UserAvatar } from '../UserAvatar';
import { AdminMonitoringMapModal } from './AdminMonitoringMapModal';

type QuickStatusFilter = 'ALL' | 'CHECKED_IN' | 'LATE' | 'NOT_CHECKED_IN' | 'LEAVE_OR_OFF';

const UNASSIGNED_REGION_KEY = '__NONE__';

interface RegionOption {
  key: string; // String(wilayah.id) or UNASSIGNED_REGION_KEY
  name: string;
  total: number;
  working: number;
  checkedIn: number;
  late: number;
  missing: number;
}

interface SnapshotModalState {
  file: File;
  previewUrl: string;
  tanggal: string;
  serverTimeWib: string;
  regionKey: string; // '' = all regions, String(id) = specific region, UNASSIGNED_REGION_KEY = without region
  regionLabel: string;
  selectedOfficeId: string;
  rowCount: number;
  canNativeShareFiles: boolean;
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below for restricted iframe contexts.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function shortOfficeName(name: string): string {
  return name.split('(')[0].trim() || name;
}

export function AdminDashboardTab({ onNavigateApproval }: { onNavigateApproval: () => void }) {
  const [workforce, setWorkforce] = useState<WorkforceMember[]>([]);
  const [earlyRows, setEarlyRows] = useState<EarlyReportRow[]>([]);
  const [serverDate, setServerDate] = useState('');
  const [serverTimeWib, setServerTimeWib] = useState('');
  const [pendingCount, setPendingCount] = useState(0);
  const [regions, setRegions] = useState<WilayahOperasional[]>([]);
  const [offices, setOffices] = useState<Kantor[]>([]);
  const [bidangList, setBidangList] = useState<BidangKerja[]>([]);
  const [wilayahFilter, setWilayahFilter] = useState('');
  const [kantorFilter, setKantorFilter] = useState('');
  const [bidangFilter, setBidangFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<QuickStatusFilter>('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Snapshot PNG modal state (Table-only image, per Wilayah Operasional)
  const [generatingPng, setGeneratingPng] = useState(false);
  const [snapshotModal, setSnapshotModal] = useState<SnapshotModalState | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [modalNotice, setModalNotice] = useState<string | null>(null);
  const [imageCopied, setImageCopied] = useState(false);
  const [nativeShareBusy, setNativeShareBusy] = useState(false);
  const supportsImageCopy = canCopyImageToClipboard();
  const [mapOpen, setMapOpen] = useState(false);
  const [waListCopied, setWaListCopied] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wf, early, reqs, off, bid, reg] = await Promise.all([
        apiFetch<{ tanggal: string; serverTime?: string; items: WorkforceMember[] }>(
          '/api/v1/workforce/today'
        ),
        apiFetch<{ tanggal: string; items: EarlyReportRow[] }>('/api/v1/payroll/early-report'),
        apiFetch<{ items: Pengajuan[] }>('/api/v1/requests?status=PENDING'),
        apiFetch<{ items: Kantor[] }>('/api/v1/master/offices'),
        apiFetch<{ items: BidangKerja[] }>('/api/v1/master/bidang'),
        apiFetch<{ items: WilayahOperasional[] }>('/api/v1/master/regions').catch(() => ({
          items: [] as WilayahOperasional[],
        })),
      ]);
      setWorkforce(wf.items);
      setEarlyRows(early.items);
      setServerDate(wf.tanggal || early.tanggal || '');
      setServerTimeWib(wf.serverTime || '');
      setPendingCount(reqs.items.length);
      setOffices(off.items);
      setBidangList(bid.items);
      setRegions(reg.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memuat dashboard operasional.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    return () => {
      if (snapshotModal?.previewUrl) {
        URL.revokeObjectURL(snapshotModal.previewUrl);
      }
    };
  }, [snapshotModal?.previewUrl]);

  const closeSnapshotModal = useCallback(() => {
    setSnapshotModal(null);
    setModalNotice(null);
    setImageCopied(false);
  }, []);

  const earlyByEmp = useMemo(() => {
    const map = new Map<number, EarlyReportRow>();
    for (const row of earlyRows) map.set(row.karyawan_id, row);
    return map;
  }, [earlyRows]);

  const officeRegionMap = useMemo(() => {
    const map = new Map<number, { id: number | null; name: string | null }>();
    for (const o of offices) {
      map.set(o.id, { id: o.wilayah_id ?? null, name: o.wilayah_nama ?? null });
    }
    return map;
  }, [offices]);

  const resolveMemberRegion = useCallback(
    (w: WorkforceMember): { key: string; name: string } => {
      const fallback = officeRegionMap.get(w.kantorId);
      const id = w.wilayahId ?? fallback?.id ?? null;
      const name = w.wilayahNama || fallback?.name || null;
      if (id !== null && id !== undefined) {
        const masterName = regions.find((r) => r.id === id)?.nama;
        return { key: String(id), name: masterName || name || `Wilayah #${id}` };
      }
      return { key: UNASSIGNED_REGION_KEY, name: 'Belum Diatur Wilayah' };
    },
    [officeRegionMap, regions]
  );

  // Build region summary options (active regions + any unassigned employees)
  const regionOptions = useMemo<RegionOption[]>(() => {
    const map = new Map<string, RegionOption>();
    for (const r of regions) {
      if (r.aktif === 1) {
        map.set(String(r.id), {
          key: String(r.id),
          name: r.nama,
          total: 0,
          working: 0,
          checkedIn: 0,
          late: 0,
          missing: 0,
        });
      }
    }

    for (const w of workforce) {
      const reg = resolveMemberRegion(w);
      const existing = map.get(reg.key) || {
        key: reg.key,
        name: reg.name,
        total: 0,
        working: 0,
        checkedIn: 0,
        late: 0,
        missing: 0,
      };
      existing.total += 1;
      if (w.sesi1Time) {
        existing.working += 1;
        existing.checkedIn += 1;
        if (w.sesi1Terlambat) existing.late += 1;
      } else if (w.isWorkingToday || w.operationalStatus === 'TIDAK_HADIR') {
        existing.working += 1;
        existing.missing += 1;
      }
      map.set(reg.key, existing);
    }

    return Array.from(map.values())
      .filter((r) => r.total > 0)
      .sort((a, b) => {
        if (a.key === UNASSIGNED_REGION_KEY) return 1;
        if (b.key === UNASSIGNED_REGION_KEY) return -1;
        return a.name.localeCompare(b.name);
      });
  }, [regions, workforce, resolveMemberRegion]);

  // Offices visible in toolbar dropdown (narrowed to selected wilayah when active)
  const visibleOffices = useMemo(() => {
    if (!wilayahFilter) return offices;
    if (wilayahFilter === UNASSIGNED_REGION_KEY) {
      return offices.filter((o) => !o.wilayah_id);
    }
    return offices.filter((o) => String(o.wilayah_id ?? '') === wilayahFilter);
  }, [offices, wilayahFilter]);

  const handleSelectWilayah = (nextKey: string) => {
    setWilayahFilter(nextKey);
    if (nextKey && kantorFilter) {
      const office = offices.find((o) => String(o.id) === kantorFilter);
      const officeRegKey = office?.wilayah_id ? String(office.wilayah_id) : UNASSIGNED_REGION_KEY;
      if (officeRegKey !== nextKey) setKantorFilter('');
    }
  };

  const baseFilteredWorkforce = useMemo(
    () =>
      workforce.filter((w) => {
        if (wilayahFilter && resolveMemberRegion(w).key !== wilayahFilter) return false;
        if (kantorFilter && String(w.kantorId) !== kantorFilter) return false;
        if (bidangFilter && String(w.bidangId) !== bidangFilter) return false;
        return true;
      }),
    [workforce, wilayahFilter, kantorFilter, bidangFilter, resolveMemberRegion]
  );

  const statusCounts = useMemo(() => {
    let working = 0;
    let checkedIn = 0;
    let doneAll = 0;
    let late = 0;
    let notCheckedIn = 0;
    let leaveOrOff = 0;
    for (const w of baseFilteredWorkforce) {
      if (w.operationalStatus === 'HADIR') doneAll += 1;
      if (w.sesi1Time) {
        working += 1;
        checkedIn += 1;
        if (w.sesi1Terlambat) late += 1;
      } else if (w.isWorkingToday || w.operationalStatus === 'TIDAK_HADIR') {
        working += 1;
        notCheckedIn += 1;
      } else {
        leaveOrOff += 1;
      }
    }
    const percentCheckedIn = working > 0 ? Math.round((checkedIn / working) * 100) : 0;
    return {
      all: baseFilteredWorkforce.length,
      working,
      checkedIn,
      doneAll,
      late,
      notCheckedIn,
      leaveOrOff,
      percentCheckedIn,
    };
  }, [baseFilteredWorkforce]);

  const filteredWorkforce = useMemo(
    () =>
      baseFilteredWorkforce.filter((w) => {
        if (statusFilter === 'ALL') return true;
        if (statusFilter === 'CHECKED_IN') return Boolean(w.sesi1Time);
        if (statusFilter === 'LATE') return Boolean(w.sesi1Time && w.sesi1Terlambat);
        if (statusFilter === 'NOT_CHECKED_IN') {
          return !w.sesi1Time && (w.isWorkingToday || w.operationalStatus === 'TIDAK_HADIR');
        }
        return !w.sesi1Time && !w.isWorkingToday && w.operationalStatus !== 'TIDAK_HADIR';
      }),
    [baseFilteredWorkforce, statusFilter]
  );

  const scopedMissingMembers = useMemo(
    () =>
      baseFilteredWorkforce.filter(
        (w) => !w.sesi1Time && (w.isWorkingToday || w.operationalStatus === 'TIDAK_HADIR')
      ),
    [baseFilteredWorkforce]
  );

  const handleCopyMissingWaList = async () => {
    const msg = buildGroupMissingCheckInMessage(
      scopedMissingMembers,
      serverDate || getServerWibDateString(),
      serverTimeWib
    );
    const ok = await copyTextSafe(msg);
    if (ok) {
      setWaListCopied(true);
      window.setTimeout(() => setWaListCopied(false), 2600);
    }
  };

  // Generate Table-Only PNG scoped by Wilayah Operasional (and optional Kantor within that region)
  const generateSnapshotForRegion = useCallback(
    async (
      regionKey: string,
      officeId: string,
      freshWorkforce: WorkforceMember[],
      freshEarly: EarlyReportRow[],
      tanggal: string,
      timeWib: string
    ) => {
      let targetList = freshWorkforce;
      let regionName: string | null = null;
      let regionLabel = 'Semua Wilayah';
      let fileNameSlug = 'semua-wilayah';

      if (regionKey) {
        targetList = targetList.filter((w) => resolveMemberRegion(w).key === regionKey);
        const foundReg =
          regionOptions.find((r) => r.key === regionKey)?.name ||
          regions.find((r) => String(r.id) === regionKey)?.nama ||
          (regionKey === UNASSIGNED_REGION_KEY ? 'Belum Diatur Wilayah' : 'Wilayah Terpilih');
        regionName = foundReg;
        regionLabel = `Wilayah ${foundReg}`;
        fileNameSlug = foundReg;
      }

      if (officeId) {
        targetList = targetList.filter((w) => String(w.kantorId) === officeId);
        const officeName = shortOfficeName(
          offices.find((o) => String(o.id) === officeId)?.nama || 'Kantor Terpilih'
        );
        regionLabel = regionName ? `${regionName} · ${officeName}` : officeName;
        fileNameSlug = regionName ? `${regionName}-${officeName}` : officeName;
      }

      const rows = buildMonitoringCheckInRows(targetList, freshEarly);
      const snapshotInput = {
        tanggal: tanggal || getServerWibDateString(),
        serverTimeWib: timeWib || '--:--',
        filterLabel: regionLabel,
        regionName: officeId ? regionLabel : regionName,
        fileNameSlug,
        rows,
      };

      const file = await createMonitoringCheckInImage(snapshotInput);
      const previewUrl = URL.createObjectURL(file);
      const canNativeShareFiles =
        typeof navigator.share === 'function' &&
        (!navigator.canShare || navigator.canShare({ files: [file] }));

      setSnapshotModal({
        file,
        previewUrl,
        tanggal: snapshotInput.tanggal,
        serverTimeWib: snapshotInput.serverTimeWib,
        regionKey,
        regionLabel,
        selectedOfficeId: officeId,
        rowCount: rows.length,
        canNativeShareFiles,
      });
    },
    [offices, regionOptions, regions, resolveMemberRegion]
  );

  const handleOpenMonitoringSnapshot = async (explicitRegionKey?: string) => {
    if (generatingPng || loading) return;
    setGeneratingPng(true);
    setSnapshotError(null);
    setModalNotice(null);
    setImageCopied(false);
    try {
      let latestWorkforce = workforce;
      let latestEarly = earlyRows;
      let tanggal = serverDate;
      let timeWib = serverTimeWib;
      try {
        const [wfRes, earlyRes, timeRes] = await Promise.all([
          apiFetch<{ tanggal: string; serverTime?: string; items: WorkforceMember[] }>(
            '/api/v1/workforce/today'
          ),
          apiFetch<{ tanggal: string; items: EarlyReportRow[] }>('/api/v1/payroll/early-report'),
          apiFetch<{ date: string; time: string }>('/api/v1/time'),
        ]);
        latestWorkforce = wfRes.items;
        latestEarly = earlyRes.items;
        setWorkforce(wfRes.items);
        setEarlyRows(earlyRes.items);
        tanggal = timeRes.date || wfRes.tanggal || earlyRes.tanggal || tanggal;
        timeWib = timeRes.time || wfRes.serverTime || timeWib;
        setServerDate(tanggal);
        setServerTimeWib(timeWib);
      } catch {
        // Keep last synced server data if live refresh encounters a brief hiccup.
      }

      // Default to active Wilayah filter, or the FIRST operational region (never lump regions together by default)
      const defaultRegionKey =
        explicitRegionKey !== undefined
          ? explicitRegionKey
          : wilayahFilter || (regionOptions.length > 0 ? regionOptions[0].key : '');

      const defaultOfficeId =
        explicitRegionKey === undefined && wilayahFilter && kantorFilter ? kantorFilter : '';

      await generateSnapshotForRegion(
        defaultRegionKey,
        defaultOfficeId,
        latestWorkforce,
        latestEarly,
        tanggal,
        timeWib
      );
    } catch (err) {
      setSnapshotError(
        err instanceof Error ? err.message : 'Gagal membuat gambar PNG laporan jam masuk.'
      );
    } finally {
      setGeneratingPng(false);
    }
  };

  const handleSwitchSnapshotRegion = async (nextRegionKey: string) => {
    if (!snapshotModal || generatingPng) return;
    setGeneratingPng(true);
    setModalNotice(null);
    setImageCopied(false);
    try {
      await generateSnapshotForRegion(
        nextRegionKey,
        '',
        workforce,
        earlyRows,
        snapshotModal.tanggal,
        snapshotModal.serverTimeWib
      );
    } catch (err) {
      setModalNotice(
        err instanceof Error ? err.message : 'Gagal memuat gambar PNG untuk wilayah ini.'
      );
    } finally {
      setGeneratingPng(false);
    }
  };

  const handleSwitchSnapshotOffice = async (nextOfficeId: string) => {
    if (!snapshotModal || generatingPng) return;
    setGeneratingPng(true);
    setModalNotice(null);
    setImageCopied(false);
    try {
      await generateSnapshotForRegion(
        snapshotModal.regionKey,
        nextOfficeId,
        workforce,
        earlyRows,
        snapshotModal.tanggal,
        snapshotModal.serverTimeWib
      );
    } catch (err) {
      setModalNotice(
        err instanceof Error ? err.message : 'Gagal memfilter gambar PNG per kantor.'
      );
    } finally {
      setGeneratingPng(false);
    }
  };

  const modalOfficesForRegion = useMemo(() => {
    if (!snapshotModal) return [];
    if (!snapshotModal.regionKey) return offices;
    if (snapshotModal.regionKey === UNASSIGNED_REGION_KEY) {
      return offices.filter((o) => !o.wilayah_id);
    }
    return offices.filter((o) => String(o.wilayah_id ?? '') === snapshotModal.regionKey);
  }, [offices, snapshotModal]);

  const handleCopySnapshotImage = async () => {
    if (!snapshotModal) return;
    const copied = await copyPngFileToClipboard(snapshotModal.file);
    if (copied) {
      setImageCopied(true);
      setModalNotice('Gambar tabel berhasil disalin! Tinggal tempel (Ctrl+V) ke grup.');
      window.setTimeout(() => setImageCopied(false), 2500);
    } else {
      setModalNotice('Browser ini belum mendukung salin gambar langsung. Gunakan Unduh Gambar.');
    }
  };

  const triggerDownloadPng = (file: File, url: string) => {
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const handleDownloadImageOnly = () => {
    if (!snapshotModal) return;
    triggerDownloadPng(snapshotModal.file, snapshotModal.previewUrl);
    setModalNotice(`Gambar ${snapshotModal.file.name} berhasil diunduh.`);
  };

  const handleShareImageOnly = async () => {
    if (!snapshotModal || nativeShareBusy) return;
    setNativeShareBusy(true);
    setModalNotice(null);
    try {
      await navigator.share({
        files: [snapshotModal.file],
        title: `Tabel Jam Masuk — ${snapshotModal.regionLabel}`,
      });
      closeSnapshotModal();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      handleDownloadImageOnly();
    } finally {
      setNativeShareBusy(false);
    }
  };

  const formattedDateHeading = serverDate
    ? formatIndonesianDate(serverDate, 'long')
    : 'Hari Ini';

  const wfCols: ColumnDef<WorkforceMember>[] = [
    {
      key: 'nama',
      header: 'Karyawan',
      sortValue: (r) => r.namaLengkap,
      render: (r) => (
        <div className="flex items-center gap-2.5 min-w-0">
          <UserAvatar
            karyawanId={r.karyawanId}
            name={r.namaLengkap}
            role="KARYAWAN"
            subtitle={`${r.bidangNama} · ${shortOfficeName(r.kantorNama)}`}
            size="sm"
            className="!rounded-full shrink-0"
          />
          <div className="min-w-0">
            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
              {r.namaLengkap}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              <span>{r.bidangNama}</span>
              <span className="mx-1 text-slate-300 dark:text-slate-600">·</span>
              <span className="font-mono">{r.nik}</span>
            </p>
          </div>
        </div>
      ),
    },
    {
      key: 'wilayah',
      header: 'Wilayah & Kantor',
      sortValue: (r) => `${resolveMemberRegion(r).name} ${r.kantorNama}`,
      render: (r) => {
        const reg = resolveMemberRegion(r);
        return (
          <div className="text-xs min-w-0">
            <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
              {reg.key === UNASSIGNED_REGION_KEY ? '—' : reg.name}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {shortOfficeName(r.kantorNama)}
            </p>
          </div>
        );
      },
    },
    {
      key: 'sesi1',
      header: 'Jam Masuk (Sesi 1)',
      sortValue: (r) => r.sesi1Time || (r.isWorkingToday ? '98:00' : '99:99'),
      render: (r) => {
        const early = earlyByEmp.get(r.karyawanId);
        const lateMins = early?.keterlambatan_menit ?? 0;
        if (r.sesi1Time) {
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`inline-flex items-center px-2.5 py-1 rounded-lg font-mono text-xs font-bold tabular-nums border ${
                  r.sesi1Terlambat
                    ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800'
                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800'
                }`}
              >
                {r.sesi1Time} WIB
              </span>
              {r.sesi1Terlambat ? (
                <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                  {lateMins > 0 ? `Terlambat +${lateMins}m` : 'Terlambat'}
                </span>
              ) : (
                <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                  Tepat Waktu
                </span>
              )}
            </div>
          );
        }
        const waUrl =
          !r.sesi1Time && (r.isWorkingToday || r.operationalStatus === 'TIDAK_HADIR')
            ? buildIndividualWaReminderUrl(r, serverDate || getServerWibDateString(), serverTimeWib)
            : null;
        if (r.operationalStatus === 'TIDAK_HADIR') {
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 text-[11px] font-semibold">
                Tidak Masuk
              </span>
              {waUrl && (
                <a
                  href={waUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Kirim pengingat WhatsApp ke ${r.namaLengkap}`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold"
                >
                  <MessageCircle className="w-3 h-3" />
                  Ingatkan WA
                </a>
              )}
            </div>
          );
        }
        return r.isWorkingToday ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center px-2.5 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 text-[11px] font-semibold">
              Belum Absen
            </span>
            {waUrl && (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`Kirim pengingat WhatsApp ke ${r.namaLengkap}`}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-semibold"
              >
                <MessageCircle className="w-3 h-3" />
                Ingatkan WA
              </a>
            )}
          </div>
        ) : (
          <span className="text-xs text-slate-400 dark:text-slate-500">Tidak wajib absen</span>
        );
      },
    },
    {
      key: 'progres',
      header: 'Progres & Status',
      sortValue: (r) => r.sessionsCompleted * 10 - (r.sesi1Time ? 0 : 1),
      render: (r) => {
        const pct =
          r.sessionsTotal > 0
            ? Math.min(100, Math.round((r.sessionsCompleted / r.sessionsTotal) * 100))
            : 0;
        return (
          <div className="flex flex-col gap-1.5 min-w-[130px]">
            <div className="flex items-center justify-between gap-2">
              <StatusBadge status={r.operationalStatus} />
              <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-600 dark:text-slate-300">
                {r.sessionsCompleted}/{r.sessionsTotal}
              </span>
            </div>
            {r.sessionsTotal > 0 && (
              <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    r.sessionsCompleted >= r.sessionsTotal
                      ? 'bg-emerald-500'
                      : r.sessionsCompleted > 0
                        ? 'bg-brand-500'
                        : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        );
      },
    },
  ];

  const activeScopeTitle = wilayahFilter
    ? regionOptions.find((r) => r.key === wilayahFilter)?.name || 'Wilayah Terpilih'
    : 'Semua Wilayah Operasional';

  return (
    <div className="space-y-5">
      {/* Clean Header with Date & Primary Actions */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
              Monitoring Kehadiran Hari Ini
            </h1>
            {serverTimeWib && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-mono font-semibold text-slate-700 dark:text-slate-300">
                <Clock className="w-3 h-3 text-[#c0392b]" />
                {serverTimeWib.slice(0, 5)} WIB
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {formattedDateHeading} · Menampilkan{' '}
            <span className="font-semibold text-slate-700 dark:text-slate-200">
              {activeScopeTitle}
            </span>
          </p>
        </div>

        <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2">
          <button
            type="button"
            disabled={loading || generatingPng}
            onClick={() => void handleOpenMonitoringSnapshot()}
            className="min-h-[42px] sm:h-9 px-3.5 bg-[#c0392b] hover:bg-[#a93226] disabled:opacity-55 text-white rounded-xl text-xs font-semibold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
          >
            {generatingPng ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{generatingPng ? 'Menyiapkan Tabel...' : 'Unduh Gambar Jam Masuk'}</span>
          </button>
          <button
            type="button"
            onClick={() => setMapOpen(true)}
            className="min-h-[42px] sm:h-9 px-3.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-xl text-xs font-semibold text-slate-800 dark:text-slate-100 inline-flex items-center justify-center gap-1.5"
          >
            <MapPin className="w-3.5 h-3.5 text-[#c0392b] dark:text-brand-400" />
            Peta Lokasi
          </button>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="min-h-[42px] sm:h-9 px-3 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Muat Ulang
          </button>
        </div>
      </div>

      {snapshotError && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-800 dark:text-red-200 flex items-center justify-between gap-2"
        >
          <span>{snapshotError}</span>
          <button
            type="button"
            onClick={() => setSnapshotError(null)}
            className="opacity-70 hover:opacity-100"
            aria-label="Tutup pesan error"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4 Clear, Clickable KPI Cards (Scoped to Active Wilayah/Filter) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'CHECKED_IN' ? 'ALL' : 'CHECKED_IN')}
          className={`text-left rounded-2xl border p-4 transition-all ${
            statusFilter === 'CHECKED_IN'
              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/35 ring-1 ring-emerald-500/30'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-emerald-300 dark:hover:border-emerald-800'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Sudah Masuk
            </span>
            <UserCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {statusCounts.checkedIn}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              / {statusCounts.working} wajib kerja
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${statusCounts.percentCheckedIn}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
            {statusCounts.percentCheckedIn}% masuk · Tuntas penuh: {statusCounts.doneAll}
          </p>
        </button>

        <button
          type="button"
          onClick={() =>
            setStatusFilter(statusFilter === 'NOT_CHECKED_IN' ? 'ALL' : 'NOT_CHECKED_IN')
          }
          className={`text-left rounded-2xl border p-4 transition-all ${
            statusFilter === 'NOT_CHECKED_IN'
              ? 'border-[#c0392b] bg-red-50/70 dark:bg-red-950/35 ring-1 ring-[#c0392b]/30'
              : statusCounts.notCheckedIn > 0
                ? 'border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 hover:border-red-300'
                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Belum Absen
            </span>
            <UserX
              className={`w-4 h-4 shrink-0 ${
                statusCounts.notCheckedIn > 0
                  ? 'text-[#c0392b] dark:text-red-400'
                  : 'text-slate-400'
              }`}
            />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span
              className={`font-mono text-2xl font-bold tabular-nums ${
                statusCounts.notCheckedIn > 0
                  ? 'text-[#c0392b] dark:text-red-400'
                  : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              {statusCounts.notCheckedIn}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">karyawan</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2.5">
            {statusCounts.notCheckedIn > 0
              ? 'Klik untuk cek siapa belum absen'
              : 'Semua karyawan wajib kerja sudah masuk'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'LATE' ? 'ALL' : 'LATE')}
          className={`text-left rounded-2xl border p-4 transition-all ${
            statusFilter === 'LATE'
              ? 'border-amber-500 bg-amber-50/70 dark:bg-amber-950/35 ring-1 ring-amber-500/30'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
              Terlambat Sesi 1
            </span>
            <AlertTriangle
              className={`w-4 h-4 shrink-0 ${
                statusCounts.late > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'
              }`}
            />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span
              className={`font-mono text-2xl font-bold tabular-nums ${
                statusCounts.late > 0
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              {statusCounts.late}
            </span>
            <span className="text-xs text-slate-500 dark:text-slate-400">karyawan</span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-2.5">
            {statusCounts.leaveOrOff > 0
              ? `+ ${statusCounts.leaveOrOff} izin / cuti / libur`
              : 'Masuk di luar jam sesi 1'}
          </p>
        </button>

        <button
          type="button"
          onClick={onNavigateApproval}
          className="text-left bg-navy-900 dark:bg-slate-900 border border-navy-800 dark:border-brand-700/70 text-white rounded-2xl p-4 hover:bg-navy-800 dark:hover:bg-slate-800 transition-colors"
        >
          <p className="text-xs font-semibold text-brand-200">Menunggu Approval</p>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="font-mono text-2xl font-bold tabular-nums">{pendingCount}</span>
            <span className="text-xs text-slate-300">pengajuan</span>
          </div>
          <p className="text-[11px] text-slate-300 mt-2.5">Proses cuti, izin, off →</p>
        </button>
      </div>

      {/* Ringkasan per Wilayah Operasional (1-Click Filter + Quick Download per Region) */}
      {!loading && regionOptions.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-[#c0392b] dark:text-brand-400 shrink-0" />
              <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                Ringkasan per Wilayah Operasional
              </h2>
            </div>
            {wilayahFilter && (
              <button
                type="button"
                onClick={() => handleSelectWilayah('')}
                className="text-xs font-semibold text-[#c0392b] dark:text-brand-400 hover:underline"
              >
                Tampilkan Semua Wilayah
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {regionOptions.map((reg) => {
              const selected = wilayahFilter === reg.key;
              const pct = reg.working > 0 ? Math.round((reg.checkedIn / reg.working) * 100) : 100;
              return (
                <div
                  key={reg.key}
                  className={`rounded-xl border p-3 transition-all flex flex-col justify-between gap-2 ${
                    selected
                      ? 'border-[#c0392b] bg-brand-50/60 dark:bg-brand-950/35 ring-1 ring-[#c0392b]/30'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectWilayah(selected ? '' : reg.key)}
                    className="text-left w-full space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                        {reg.name}
                      </span>
                      <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                        {reg.checkedIn}/{reg.working} Masuk
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-700 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Total {reg.total} karyawan</span>
                      <span>
                        {reg.missing > 0 ? (
                          <strong className="text-[#c0392b] dark:text-red-400">
                            {reg.missing} belum absen
                          </strong>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                            Lengkap
                          </span>
                        )}
                        {reg.late > 0 ? ` · ${reg.late} telat` : ''}
                      </span>
                    </div>
                  </button>

                  <div className="pt-2 border-t border-slate-200/70 dark:border-slate-700/70 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => handleSelectWilayah(selected ? '' : reg.key)}
                      className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
                    >
                      {selected ? 'Filter Aktif ✓' : 'Filter Wilayah Ini'}
                    </button>
                    <button
                      type="button"
                      disabled={generatingPng}
                      onClick={() => void handleOpenMonitoringSnapshot(reg.key)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-[#c0392b] text-[11px] font-semibold text-[#c0392b] dark:text-brand-300 transition-colors"
                    >
                      <Download className="w-3 h-3" />
                      Gambar Tabel
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Actionable WA Reminder Strip (Only when employees haven't checked in yet) */}
      {!loading && scopedMissingMembers.length > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2 text-xs text-amber-950 dark:text-amber-100">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              <strong>{scopedMissingMembers.length} karyawan</strong> di{' '}
              <strong>{activeScopeTitle}</strong> belum absen Sesi 1.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                setStatusFilter(statusFilter === 'NOT_CHECKED_IN' ? 'ALL' : 'NOT_CHECKED_IN')
              }
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-100/70"
            >
              {statusFilter === 'NOT_CHECKED_IN' ? 'Tampilkan Semua' : 'Lihat Daftar'}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMissingWaList()}
              className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-emerald-700 hover:bg-emerald-800 text-white inline-flex items-center gap-1"
            >
              {waListCopied ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <MessageCircle className="w-3.5 h-3.5" />
              )}
              {waListCopied ? 'Daftar WA Tersalin' : 'Salin Pengingat WA'}
            </button>
          </div>
        </div>
      )}

      {/* Main Readable Attendance Table */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
            Daftar Kehadiran Karyawan ({filteredWorkforce.length})
          </h2>

          {/* Clean Status Filter Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'Semua', count: statusCounts.all },
                { id: 'CHECKED_IN', label: 'Sudah Masuk', count: statusCounts.checkedIn },
                { id: 'NOT_CHECKED_IN', label: 'Belum Absen', count: statusCounts.notCheckedIn },
                { id: 'LATE', label: 'Terlambat', count: statusCounts.late },
                { id: 'LEAVE_OR_OFF', label: 'Izin / Off / Libur', count: statusCounts.leaveOrOff },
              ] as { id: QuickStatusFilter; label: string; count: number }[]
            ).map((chip) => {
              const active = statusFilter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setStatusFilter(chip.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 ${
                    active
                      ? 'bg-[#c0392b] text-white border-[#c0392b] shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`font-mono text-[11px] tabular-nums ${
                      active ? 'text-white/90' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <DataTable
          data={filteredWorkforce}
          columns={wfCols}
          getRowId={(r) => r.karyawanId}
          loading={loading}
          error={error}
          onRetry={loadAll}
          searchPlaceholder="Cari nama, NIK, wilayah, atau bidang..."
          searchFilter={(r, q) =>
            r.namaLengkap.toLowerCase().includes(q) ||
            r.nik.toLowerCase().includes(q) ||
            r.bidangNama.toLowerCase().includes(q) ||
            r.kantorNama.toLowerCase().includes(q) ||
            resolveMemberRegion(r).name.toLowerCase().includes(q)
          }
          filterToolbar={
            <>
              {regionOptions.length > 0 && (
                <select
                  value={wilayahFilter}
                  onChange={(e) => handleSelectWilayah(e.target.value)}
                  aria-label="Filter Wilayah Operasional"
                  className="min-h-[44px] sm:h-9 px-2.5 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
                >
                  <option value="">Semua Wilayah</option>
                  {regionOptions.map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.name} ({r.total})
                    </option>
                  ))}
                </select>
              )}
              <select
                value={kantorFilter}
                onChange={(e) => setKantorFilter(e.target.value)}
                aria-label="Filter Kantor"
                className="min-h-[44px] sm:h-9 px-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
              >
                <option value="">Semua Kantor</option>
                {visibleOffices.map((o) => (
                  <option key={o.id} value={o.id}>
                    {shortOfficeName(o.nama)}
                  </option>
                ))}
              </select>
              <select
                value={bidangFilter}
                onChange={(e) => setBidangFilter(e.target.value)}
                aria-label="Filter Bidang Kerja"
                className="min-h-[44px] sm:h-9 px-2.5 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200 w-full sm:w-auto"
              >
                <option value="">Semua Bidang</option>
                {bidangList.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nama}
                  </option>
                ))}
              </select>
            </>
          }
        />
      </div>

      {/* Attendance & Lateness Trend Analytics */}
      <AttendanceTrendChart kantorId={kantorFilter} />

      {/* Daily Attendance Map Modal */}
      <AdminMonitoringMapModal
        open={mapOpen}
        onClose={() => setMapOpen(false)}
        initialOfficeId={kantorFilter}
      />

      {/* Table-Only PNG Preview & Download Modal (Per Wilayah Operasional, NO Caption) */}
      {snapshotModal && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
          onClick={closeSnapshotModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="monitoring-snapshot-title"
            className="bg-white dark:bg-slate-900 rounded-2xl max-w-2xl w-full border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden max-h-[calc(100dvh-1.5rem)] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2
                  id="monitoring-snapshot-title"
                  className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100 truncate"
                >
                  Unduh Gambar Tabel Jam Masuk
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {snapshotModal.regionLabel} · {snapshotModal.rowCount} karyawan ·{' '}
                  {snapshotModal.tanggal} · {snapshotModal.serverTimeWib} WIB
                </p>
              </div>
              <button
                type="button"
                onClick={closeSnapshotModal}
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                aria-label="Tutup jendela unduh gambar jam masuk"
              >
                <X className="w-5 h-5 text-slate-500 dark:text-slate-400" />
              </button>
            </div>

            {/* Wilayah Operasional Picker (Separate PNG per Operational Region) */}
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 space-y-2.5 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Pilih Wilayah Operasional
                </span>
                {modalOfficesForRegion.length > 1 && (
                  <select
                    value={snapshotModal.selectedOfficeId}
                    disabled={generatingPng}
                    onChange={(e) => void handleSwitchSnapshotOffice(e.target.value)}
                    aria-label="Filter kantor dalam wilayah"
                    className="h-8 px-2.5 text-[11px] font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200"
                  >
                    <option value="">Semua Kantor di Wilayah Ini</option>
                    {modalOfficesForRegion.map((o) => (
                      <option key={o.id} value={String(o.id)}>
                        {shortOfficeName(o.nama)}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {regionOptions.map((reg) => {
                  const active = snapshotModal.regionKey === reg.key;
                  return (
                    <button
                      key={reg.key}
                      type="button"
                      disabled={generatingPng}
                      onClick={() => void handleSwitchSnapshotRegion(reg.key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 disabled:opacity-55 ${
                        active
                          ? 'bg-[#c0392b] text-white border-[#c0392b] shadow-xs'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-brand-400'
                      }`}
                    >
                      <span>{reg.name}</span>
                      <span
                        className={`font-mono text-[10px] ${
                          active ? 'text-white/90' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {reg.total}
                      </span>
                    </button>
                  );
                })}
                {regionOptions.length > 1 && (
                  <button
                    type="button"
                    disabled={generatingPng}
                    onClick={() => void handleSwitchSnapshotRegion('')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 disabled:opacity-55 ${
                      snapshotModal.regionKey === ''
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 border-slate-900 dark:border-slate-100'
                        : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-slate-400'
                    }`}
                  >
                    <span>Semua Wilayah</span>
                    <span className="font-mono text-[10px] opacity-80">{workforce.length}</span>
                  </button>
                )}
              </div>
            </div>

            {/* Body: Pure Table Image Preview ONLY (No Caption) */}
            <div className="min-h-0 overflow-y-auto overscroll-contain p-4 space-y-3">
              <div className="relative rounded-xl overflow-y-auto overscroll-contain max-h-[60dvh] border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-950 shadow-sm">
                {generatingPng && (
                  <div className="absolute inset-0 z-10 bg-white/75 dark:bg-slate-950/75 backdrop-blur-xs flex items-center justify-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <Loader2 className="w-4 h-4 animate-spin text-[#c0392b]" />
                    Memperbarui gambar tabel...
                  </div>
                )}
                <img
                  src={snapshotModal.previewUrl}
                  alt={`Tabel jam masuk ${snapshotModal.regionLabel} ${snapshotModal.tanggal}`}
                  className="w-full h-auto block"
                />
              </div>

              {modalNotice && (
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-2 text-xs font-medium text-emerald-800 dark:text-emerald-200 flex items-start gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
                  <span>{modalNotice}</span>
                </div>
              )}
            </div>

            {/* Footer Actions: Table Image ONLY (No Caption Buttons) */}
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/90 flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-end gap-2 shrink-0">
              {supportsImageCopy && (
                <button
                  type="button"
                  disabled={generatingPng}
                  onClick={() => void handleCopySnapshotImage()}
                  className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-55"
                >
                  {imageCopied ? (
                    <Check className="w-4 h-4 text-emerald-600" />
                  ) : (
                    <ImageIcon className="w-4 h-4" />
                  )}
                  {imageCopied ? 'Gambar Tersalin' : 'Salin Gambar'}
                </button>
              )}
              {snapshotModal.canNativeShareFiles && (
                <button
                  type="button"
                  disabled={nativeShareBusy || generatingPng}
                  onClick={() => void handleShareImageOnly()}
                  className="min-h-[42px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-55"
                >
                  {nativeShareBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Share2 className="w-4 h-4" />
                  )}
                  Bagikan Gambar
                </button>
              )}
              <button
                type="button"
                disabled={generatingPng}
                onClick={handleDownloadImageOnly}
                className="min-h-[42px] px-4 rounded-xl bg-[#c0392b] hover:bg-[#a93226] text-white text-xs font-bold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-55 transition-colors"
              >
                <Download className="w-4 h-4" />
                Unduh Gambar (PNG)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Briefcase, CalendarDays, CalendarOff, CheckCircle2, Pencil, Plus, Trash2, Users, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { getServerWibDateString } from '../../lib/server-clock-client';
import type {
  HakOffPengganti,
  HariLibur,
  KalenderKerja,
  Kantor,
  Karyawan,
  KerjaKhusus,
} from '../../shared/types';
import { StatusBadge } from '../StatusBadge';

const DAY_NAMES = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function formatShortIndoDate(ymd: string): string {
  const [yStr, mStr, dStr] = ymd.split('-');
  const m = Number(mStr);
  const d = Number(dStr);
  if (!Number.isFinite(m) || !Number.isFinite(d) || m < 1 || m > 12) return ymd;
  return `${d} ${MONTH_SHORT[m - 1]} ${yStr}`;
}

function calcInclusiveDays(startIso: string, endIso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) return 0;
  const [sy, sm, sd] = startIso.split('-').map(Number);
  const [ey, em, ed] = endIso.split('-').map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  if (endMs < startMs) return -1;
  return Math.floor((endMs - startMs) / 86_400_000) + 1;
}

export function AdminCalendarTab() {
  const [subtab, setSubtab] = useState<'kantor' | 'libur' | 'khusus'>('kantor');
  const [calendars, setCalendars] = useState<KalenderKerja[]>([]);
  const [holidays, setHolidays] = useState<HariLibur[]>([]);
  const [specialWorks, setSpecialWorks] = useState<KerjaKhusus[]>([]);
  const [offRights, setOffRights] = useState<HakOffPengganti[]>([]);
  const [offices, setOffices] = useState<Kantor[]>([]);
  const [employees, setEmployees] = useState<Karyawan[]>([]);
  const [loading, setLoading] = useState(true);

  // Holiday Modal (Add single/range & Edit)
  const [holModal, setHolModal] = useState(false);
  const [editingHolidayId, setEditingHolidayId] = useState<number | null>(null);
  const [holDateMode, setHolDateMode] = useState<'single' | 'range'>('single');
  const [holEmpSearch, setHolEmpSearch] = useState('');
  const [holEmpKantorFilter, setHolEmpKantorFilter] = useState('');
  const [holForm, setHolForm] = useState({
    tanggal: getServerWibDateString(),
    tanggal_akhir: getServerWibDateString(),
    nama: '',
    target_scope: 'ALL' as 'ALL' | 'KANTOR' | 'KARYAWAN',
    kantor_id: '',
    karyawan_ids: [] as number[],
    dihitung_masuk: true,
    keterangan: '',
  });

  // Kerja Khusus Modal (Multi-Employee)
  const [kkModal, setKkModal] = useState(false);
  const [kkEmpSearch, setKkEmpSearch] = useState('');
  const [kkEmpKantorFilter, setKkEmpKantorFilter] = useState('');
  const [kkForm, setKkForm] = useState({
    karyawan_ids: [] as number[],
    tanggal: getServerWibDateString(),
    nama_project: '',
    keterangan: '',
    jumlah_sesi: 3,
    min_sesi_hadir: 2,
    berhak_off_pengganti: true,
  });

  const [formErr, setFormErr] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setActionErr(null);
    try {
      const [c, h, kk, hr, o, e] = await Promise.all([
        apiFetch<{ items: KalenderKerja[] }>('/api/v1/calendars'),
        apiFetch<{ items: HariLibur[] }>('/api/v1/holidays'),
        apiFetch<{ items: KerjaKhusus[] }>('/api/v1/special-work'),
        apiFetch<{ items: HakOffPengganti[] }>('/api/v1/off-rights'),
        apiFetch<{ items: Kantor[] }>('/api/v1/master/offices'),
        apiFetch<{ items: Karyawan[] }>('/api/v1/master/employees'),
      ]);
      setCalendars(c.items);
      setHolidays(h.items);
      setSpecialWorks(kk.items);
      setOffRights(hr.items);
      setOffices(o.items);
      setEmployees(e.items);
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Gagal memuat data kalender kerja.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (holModal) setHolModal(false);
      else if (kkModal) setKkModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [holModal, kkModal]);

  const toggleCalendarDay = async (cal: KalenderKerja) => {
    setActionErr(null);
    setActionSuccess(null);
    try {
      const nextStatus = cal.status_hari === 'HARI_KERJA' ? 'HARI_LIBUR' : 'HARI_KERJA';
      await apiFetch(`/api/v1/calendars/${cal.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status_hari: nextStatus,
          jumlah_sesi_khusus: nextStatus === 'HARI_KERJA' ? cal.jumlah_sesi_khusus : null,
          keterangan:
            nextStatus === 'HARI_LIBUR' ? 'Libur Mingguan Kantor' : 'Hari Kerja Reguler',
        }),
      });
      await loadAll();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Gagal memperbarui kalender kerja.');
    }
  };

  const setSpecialSessionCount = async (cal: KalenderKerja, count: number | null) => {
    setActionErr(null);
    setActionSuccess(null);
    try {
      await apiFetch(`/api/v1/calendars/${cal.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          status_hari: 'HARI_KERJA',
          jumlah_sesi_khusus: count,
          keterangan: count
            ? count === 1
              ? 'Khusus 1 Sesi (Masuk Saja)'
              : `Setengah Hari (${count} Sesi)`
            : 'Hari Kerja Reguler',
        }),
      });
      await loadAll();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Gagal mengubah jumlah sesi khusus.');
    }
  };

  const openAddHolidayModal = () => {
    const today = getServerWibDateString();
    setEditingHolidayId(null);
    setHolDateMode('single');
    setHolForm({
      tanggal: today,
      tanggal_akhir: today,
      nama: '',
      target_scope: 'ALL',
      kantor_id: offices[0] ? String(offices[0].id) : '',
      karyawan_ids: [],
      dihitung_masuk: true,
      keterangan: '',
    });
    setHolEmpSearch('');
    setHolEmpKantorFilter('');
    setFormErr(null);
    setHolModal(true);
  };

  const openEditHolidayModal = (h: HariLibur) => {
    const scope = h.target_scope || (h.kantor_id ? 'KANTOR' : 'ALL');
    const empIds =
      h.karyawan_ids && h.karyawan_ids.length > 0
        ? h.karyawan_ids
        : (h.target_karyawan || []).map((e) => e.id);
    setEditingHolidayId(h.id);
    setHolDateMode('single');
    setHolForm({
      tanggal: h.tanggal,
      tanggal_akhir: h.tanggal,
      nama: h.nama,
      target_scope: scope,
      kantor_id: h.kantor_id ? String(h.kantor_id) : offices[0] ? String(offices[0].id) : '',
      karyawan_ids: empIds,
      dihitung_masuk: Boolean(h.dihitung_masuk),
      keterangan: h.keterangan || '',
    });
    setHolEmpSearch('');
    setHolEmpKantorFilter('');
    setFormErr(null);
    setHolModal(true);
  };

  const holidayRangeDays = useMemo(() => {
    if (editingHolidayId !== null || holDateMode === 'single') return 1;
    return calcInclusiveDays(holForm.tanggal, holForm.tanggal_akhir);
  }, [editingHolidayId, holDateMode, holForm.tanggal, holForm.tanggal_akhir]);

  const submitHoliday = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;

    if (editingHolidayId === null && holDateMode === 'range') {
      if (holidayRangeDays < 1) {
        setFormErr('Tanggal akhir harus sama atau setelah tanggal mulai.');
        return;
      }
      if (holidayRangeDays > 31) {
        setFormErr('Rentang hari libur maksimal 31 hari dalam sekali simpan.');
        return;
      }
    }

    if (holForm.target_scope === 'KANTOR' && !holForm.kantor_id) {
      setFormErr('Pilih kantor tujuan untuk hari libur kantor tertentu.');
      return;
    }
    if (holForm.target_scope === 'KARYAWAN' && holForm.karyawan_ids.length === 0) {
      setFormErr('Pilih minimal 1 karyawan untuk hari libur spesifik karyawan.');
      return;
    }

    setFormErr(null);
    setActionSuccess(null);
    setSaving(true);
    try {
      const payload = {
        tanggal: holForm.tanggal,
        tanggal_mulai: holForm.tanggal,
        tanggal_akhir:
          editingHolidayId === null && holDateMode === 'range'
            ? holForm.tanggal_akhir
            : holForm.tanggal,
        nama: holForm.nama,
        target_scope: holForm.target_scope,
        kantor_id:
          holForm.target_scope === 'KANTOR' && holForm.kantor_id
            ? Number(holForm.kantor_id)
            : null,
        karyawan_ids: holForm.target_scope === 'KARYAWAN' ? holForm.karyawan_ids : [],
        dihitung_masuk: holForm.dihitung_masuk,
        keterangan: holForm.keterangan,
      };

      if (editingHolidayId !== null) {
        await apiFetch(`/api/v1/holidays/${editingHolidayId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setActionSuccess(`Hari libur "${holForm.nama.trim()}" berhasil diperbarui.`);
      } else {
        const res = await apiFetch<{ id: number; count?: number }>('/api/v1/holidays', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        const count = res.count ?? 1;
        setActionSuccess(
          count > 1
            ? `Berhasil menambahkan ${count} hari libur (${formatShortIndoDate(holForm.tanggal)} – ${formatShortIndoDate(holForm.tanggal_akhir)}).`
            : `Hari libur "${holForm.nama.trim()}" berhasil ditambahkan.`
        );
      }

      setHolModal(false);
      setEditingHolidayId(null);
      await loadAll();
    } catch (err) {
      setFormErr(
        err instanceof Error
          ? err.message
          : editingHolidayId !== null
            ? 'Gagal memperbarui hari libur.'
            : 'Gagal menambah hari libur.'
      );
    } finally {
      setSaving(false);
    }
  };

  const toggleHolidayEmployee = (empId: number) => {
    setHolForm((prev) => {
      const exists = prev.karyawan_ids.includes(empId);
      return {
        ...prev,
        karyawan_ids: exists
          ? prev.karyawan_ids.filter((id) => id !== empId)
          : [...prev.karyawan_ids, empId],
      };
    });
  };

  const filteredHolEmployees = useMemo(
    () =>
      employees.filter((emp) => {
        if (emp.aktif !== 1) return false;
        if (holEmpKantorFilter && String(emp.kantor_id) !== holEmpKantorFilter) return false;
        const q = holEmpSearch.trim().toLowerCase();
        if (!q) return true;
        return (
          emp.nama_lengkap.toLowerCase().includes(q) ||
          emp.nik.toLowerCase().includes(q) ||
          (emp.bidang_nama || '').toLowerCase().includes(q) ||
          (emp.kantor_nama || '').toLowerCase().includes(q)
        );
      }),
    [employees, holEmpKantorFilter, holEmpSearch]
  );

  const toggleSpecialWorkEmployee = (empId: number) => {
    setKkForm((prev) => {
      const exists = prev.karyawan_ids.includes(empId);
      return {
        ...prev,
        karyawan_ids: exists
          ? prev.karyawan_ids.filter((id) => id !== empId)
          : [...prev.karyawan_ids, empId],
      };
    });
  };

  const filteredKkEmployees = useMemo(
    () =>
      employees.filter((emp) => {
        if (emp.aktif !== 1) return false;
        if (kkEmpKantorFilter && String(emp.kantor_id) !== kkEmpKantorFilter) return false;
        const q = kkEmpSearch.trim().toLowerCase();
        if (!q) return true;
        return (
          emp.nama_lengkap.toLowerCase().includes(q) ||
          emp.nik.toLowerCase().includes(q) ||
          (emp.bidang_nama || '').toLowerCase().includes(q) ||
          (emp.kantor_nama || '').toLowerCase().includes(q)
        );
      }),
    [employees, kkEmpKantorFilter, kkEmpSearch]
  );

  const deleteHoliday = async (id: number) => {
    setActionErr(null);
    setActionSuccess(null);
    try {
      await apiFetch(`/api/v1/holidays/${id}`, { method: 'DELETE' });
      await loadAll();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Gagal menghapus hari libur.');
    }
  };

  const submitSpecialWork = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (kkForm.karyawan_ids.length === 0) {
      setFormErr('Pilih minimal 1 karyawan / teknisi untuk penugasan kerja khusus.');
      return;
    }
    setFormErr(null);
    setActionSuccess(null);
    setSaving(true);
    try {
      const res = await apiFetch<{ id: number; count?: number }>('/api/v1/special-work', {
        method: 'POST',
        body: JSON.stringify({
          karyawan_ids: kkForm.karyawan_ids,
          tanggal: kkForm.tanggal,
          nama_project: kkForm.nama_project,
          keterangan: kkForm.keterangan,
          jumlah_sesi: kkForm.jumlah_sesi,
          min_sesi_hadir: kkForm.min_sesi_hadir,
          berhak_off_pengganti: kkForm.berhak_off_pengganti,
        }),
      });
      const count = res.count ?? kkForm.karyawan_ids.length;
      setActionSuccess(
        count > 1
          ? `Penugasan kerja khusus "${kkForm.nama_project.trim()}" berhasil ditetapkan untuk ${count} karyawan.`
          : `Penugasan kerja khusus "${kkForm.nama_project.trim()}" berhasil ditetapkan.`
      );
      setKkModal(false);
      await loadAll();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : 'Gagal menetapkan kerja khusus.');
    } finally {
      setSaving(false);
    }
  };

  const cancelSpecialWork = async (id: number) => {
    setActionErr(null);
    setActionSuccess(null);
    try {
      await apiFetch(`/api/v1/special-work/${id}/cancel`, { method: 'POST' });
      await loadAll();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'Gagal membatalkan penugasan kerja khusus.');
    }
  };

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100">
            Kalender Kerja, Hari Libur & Kerja Khusus
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Atur pola hari kerja berbeda per kantor, hari raya perusahaan, kerja khusus, dan hak off pengganti.
          </p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          {subtab === 'libur' && (
            <button
              type="button"
              onClick={openAddHolidayModal}
              className="min-h-[44px] sm:h-10 px-4 bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 w-full sm:w-auto"
            >
              <Plus className="w-4 h-4" />
              Tambah Hari Libur
            </button>
          )}
          {subtab === 'khusus' && (
            <button
              type="button"
              onClick={() => {
                setKkForm({
                  karyawan_ids: [],
                  tanggal: getServerWibDateString(),
                  nama_project: '',
                  keterangan: '',
                  jumlah_sesi: 3,
                  min_sesi_hadir: 2,
                  berhak_off_pengganti: true,
                });
                setKkEmpSearch('');
                setKkEmpKantorFilter('');
                setFormErr(null);
                setKkModal(true);
              }}
              className="min-h-[44px] sm:h-10 px-4 bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 w-full sm:w-auto"
            >
              <Plus className="w-4 h-4" />
              Tetapkan Kerja Khusus
            </button>
          )}
        </div>
      </div>

      {actionErr && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800/70 text-xs text-red-800 dark:text-red-300">
          {actionErr}
        </div>
      )}

      {actionSuccess && (
        <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="text-emerald-700 dark:text-emerald-300 hover:opacity-75"
            aria-label="Tutup notifikasi"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="overflow-x-auto pb-1">
        <div className="inline-flex p-1 bg-slate-200/70 dark:bg-slate-800 rounded-lg gap-1 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setSubtab('kantor')}
            className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              subtab === 'kantor'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Kalender Mingguan Kantor
          </button>
          <button
            type="button"
            onClick={() => setSubtab('libur')}
            className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              subtab === 'libur'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Hari Libur Perusahaan ({holidays.length})
          </button>
          <button
            type="button"
            onClick={() => setSubtab('khusus')}
            className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
              subtab === 'khusus'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            Kerja Khusus & Hak Off ({specialWorks.length})
          </button>
        </div>
      </div>

      {loading ? (
        <div className="h-48 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl animate-pulse" />
      ) : (
        <>
          {subtab === 'kantor' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 sm:gap-6">
              {offices.map((off) => {
                const days = calendars.filter((c) => c.kantor_id === off.id);
                return (
                  <div
                    key={off.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden"
                  >
                    <div className="px-5 py-4 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                      <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                        <CalendarDays className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                        {off.nama}
                      </h2>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {days.map((cal) => (
                        <div
                          key={cal.id}
                          className="px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-slate-100">
                              {DAY_NAMES[cal.hari_minggu]}
                            </p>
                            <p className="text-slate-500 dark:text-slate-400">{cal.keterangan}</p>
                          </div>
                          <div className="flex items-center gap-2">
                            {cal.status_hari === 'HARI_KERJA' && (
                              <select
                                value={cal.jumlah_sesi_khusus ?? ''}
                                onChange={(e) =>
                                  setSpecialSessionCount(
                                    cal,
                                    e.target.value ? Number(e.target.value) : null
                                  )
                                }
                                className="min-h-[40px] sm:h-8 px-2 border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-800 text-xs text-slate-700 dark:text-slate-200"
                              >
                                <option value="">Ikuti Policy</option>
                                <option value="1">Khusus 1 Sesi</option>
                                <option value="2">Khusus 2 Sesi</option>
                                <option value="3">Khusus 3 Sesi</option>
                                <option value="4">Khusus 4 Sesi</option>
                              </select>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleCalendarDay(cal)}
                              className={`min-h-[40px] sm:h-8 px-3 rounded-md font-semibold border transition-colors ${
                                cal.status_hari === 'HARI_KERJA'
                                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                                  : 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800 hover:bg-sky-100 dark:hover:bg-sky-900/60'
                              }`}
                            >
                              {cal.status_hari === 'HARI_KERJA' ? 'HARI KERJA' : 'HARI LIBUR'}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {subtab === 'libur' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
              {holidays.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                  Belum ada hari libur perusahaan yang ditetapkan.
                </div>
              ) : (
                holidays.map((h) => {
                  const scope = h.target_scope || (h.kantor_id ? 'KANTOR' : 'ALL');
                  const targetList = h.target_karyawan || [];
                  return (
                    <div
                      key={h.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-lg bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 flex items-center justify-center shrink-0">
                          <CalendarOff className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                              {h.tanggal}
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">·</span>
                            <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                              {h.nama}
                            </span>
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wide px-2 py-0.5 rounded border ${
                                scope === 'KARYAWAN'
                                  ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800'
                                  : scope === 'KANTOR'
                                  ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                  : 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                              }`}
                            >
                              {scope === 'KARYAWAN'
                                ? `Spesifik ${targetList.length} Karyawan`
                                : scope === 'KANTOR'
                                ? `Kantor: ${h.kantor_nama || '-'}`
                                : 'Semua Kantor'}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                            {h.dihitung_masuk ? 'Dihitung Masuk Payroll' : 'Tidak Dihitung Masuk'}
                            {h.keterangan ? ` · ${h.keterangan}` : ''}
                          </p>
                          {scope === 'KARYAWAN' && targetList.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {targetList.map((emp) => (
                                <span
                                  key={emp.id}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-700 dark:text-slate-200"
                                >
                                  <span className="font-semibold">{emp.nama_lengkap}</span>
                                  {emp.bidang_nama && (
                                    <span className="text-slate-500 dark:text-slate-400">
                                      ({emp.bidang_nama})
                                    </span>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 self-start shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditHolidayModal(h)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteHoliday(h.id)}
                          className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Hapus
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {subtab === 'khusus' && (
            <div className="space-y-6">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <Briefcase className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                    Penugasan Kerja Khusus
                  </h2>
                </div>
                {specialWorks.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    Belum ada penugasan kerja khusus tercatat.
                  </p>
                ) : (
                  specialWorks.map((kk) => (
                    <div
                      key={kk.id}
                      className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-slate-100">
                            {kk.tanggal}
                          </span>
                          <span className="text-slate-300 dark:text-slate-700">·</span>
                          <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                            {kk.karyawan_nama}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            ({kk.kantor_nama})
                          </span>
                        </div>
                        <p className="text-xs font-semibold text-amber-800 dark:text-amber-300 mt-1">
                          Project: {kk.nama_project}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          Target: {kk.min_sesi_hadir}/{kk.jumlah_sesi} sesi ·{' '}
                          {kk.berhak_off_pengganti
                            ? 'Menghasilkan 1 hak Off Pengganti'
                            : 'Tanpa hak Off Pengganti'}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <StatusBadge status={kk.status === 'AKTIF' ? 'KERJA_KHUSUS' : kk.status} />
                        {kk.status === 'AKTIF' && (
                          <button
                            type="button"
                            onClick={() => cancelSpecialWork(kk.id)}
                            className="min-h-[36px] text-xs font-semibold text-red-700 dark:text-red-400 hover:underline"
                          >
                            Batalkan
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              {/* Hak Off Pengganti Tracking */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                    Monitoring Hak Off Pengganti (1x Pakai)
                  </h2>
                </div>
                {offRights.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    Belum ada hak Off Pengganti yang diterbitkan.
                  </p>
                ) : (
                  offRights.map((r) => (
                    <div
                      key={r.id}
                      className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900 dark:text-slate-100">
                          {r.karyawan_nama} — {r.nama_project}
                        </p>
                        <p className="text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                          Kerja sumber: {r.tanggal_kerja_sumber} · Kadaluarsa: {r.kadaluarsa_pada}
                        </p>
                      </div>
                      <StatusBadge status={r.status} />
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Add / Edit Holiday Modal (Bottom Sheet on Mobile) */}
      {holModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setHolModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className={`bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl w-full border border-slate-200 dark:border-slate-800 overflow-hidden max-h-[92dvh] flex flex-col ${
              holForm.target_scope === 'KARYAWAN' ? 'max-w-lg' : 'max-w-md'
            }`}
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                {editingHolidayId !== null ? 'Edit Hari Libur' : 'Tetapkan Hari Libur'}
              </h2>
              <button
                type="button"
                onClick={() => setHolModal(false)}
                className="min-w-[44px] min-h-[44px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={submitHoliday} className="p-5 space-y-3.5 overflow-y-auto overscroll-contain">
              {formErr && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
                  {formErr}
                </div>
              )}

              {/* Duration Mode Selector (only when creating new holiday) */}
              {editingHolidayId === null && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                    Durasi Libur
                  </label>
                  <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                    <button
                      type="button"
                      onClick={() => setHolDateMode('single')}
                      className={`min-h-[36px] px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        holDateMode === 'single'
                          ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-brand-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      1 Hari
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setHolDateMode('range');
                        setHolForm((prev) => ({
                          ...prev,
                          tanggal_akhir:
                            prev.tanggal_akhir && prev.tanggal_akhir >= prev.tanggal
                              ? prev.tanggal_akhir
                              : prev.tanggal,
                        }));
                      }}
                      className={`min-h-[36px] px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        holDateMode === 'range'
                          ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-brand-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      Beberapa Hari (Rentang)
                    </button>
                  </div>
                </div>
              )}

              {/* Date Inputs */}
              {editingHolidayId === null && holDateMode === 'range' ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Dari Tanggal
                      </label>
                      <input
                        type="date"
                        required
                        value={holForm.tanggal}
                        onChange={(e) => {
                          const nextStart = e.target.value;
                          setHolForm((prev) => ({
                            ...prev,
                            tanggal: nextStart,
                            tanggal_akhir:
                              prev.tanggal_akhir && prev.tanggal_akhir >= nextStart
                                ? prev.tanggal_akhir
                                : nextStart,
                          }));
                        }}
                        className="w-full min-h-[44px] sm:h-10 px-3 text-sm font-mono bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                        Sampai Tanggal
                      </label>
                      <input
                        type="date"
                        required
                        min={holForm.tanggal}
                        value={holForm.tanggal_akhir}
                        onChange={(e) =>
                          setHolForm((prev) => ({ ...prev, tanggal_akhir: e.target.value }))
                        }
                        className="w-full min-h-[44px] sm:h-10 px-3 text-sm font-mono bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                      />
                    </div>
                  </div>
                  {holidayRangeDays > 0 && holidayRangeDays <= 31 ? (
                    <p className="text-[11px] font-medium text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/70 px-3 py-1.5 rounded-lg">
                      Akan dibuat <strong>{holidayRangeDays} hari libur</strong> (
                      {formatShortIndoDate(holForm.tanggal)} s/d{' '}
                      {formatShortIndoDate(holForm.tanggal_akhir)}).
                    </p>
                  ) : holidayRangeDays < 0 ? (
                    <p className="text-[11px] font-medium text-red-700 dark:text-red-300">
                      Tanggal akhir tidak boleh lebih awal dari tanggal mulai.
                    </p>
                  ) : holidayRangeDays > 31 ? (
                    <p className="text-[11px] font-medium text-red-700 dark:text-red-300">
                      Rentang libur maksimal 31 hari sekaligus.
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {(editingHolidayId !== null || holDateMode === 'single') && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Tanggal
                    </label>
                    <input
                      type="date"
                      required
                      value={holForm.tanggal}
                      onChange={(e) =>
                        setHolForm((prev) => ({
                          ...prev,
                          tanggal: e.target.value,
                          tanggal_akhir: e.target.value,
                        }))
                      }
                      className="w-full min-h-[44px] sm:h-10 px-3 text-sm font-mono bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}
                <div
                  className={
                    editingHolidayId === null && holDateMode === 'range' ? 'sm:col-span-2' : ''
                  }
                >
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nama Hari Raya / Libur
                  </label>
                  <input
                    type="text"
                    required
                    value={holForm.nama}
                    onChange={(e) => setHolForm({ ...holForm, nama: e.target.value })}
                    placeholder="Mis. Libur Natal / Cuti Bersama Idul Fitri"
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Berlaku Untuk
                </label>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-slate-100 dark:bg-slate-800">
                  {(
                    [
                      { value: 'ALL', label: 'Semua Kantor' },
                      { value: 'KANTOR', label: 'Kantor Tertentu' },
                      { value: 'KARYAWAN', label: 'Karyawan Spesifik' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        setHolForm((prev) => ({
                          ...prev,
                          target_scope: opt.value,
                          kantor_id:
                            opt.value === 'KANTOR'
                              ? prev.kantor_id || (offices[0] ? String(offices[0].id) : '')
                              : prev.kantor_id,
                        }))
                      }
                      className={`min-h-[38px] px-2 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                        holForm.target_scope === opt.value
                          ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-brand-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {holForm.target_scope === 'KANTOR' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Pilih Kantor
                  </label>
                  <select
                    value={holForm.kantor_id}
                    onChange={(e) => setHolForm({ ...holForm, kantor_id: e.target.value })}
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                  >
                    {offices.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.nama}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {holForm.target_scope === 'KARYAWAN' && (
                <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Pilih Karyawan yang Libur ({holForm.karyawan_ids.length} dipilih)
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const visibleIds = filteredHolEmployees.map((e) => e.id);
                          setHolForm((prev) => ({
                            ...prev,
                            karyawan_ids: Array.from(new Set([...prev.karyawan_ids, ...visibleIds])),
                          }));
                        }}
                        className="text-[11px] font-semibold text-brand-700 dark:text-brand-400 hover:underline"
                      >
                        Pilih Tampil
                      </button>
                      {holForm.karyawan_ids.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setHolForm((prev) => ({ ...prev, karyawan_ids: [] }))}
                          className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:underline"
                        >
                          Kosongkan
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Cocok untuk libur keagamaan (mis. Natal / Lebaran) — hanya karyawan terpilih yang libur, karyawan lain tetap hari kerja normal.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      value={holEmpSearch}
                      onChange={(e) => setHolEmpSearch(e.target.value)}
                      placeholder="Cari nama, NIK, atau bidang..."
                      className="w-full h-9 px-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    />
                    <select
                      value={holEmpKantorFilter}
                      onChange={(e) => setHolEmpKantorFilter(e.target.value)}
                      className="w-full h-9 px-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                    >
                      <option value="">Semua Kantor</option>
                      {offices.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.nama}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-700/70 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                    {filteredHolEmployees.length === 0 ? (
                      <p className="p-3 text-center text-xs text-slate-500 dark:text-slate-400">
                        Tidak ada karyawan yang cocok.
                      </p>
                    ) : (
                      filteredHolEmployees.map((emp) => {
                        const checked = holForm.karyawan_ids.includes(emp.id);
                        return (
                          <label
                            key={emp.id}
                            className={`flex items-center gap-2.5 px-3 py-2 text-xs cursor-pointer transition-colors ${
                              checked
                                ? 'bg-indigo-50/70 dark:bg-indigo-950/40'
                                : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleHolidayEmployee(emp.id)}
                              className="w-4 h-4 accent-navy-900 dark:accent-brand-500 shrink-0"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                                {emp.nama_lengkap}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                <span className="font-mono">{emp.nik}</span> · {emp.bidang_nama} ·{' '}
                                {emp.kantor_nama}
                              </p>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Keterangan (Opsional)
                </label>
                <input
                  type="text"
                  value={holForm.keterangan}
                  onChange={(e) => setHolForm({ ...holForm, keterangan: e.target.value })}
                  placeholder="Mis. Libur keagamaan sesuai daftar karyawan"
                  className="w-full min-h-[44px] sm:h-10 px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 min-h-[36px]">
                <input
                  type="checkbox"
                  checked={holForm.dihitung_masuk}
                  onChange={(e) => setHolForm({ ...holForm, dihitung_masuk: e.target.checked })}
                  className="w-4 h-4 accent-navy-900 dark:accent-brand-500"
                />
                Dihitung Masuk Payroll (menambah HARI MASUK)
              </label>

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setHolModal(false)}
                  className="min-h-[44px] sm:h-10 px-4 text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] sm:h-10 px-5 text-xs font-semibold bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white rounded-lg disabled:opacity-60"
                >
                  {saving
                    ? 'Menyimpan...'
                    : editingHolidayId !== null
                      ? 'Simpan Perubahan'
                      : holDateMode === 'range' && holidayRangeDays > 1
                        ? `Simpan ${holidayRangeDays} Hari Libur`
                        : 'Simpan Hari Libur'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Special Work Modal (Multi-Employee, Bottom Sheet on Mobile) */}
      {kkModal && (
        <div
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setKkModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl max-w-lg w-full border border-slate-200 dark:border-slate-800 overflow-hidden max-h-[92dvh] flex flex-col"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <h2 className="font-display text-base font-bold text-slate-900 dark:text-slate-100">
                Tetapkan Penugasan Kerja Khusus
              </h2>
              <button
                type="button"
                onClick={() => setKkModal(false)}
                className="min-w-[44px] min-h-[44px] sm:min-w-[36px] sm:min-h-[36px] flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={submitSpecialWork} className="p-5 space-y-3.5 overflow-y-auto overscroll-contain">
              {formErr && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
                  {formErr}
                </div>
              )}

              {/* Multi-Employee Selector */}
              <div className="space-y-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-200 inline-flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                    Pilih Karyawan / Teknisi ({kkForm.karyawan_ids.length} dipilih)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const visibleIds = filteredKkEmployees.map((e) => e.id);
                        setKkForm((prev) => ({
                          ...prev,
                          karyawan_ids: Array.from(new Set([...prev.karyawan_ids, ...visibleIds])),
                        }));
                      }}
                      className="text-[11px] font-semibold text-brand-700 dark:text-brand-400 hover:underline"
                    >
                      Pilih Tampil
                    </button>
                    {kkForm.karyawan_ids.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setKkForm((prev) => ({ ...prev, karyawan_ids: [] }))}
                        className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 hover:underline"
                      >
                        Kosongkan
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  Anda dapat memilih 1 atau beberapa orang sekaligus untuk penugasan project di tanggal yang sama.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={kkEmpSearch}
                    onChange={(e) => setKkEmpSearch(e.target.value)}
                    placeholder="Cari nama, NIK, atau bidang..."
                    className="w-full h-9 px-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={kkEmpKantorFilter}
                    onChange={(e) => setKkEmpKantorFilter(e.target.value)}
                    className="w-full h-9 px-2.5 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  >
                    <option value="">Semua Kantor</option>
                    {offices.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.nama}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-700/70 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                  {filteredKkEmployees.length === 0 ? (
                    <p className="p-3 text-center text-xs text-slate-500 dark:text-slate-400">
                      Tidak ada karyawan aktif yang cocok.
                    </p>
                  ) : (
                    filteredKkEmployees.map((emp) => {
                      const checked = kkForm.karyawan_ids.includes(emp.id);
                      return (
                        <label
                          key={emp.id}
                          className={`flex items-center gap-2.5 px-3 py-2 text-xs cursor-pointer transition-colors ${
                            checked
                              ? 'bg-amber-50/70 dark:bg-amber-950/35'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSpecialWorkEmployee(emp.id)}
                            className="w-4 h-4 accent-navy-900 dark:accent-brand-500 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                              {emp.nama_lengkap}
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              <span className="font-mono">{emp.nik}</span> · {emp.bidang_nama} ·{' '}
                              {emp.kantor_nama}
                            </p>
                          </div>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Tanggal Kerja Khusus
                  </label>
                  <input
                    type="date"
                    required
                    value={kkForm.tanggal}
                    onChange={(e) => setKkForm({ ...kkForm, tanggal: e.target.value })}
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm font-mono bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Nama Project / Penugasan
                  </label>
                  <input
                    type="text"
                    required
                    value={kkForm.nama_project}
                    onChange={(e) => setKkForm({ ...kkForm, nama_project: e.target.value })}
                    placeholder="Mis. Penarikan Fiber ODP Timur"
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Jumlah Sesi
                  </label>
                  <select
                    value={kkForm.jumlah_sesi}
                    onChange={(e) =>
                      setKkForm({
                        ...kkForm,
                        jumlah_sesi: Number(e.target.value),
                        min_sesi_hadir: Math.min(kkForm.min_sesi_hadir, Number(e.target.value)),
                      })
                    }
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
                  >
                    <option value={1}>1 Sesi (Masuk Saja)</option>
                    <option value={2}>2 Sesi</option>
                    <option value={3}>3 Sesi</option>
                    <option value={4}>4 Sesi</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Min. Sesi Hadir
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={kkForm.jumlah_sesi}
                    value={kkForm.min_sesi_hadir}
                    onChange={(e) =>
                      setKkForm({ ...kkForm, min_sesi_hadir: Number(e.target.value) })
                    }
                    className="w-full min-h-[44px] sm:h-10 px-3 text-sm font-mono bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 min-h-[36px]">
                <input
                  type="checkbox"
                  checked={kkForm.berhak_off_pengganti}
                  onChange={(e) =>
                    setKkForm({ ...kkForm, berhak_off_pengganti: e.target.checked })
                  }
                  className="w-4 h-4 accent-navy-900 dark:accent-brand-500"
                />
                Berhak mendapatkan 1 hak Off Pengganti (per karyawan)
              </label>
              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setKkModal(false)}
                  className="min-h-[44px] sm:h-10 px-4 text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[44px] sm:h-10 px-5 text-xs font-semibold bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white rounded-lg disabled:opacity-60"
                >
                  {saving
                    ? 'Menyimpan...'
                    : kkForm.karyawan_ids.length > 1
                      ? `Tetapkan Penugasan (${kkForm.karyawan_ids.length} Orang)`
                      : 'Tetapkan Penugasan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

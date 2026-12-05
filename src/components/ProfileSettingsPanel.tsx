import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  MapPin,
  Monitor,
  Moon,
  Save,
  Sun,
  Trash2,
  User,
} from 'lucide-react';
import { apiFetch, setStoredToken } from '../lib/api';
import { optimizeImageFileToDataUrl } from '../lib/image-optimize';
import { useTheme, type ThemeMode } from '../lib/theme';
import type { AuthUser } from '../shared/types';
import { UserAvatar } from './UserAvatar';

interface ProfileSettingsPanelProps {
  user: AuthUser;
  onUserUpdated: (user: AuthUser) => void;
  onLogout: () => void;
  extraContent?: ReactNode;
}

export function ProfileSettingsPanel({
  user,
  onUserUpdated,
  onLogout,
  extraContent,
}: ProfileSettingsPanelProps) {
  const { mode, setTheme } = useTheme();
  const [namaLengkap, setNamaLengkap] = useState(user.nama_lengkap);
  const [email, setEmail] = useState(user.email);
  const [noHp, setNoHp] = useState(user.no_hp || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [savingPhoto, setSavingPhoto] = useState(false);
  const [photoMsg, setPhotoMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [savingPass, setSavingPass] = useState(false);
  const [passMsg, setPassMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const isStandaloneSuperadmin = user.role === 'SUPERADMIN' && user.karyawan_id === null;

  useEffect(() => {
    setNamaLengkap(user.nama_lengkap);
    setEmail(user.email);
    setNoHp(user.no_hp || '');
  }, [user.nama_lengkap, user.email, user.no_hp]);

  const handleUploadPhoto = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setPhotoMsg({ type: 'err', text: 'Ukuran foto profil maksimal 10 MB.' });
      return;
    }
    setSavingPhoto(true);
    setPhotoMsg(null);
    try {
      const optimized = await optimizeImageFileToDataUrl(file, { maxDimension: 480, quality: 0.82 });
      const res = await apiFetch<{ user: AuthUser }>('/api/v1/profile/photo', {
        method: 'PUT',
        body: JSON.stringify({ fotoBase64: optimized }),
      });
      onUserUpdated(res.user);
      setPhotoMsg({ type: 'ok', text: 'Foto profil berhasil diperbarui.' });
    } catch (err) {
      setPhotoMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengunggah foto profil.',
      });
    } finally {
      setSavingPhoto(false);
    }
  };

  const handleRemovePhoto = async () => {
    setSavingPhoto(true);
    setPhotoMsg(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/v1/profile/photo', {
        method: 'PUT',
        body: JSON.stringify({ removePhoto: true }),
      });
      onUserUpdated(res.user);
      setPhotoMsg({ type: 'ok', text: 'Foto profil dikembalikan ke avatar default.' });
    } catch (err) {
      setPhotoMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal menghapus foto profil.',
      });
    } finally {
      setSavingPhoto(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setProfileMsg(null);
    try {
      const res = await apiFetch<{ user: AuthUser }>('/api/v1/profile', {
        method: 'PUT',
        body: JSON.stringify({
          nama_lengkap: namaLengkap,
          email,
          no_hp: noHp,
        }),
      });
      onUserUpdated(res.user);
      setProfileMsg({ type: 'ok', text: 'Profil akun berhasil diperbarui dan tercatat di audit.' });
    } catch (err) {
      setProfileMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal memperbarui profil.',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPassMsg(null);
    if (newPassword.length < 6) {
      setPassMsg({ type: 'err', text: 'Kata sandi baru minimal 6 karakter.' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPassMsg({ type: 'err', text: 'Konfirmasi kata sandi baru tidak cocok.' });
      return;
    }
    setSavingPass(true);
    try {
      const res = await apiFetch<{ ok: boolean; token?: string }>('/api/v1/profile/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      if (res.token) {
        setStoredToken(res.token);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPassMsg({ type: 'ok', text: 'Kata sandi berhasil diganti. Sesi Anda tetap aktif.' });
    } catch (err) {
      setPassMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Gagal mengganti kata sandi.',
      });
    } finally {
      setSavingPass(false);
    }
  };

  const themeOptions: { id: ThemeMode; label: string; Icon: typeof Sun }[] = [
    { id: 'light', label: 'Terang', Icon: Sun },
    { id: 'dark', label: 'Gelap', Icon: Moon },
    { id: 'system', label: 'Sistem', Icon: Monitor },
  ];

  return (
    <div className="space-y-6">
      {/* Identity Banner + Profile Photo Upload + Logout */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start sm:items-center gap-4 min-w-0">
            <UserAvatar
              karyawanId={user.karyawan_id}
              userId={user.karyawan_id === null ? user.id : null}
              name={user.nama_lengkap}
              role={user.role}
              version={user.foto_profil_updated_at}
              size="xl"
            />
            <div className="space-y-1 min-w-0 flex-1">
              <h1 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-slate-100 truncate">
                {user.nama_lengkap}
              </h1>
              {isStandaloneSuperadmin ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Akun Pemilik Sistem · <strong className="text-amber-700 dark:text-amber-300">SUPERADMIN</strong>
                </p>
              ) : (
                <>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    NIK:{' '}
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                      {user.nik}
                    </span>{' '}
                    · Role:{' '}
                    <strong className="text-navy-900 dark:text-brand-400">
                      {user.role === 'ADMIN' ? 'OPERATOR' : user.role}
                    </strong>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {user.role === 'KARYAWAN'
                      ? `Bidang: ${user.bidang_nama} · ${user.kantor_nama}`
                      : user.kantor_nama}
                  </p>
                </>
              )}
              <div className="pt-2 flex flex-wrap items-center gap-2">
                <label className="min-h-[44px] sm:min-h-[36px] px-3.5 py-2 bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-lg inline-flex items-center gap-1.5 cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  <span>{savingPhoto ? 'Mengunggah...' : 'Ganti Foto Profil'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    disabled={savingPhoto}
                    className="hidden"
                    onChange={(e) => {
                      handleUploadPhoto(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
                {user.has_foto_profil && (
                  <button
                    type="button"
                    disabled={savingPhoto}
                    onClick={handleRemovePhoto}
                    className="min-h-[44px] sm:min-h-[36px] px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-lg inline-flex items-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Reset Foto
                  </button>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                PNG, JPG, atau WEBP maksimal 10 MB.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="min-h-[44px] sm:h-10 px-4 border border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/50 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-800 dark:text-red-300 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 self-stretch sm:self-center"
          >
            <LogOut className="w-4 h-4" />
            Keluar Akun
          </button>
        </div>

        {photoMsg && (
          <div
            className={`p-3 rounded-lg text-xs border flex items-center gap-2 ${
              photoMsg.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-800/70 dark:text-emerald-300'
                : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/50 dark:border-red-800/70 dark:text-red-300'
            }`}
          >
            {photoMsg.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{photoMsg.text}</span>
          </div>
        )}
      </div>

      {/* Theme Appearance Preference Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
            Tampilan Tema Aplikasi
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Pilih mode Terang, Gelap (Dark Mode), atau ikuti pengaturan perangkat Anda.
          </p>
        </div>
        <div className="grid grid-cols-3 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl gap-1 sm:w-auto">
          {themeOptions.map(({ id, label, Icon }) => {
            const active = mode === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTheme(id)}
                className={`min-h-[44px] sm:min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-navy-900 dark:text-brand-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Edit Profile Form */}
        <form
          onSubmit={handleSaveProfile}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <User className="w-4 h-4 text-brand-600 dark:text-brand-400" />
              Pengaturan Profil Saya
            </h2>
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              @{user.username}
            </span>
          </div>

          {profileMsg && (
            <div
              className={`p-3 rounded-lg text-xs border flex items-center gap-2 ${
                profileMsg.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-800/70 dark:text-emerald-300'
                  : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/50 dark:border-red-800/70 dark:text-red-300'
              }`}
            >
              {profileMsg.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{profileMsg.text}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Nama Lengkap
            </label>
            <input
              type="text"
              required
              value={namaLengkap}
              onChange={(e) => setNamaLengkap(e.target.value)}
              className="w-full h-11 sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Email Perusahaan
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full h-11 sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Nomor HP / WhatsApp
              </label>
              <input
                type="text"
                value={noHp}
                onChange={(e) => setNoHp(e.target.value)}
                placeholder="0812..."
                className="w-full h-11 sm:h-10 px-3 text-sm font-mono border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="pt-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-slate-400" />
              {isStandaloneSuperadmin ? (
                <span>Akun pemilik sistem (non-karyawan)</span>
              ) : (
                <>
                  Geofence kantor: <strong className="font-mono">{user.kantor_radius}m</strong>
                </>
              )}
            </span>
            <button
              type="submit"
              disabled={savingProfile}
              className="min-h-[44px] sm:h-10 px-4 bg-navy-900 hover:bg-navy-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              {savingProfile ? 'Menyimpan...' : 'Simpan Profil'}
            </button>
          </div>
        </form>

        {/* Change Password Form */}
        <form
          onSubmit={handleChangePassword}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4"
        >
          <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-amber-700 dark:text-amber-400" />
            Keamanan & Ganti Kata Sandi
          </h2>

          {passMsg && (
            <div
              className={`p-3 rounded-lg text-xs border flex items-center gap-2 ${
                passMsg.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/50 dark:border-emerald-800/70 dark:text-emerald-300'
                  : 'bg-red-50 border-red-200 text-red-800 dark:bg-red-950/50 dark:border-red-800/70 dark:text-red-300'
              }`}
            >
              {passMsg.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
              <span>{passMsg.text}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              Kata Sandi Saat Ini
            </label>
            <div className="relative">
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full h-11 sm:h-10 pl-3 pr-10 text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={() => setShowPasswords((v) => !v)}
                aria-label={showPasswords ? 'Sembunyikan kata sandi' : 'Lihat kata sandi'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              >
                {showPasswords ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Kata Sandi Baru
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Min. 6 karakter"
                className="w-full h-11 sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                Konfirmasi Sandi Baru
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required
                minLength={6}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="w-full h-11 sm:h-10 px-3 text-sm border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 rounded-lg text-slate-900 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={savingPass}
              className="w-full sm:w-auto min-h-[44px] sm:h-10 px-4 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
            >
              <KeyRound className="w-3.5 h-3.5" />
              {savingPass ? 'Memperbarui...' : 'Perbarui Kata Sandi'}
            </button>
          </div>
        </form>
      </div>

      {extraContent}
    </div>
  );
}

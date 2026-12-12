import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CalendarOff,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  FileCheck2,
  Globe,
  Loader2,
  Lock,
  MapPin,
  Navigation,
  RefreshCw,
  SwitchCamera,
  XCircle,
} from 'lucide-react';
import { apiFetch, getAuthorizedPhotoUrl } from '../../lib/api';
import { captureResizedVideoFrame } from '../../lib/image-optimize';
import {
  evaluateSelfiePose,
  initSelfieFaceDetector,
  type SelfiePoseEvaluation,
} from '../../lib/selfie-pose-validator';
import type {
  AuthUser,
  Karyawan,
  LocationValidationPreview,
  ResolvedDay,
} from '../../shared/types';
import {
  isGpsAccuracyAcceptable,
  isWithinVerifiedGeofence,
  MAX_GPS_ACCURACY_METERS,
  requiresOfficeGeofence,
} from '../../shared/geofence';
import {
  getSessionEffectiveEndHm,
  getSessionEffectiveEndMinutes,
  isInSessionToleranceWindow,
  normalizeToleranceMinutes,
  type SessionWindowState,
} from '../../shared/session-window';
import {
  createServerClockSync,
  getEstimatedServerEpochMs,
  type ServerClockSync,
} from '../../shared/server-clock';
import { StatusBadge } from '../StatusBadge';

interface TodayResponse {
  serverDate: string;
  serverTime: string;
  serverEpochMs?: number;
  serverWindowCheckedAt?: string;
  serverWindowState?: SessionWindowState | null;
  serverSessionWindowStates?: SessionWindowState[];
  serverMinutesUntilStart?: number;
  wajibGpsAbsensi?: boolean;
  karyawan: Karyawan;
  day: ResolvedDay;
}

export interface AttendanceSubmitResult {
  sessionId: number;
  title: string;
  message: string;
  updatedDay?: ResolvedDay;
  serverTime?: string;
  serverEpochMs?: number;
}

interface EmployeeAbsensiPageProps {
  user: AuthUser;
  onSessionSubmitted: (result: AttendanceSubmitResult) => void;
  onSessionFailed?: (message: string) => void;
  onDayUpdated?: (day: ResolvedDay, serverTime?: string, serverEpochMs?: number) => void;
}

function haversineClient(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function getWibHmsPartsFromEpoch(epochMs: number): { hm: string; secondsOfDay: number } {
  if (!Number.isFinite(epochMs)) return { hm: '--:--', secondsOfDay: 0 };
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(epochMs));
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const s = parts.find((p) => p.type === 'second')?.value ?? '00';
  return {
    hm: `${h}:${m}`,
    secondsOfDay: Number(h) * 3600 + Number(m) * 60 + Number(s),
  };
}

function getWibHmFromEpoch(epochMs: number): string {
  return getWibHmsPartsFromEpoch(epochMs).hm;
}

function parseHmToSeconds(hm: string): number | null {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(hm.trim());
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0);
}

function formatCountdownHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatDurationMinutes(diffMin: number): string {
  if (diffMin <= 0) return 'kurang dari 1 menit';
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours > 0 && mins > 0) return `${hours} jam ${mins} menit`;
  if (hours > 0) return `${hours} jam`;
  return `${mins} menit`;
}

function formatDistance(meters: number): string {
  return meters >= 1000
    ? `${(meters / 1000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} km`
    : `${Math.round(meters).toLocaleString('id-ID')} m`;
}

function isFreshServerWindowSnapshot(
  checkedAt: string | undefined,
  receivedAtPerformanceMs: number | null
): boolean {
  if (!checkedAt || receivedAtPerformanceMs === null) return false;
  const ageMs = performance.now() - receivedAtPerformanceMs;
  return ageMs >= 0 && ageMs <= 10000;
}

export function EmployeeAbsensiPage({
  user,
  onSessionSubmitted,
  onSessionFailed,
  onDayUpdated,
}: EmployeeAbsensiPageProps) {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [holidayFormOpen, setHolidayFormOpen] = useState(false);
  const [holidayAlasan, setHolidayAlasan] = useState('');
  const [holidayCatatan, setHolidayCatatan] = useState('');
  const [holidaySubmitting, setHolidaySubmitting] = useState(false);
  const [holidayError, setHolidayError] = useState<string | null>(null);
  const [cancellingHoliday, setCancellingHoliday] = useState(false);
  const serverClockSyncRef = useRef<ServerClockSync | null>(null);
  const serverWindowSyncPerfRef = useRef<number | null>(null);
  const todayRequestIdRef = useRef(0);
  const [serverFreshnessTick, setServerFreshnessTick] = useState(0);
  const [liveWibHm, setLiveWibHm] = useState('--:--');
  const [liveWibSecondsOfDay, setLiveWibSecondsOfDay] = useState<number | null>(null);

  // GPS & Live Address State
  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'loading' | 'ok' | 'error'>('idle');
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [resolvedAddress, setResolvedAddress] = useState<string | null>(null);
  const [addressLoading, setAddressLoading] = useState(false);
  const addressReqIdRef = useRef(0);
  const [locationPreview, setLocationPreview] = useState<LocationValidationPreview | null>(null);
  const [checkingLocation, setCheckingLocation] = useState(false);
  const locationCheckReqIdRef = useRef(0);

  const readCurrentGps = useCallback(
    () =>
      new Promise<{ lat: number; lng: number; accuracy: number }>((resolve, reject) => {
        const localTrustedHosts = ['localhost', '127.0.0.1', '::1'];
        const isTrustedLocalHost = localTrustedHosts.includes(window.location.hostname);
        if (!window.isSecureContext && !isTrustedLocalHost) {
          reject(
            new Error(
              'GPS dan kamera memerlukan koneksi HTTPS. Buka aplikasi melalui HTTPS untuk melakukan absensi.'
            )
          );
          return;
        }

        if (!navigator.geolocation) {
          reject(new Error('Browser tidak mendukung fitur lokasi GPS.'));
          return;
        }

        navigator.geolocation.getCurrentPosition(
          (pos) =>
            resolve({
              lat: Number(pos.coords.latitude.toFixed(6)),
              lng: Number(pos.coords.longitude.toFixed(6)),
              accuracy: Math.ceil(pos.coords.accuracy),
            }),
          (err) => {
            reject(
              new Error(
                err.code === 1
                  ? 'Izin lokasi ditolak. Aktifkan izin lokasi di browser Anda, lalu coba lagi.'
                  : 'Gagal membaca sinyal GPS. Pastikan lokasi perangkat aktif lalu coba lagi.'
              )
            );
          },
          { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
      }),
    []
  );

  // Camera & Photo State (Browser Camera ONLY)
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestIdRef = useRef(0);
  const activeFacingRef = useRef<'user' | 'environment'>('user');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const [cameraOrientation, setCameraOrientation] = useState<'portrait' | 'landscape'>(() =>
    typeof window !== 'undefined' && window.innerHeight > window.innerWidth ? 'portrait' : 'landscape'
  );
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [poseEval, setPoseEval] = useState<SelfiePoseEvaluation>({
    valid: false,
    status: 'loading',
    message: 'Menyiapkan pendeteksi posisi wajah...',
    detectorMode: 'mediapipe',
  });
  const [poseLocked, setPoseLocked] = useState(false);
  const poseValidStreakRef = useRef(0);
  const poseInvalidStreakRef = useRef(0);
  const poseLockedRef = useRef(false);
  const poseEvalRef = useRef<SelfiePoseEvaluation>(poseEval);

  // Activity & Submission State
  const [tipeAktivitas, setTipeAktivitas] = useState<'AKTIVITAS' | 'STANDBY'>('AKTIVITAS');
  const [deskripsiAktivitas, setDeskripsiAktivitas] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitMsg, setSubmitMsg] = useState<{ type: 'loading' | 'ok' | 'err'; text: string } | null>(null);

  const loadToday = useCallback(async (silent = false) => {
    const requestId = ++todayRequestIdRef.current;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const requestStartedAt = performance.now();
      const res = await apiFetch<TodayResponse>('/api/v1/attendance/today');
      const responseReceivedAt = performance.now();
      if (requestId !== todayRequestIdRef.current) return;
      setData(res);
      const estimatedServerSnapshotReceivedAt =
        requestStartedAt + (responseReceivedAt - requestStartedAt) / 2;
      serverWindowSyncPerfRef.current = res.serverWindowCheckedAt
        ? estimatedServerSnapshotReceivedAt
        : null;

      let serverEpochMs = res.serverEpochMs;
      let sync =
        typeof serverEpochMs === 'number'
          ? createServerClockSync(serverEpochMs, requestStartedAt, responseReceivedAt)
          : null;

      if (!sync) {
        const fallbackStartedAt = performance.now();
        const timeRes = await apiFetch<{ epochMs?: number }>('/api/v1/time');
        const fallbackReceivedAt = performance.now();
        if (requestId !== todayRequestIdRef.current) return;
        serverEpochMs = timeRes.epochMs;
        if (typeof serverEpochMs === 'number') {
          sync = createServerClockSync(serverEpochMs, fallbackStartedAt, fallbackReceivedAt);
        }
      }

      if (sync) {
        serverClockSyncRef.current = sync;
        const parts = getWibHmsPartsFromEpoch(getEstimatedServerEpochMs(sync, performance.now()));
        setLiveWibHm(parts.hm);
        setLiveWibSecondsOfDay(parts.secondsOfDay);
      } else if (res.serverTime) {
        setLiveWibHm(res.serverTime.slice(0, 5));
        setLiveWibSecondsOfDay(parseHmToSeconds(res.serverTime));
      }
    } catch (err) {
      if (requestId === todayRequestIdRef.current && !silent) {
        setError(err instanceof Error ? err.message : 'Gagal memuat status absensi.');
      }
    } finally {
      if (requestId === todayRequestIdRef.current && !silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadToday();

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadToday(true);
    };
    window.addEventListener('focus', refreshWhenVisible);
    window.addEventListener('pageshow', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    const refreshId = window.setInterval(() => void loadToday(true), 5000);
    return () => {
      window.clearInterval(refreshId);
      window.removeEventListener('focus', refreshWhenVisible);
      window.removeEventListener('pageshow', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadToday]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const sync = serverClockSyncRef.current;
      if (sync) {
        const parts = getWibHmsPartsFromEpoch(getEstimatedServerEpochMs(sync, performance.now()));
        setLiveWibHm(parts.hm);
        setLiveWibSecondsOfDay(parts.secondsOfDay);
      }
      setServerFreshnessTick((tick) => tick + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const stopCamera = useCallback(() => {
    cameraRequestIdRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setCameraLoading(false);
    setCameraActive(false);
    poseValidStreakRef.current = 0;
    poseInvalidStreakRef.current = 0;
    poseLockedRef.current = false;
    setPoseLocked(false);
    const resetPose: SelfiePoseEvaluation = {
      valid: false,
      status: 'loading',
      message: 'Menyiapkan pendeteksi posisi wajah...',
      detectorMode: 'mediapipe',
    };
    poseEvalRef.current = resetPose;
    setPoseEval(resetPose);
  }, []);

  useEffect(() => {
    if (!cameraActive) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;

    let active = true;
    const videoTrack = stream.getVideoTracks()[0];
    const markReady = () => {
      if (active) {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          setCameraOrientation(video.videoHeight > video.videoWidth ? 'portrait' : 'landscape');
        }
        setCameraReady(true);
        setCameraError(null);
      }
    };
    const handleTrackEnded = () => {
      if (active) {
        setCameraReady(false);
        setCameraError('Kamera terputus. Buka kembali kamera untuk mengambil foto.');
        setCameraActive(false);
      }
    };
    video.srcObject = stream;
    video.addEventListener('loadedmetadata', markReady);
    video.addEventListener('loadeddata', markReady);
    videoTrack?.addEventListener('ended', handleTrackEnded);

    video.play().catch(() => {
      if (active) {
        setCameraReady(false);
        setCameraError('Pratinjau kamera tidak dapat diputar. Tutup aplikasi kamera lain lalu coba lagi.');
      }
    });

    return () => {
      active = false;
      video.removeEventListener('loadedmetadata', markReady);
      video.removeEventListener('loadeddata', markReady);
      videoTrack?.removeEventListener('ended', handleTrackEnded);
      if (video.srcObject === stream) {
        video.pause();
        video.srcObject = null;
      }
    };
  }, [cameraActive]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  // Enforce front-camera selfie mode for Sesi 1 (Masuk Kantor)
  useEffect(() => {
    if (data && data.day.sessionsCompleted === 0 && facingMode !== 'user') {
      activeFacingRef.current = 'user';
      setFacingMode('user');
    }
  }, [data, facingMode]);

  // Real-time face-in-frame & frontal pose validation loop while front camera is active
  useEffect(() => {
    if (!cameraActive || !cameraReady || facingMode !== 'user') {
      poseValidStreakRef.current = 0;
      poseInvalidStreakRef.current = 0;
      poseLockedRef.current = false;
      setPoseLocked(false);
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    const loadingState: SelfiePoseEvaluation = {
      valid: false,
      status: 'loading',
      message: 'Menyiapkan pendeteksi posisi wajah...',
      detectorMode: 'mediapipe',
    };
    poseEvalRef.current = loadingState;
    setPoseEval(loadingState);

    const runLoop = async () => {
      await initSelfieFaceDetector();
      if (cancelled) return;

      const tick = async () => {
        if (cancelled) return;
        const video = videoRef.current;
        if (video && video.videoWidth > 0 && video.videoHeight > 0 && !video.paused) {
          const liveOrientation: 'portrait' | 'landscape' =
            video.videoHeight > video.videoWidth ? 'portrait' : 'landscape';
          const result = await evaluateSelfiePose(video, {
            mirrored: activeFacingRef.current === 'user',
            orientation: liveOrientation,
          });
          if (cancelled) return;

          if (result.valid) {
            poseValidStreakRef.current += 1;
            poseInvalidStreakRef.current = 0;
            poseEvalRef.current = result;
            setPoseEval(result);
            // Lock immediately on first valid frame so employees can capture effortlessly
            poseLockedRef.current = true;
            setPoseLocked(true);
          } else {
            poseValidStreakRef.current = 0;
            poseInvalidStreakRef.current += 1;
            const hardFailure =
              result.status === 'no_face' ||
              result.status === 'multiple_faces' ||
              result.status === 'too_dark' ||
              result.status === 'unclear';
            // Give 3 consecutive frames of grace for minor position shifts while already locked
            if (!poseLockedRef.current || hardFailure || poseInvalidStreakRef.current >= 3) {
              poseEvalRef.current = result;
              setPoseEval(result);
              poseLockedRef.current = false;
              setPoseLocked(false);
            }
          }
        }
        if (!cancelled) {
          timerId = window.setTimeout(() => {
            void tick();
          }, 220);
        }
      };

      void tick();
    };

    void runLoop();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [cameraActive, cameraReady, facingMode]);

  useEffect(() => {
    if (!data) return;
    const nextIndex = data.day.sessionsCompleted;
    const next = data.day.policySnapshot.sesiList[nextIndex];
    const snapshotFresh = isFreshServerWindowSnapshot(
      data.serverWindowCheckedAt,
      serverWindowSyncPerfRef.current
    );
    const windowState = data.serverSessionWindowStates?.[nextIndex] ?? 'INVALID';
    const hasOverride = Boolean(data.day.checkinOverride?.active);
    if (next && !snapshotFresh) {
      stopCamera();
      return;
    }
    if (next && windowState !== 'OPEN' && !hasOverride) {
      stopCamera();
      setPhotoDataUrl(null);
    }
  }, [data, stopCamera, serverFreshnessTick]);

  const fetchAddressPreview = useCallback(async (lat: number, lng: number) => {
    const reqId = ++addressReqIdRef.current;
    setAddressLoading(true);
    try {
      const res = await apiFetch<{ address: string | null }>(
        `/api/v1/location/reverse?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`
      );
      if (reqId === addressReqIdRef.current) {
        setResolvedAddress(res.address || null);
      }
    } catch {
      if (reqId === addressReqIdRef.current) {
        setResolvedAddress(null);
      }
    } finally {
      if (reqId === addressReqIdRef.current) {
        setAddressLoading(false);
      }
    }
  }, []);

  const checkServerLocation = useCallback(
    async (lat: number, lng: number, accuracy: number, urutanSesi?: number) => {
      const reqId = ++locationCheckReqIdRef.current;
      setCheckingLocation(true);
      try {
        const res = await apiFetch<LocationValidationPreview>('/api/v1/attendance/check-location', {
          method: 'POST',
          body: JSON.stringify({
            lat,
            lng,
            accuracyMeter: accuracy,
            urutanSesi,
          }),
        });
        if (reqId === locationCheckReqIdRef.current) {
          setLocationPreview(res);
        }
      } catch {
        if (reqId === locationCheckReqIdRef.current) {
          setLocationPreview(null);
        }
      } finally {
        if (reqId === locationCheckReqIdRef.current) {
          setCheckingLocation(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!coords || gpsStatus !== 'ok' || !data) return;
    const nextUrutan = data.day.sessionsCompleted + 1;
    void checkServerLocation(coords.lat, coords.lng, coords.accuracy, nextUrutan);
  }, [coords, gpsStatus, data?.day.sessionsCompleted, checkServerLocation]);

  const requestGps = useCallback(() => {
    stopCamera();
    setSubmitMsg(null);
    setGpsStatus('loading');
    setGpsError(null);
    setCoords(null);
    setResolvedAddress(null);
    setLocationPreview(null);

    readCurrentGps()
      .then((position) => {
        setCoords(position);
        setGpsStatus('ok');
        void loadToday(true);
        void fetchAddressPreview(position.lat, position.lng);
      })
      .catch((err) => {
        setCoords(null);
        setGpsStatus('error');
        setGpsError(err instanceof Error ? err.message : 'Gagal membaca lokasi GPS.');
      });
  }, [readCurrentGps, stopCamera, loadToday, fetchAddressPreview]);

  const startCamera = async (
    requestedFacing: 'user' | 'environment' = facingMode,
    isExplicitSwitch = false
  ) => {
    setCameraError(null);
    stopCamera();
    const requestId = ++cameraRequestIdRef.current;

    const next = data?.day.policySnapshot.sesiList[data.day.sessionsCompleted];
    const windowState = data?.serverWindowState ?? 'INVALID';
    const hasServerWindowSnapshot = isFreshServerWindowSnapshot(
      data?.serverWindowCheckedAt,
      serverWindowSyncPerfRef.current
    );
    const hasOverride = Boolean(hasServerWindowSnapshot && data?.day.checkinOverride?.active);
    if (!next || !hasServerWindowSnapshot || (windowState !== 'OPEN' && !hasOverride)) {
      const tolMin = normalizeToleranceMinutes(data?.day.policySnapshot.toleransiTerlambatMenit);
      const effEndHm = next ? getSessionEffectiveEndHm(next.jam_selesai, tolMin) : '--:--';
      const message = !next
        ? 'Tidak ada sesi absensi berikutnya.'
        : windowState === 'NOT_STARTED'
          ? `Sesi ${next.nama} baru dibuka pukul ${next.jam_mulai} WIB (waktu server ${data?.serverTime || '--:--'} WIB).`
          : windowState === 'EXPIRED'
            ? `Sesi ${next.nama} sudah berakhir pukul ${effEndHm} WIB${tolMin > 0 ? ` (jadwal ${next.jam_selesai} + toleransi ${tolMin} menit)` : ''}. Hubungi Admin bila perlu izin khusus.`
            : 'Menunggu sinkronisasi waktu server. Muat ulang halaman bila perlu.';
      setCameraError(message);
      void loadToday(true);
      return;
    }

    const gpsRequiredBySystem = data?.wajibGpsAbsensi !== false;
    if (gpsRequiredBySystem) {
      if (gpsStatus !== 'ok' || !coords) {
        setCameraError(gpsError || 'Deteksi lokasi GPS terlebih dahulu sebelum membuka kamera.');
        return;
      }
      if (checkingLocation) {
        setCameraError('Sedang memverifikasi lokasi dengan server. Tunggu sebentar lalu coba lagi.');
        return;
      }
      if (locationPreview && !locationPreview.allowed) {
        setCameraError(
          locationPreview.errorMessage ||
            'Lokasi Anda belum memenuhi ketentuan wilayah/geofence kantor untuk sesi ini.'
        );
        return;
      }
      if (!locationPreview) {
        const mustBeAtOffice = requiresOfficeGeofence(
          data?.day.policySnapshot.aturanLokasi,
          next.urutan
        );
        if (mustBeAtOffice && !isGpsAccuracyAcceptable(coords.accuracy)) {
          setCameraError(
            `Akurasi GPS ±${coords.accuracy}m melebihi batas ±${MAX_GPS_ACCURACY_METERS}m. Coba lagi di area lebih terbuka.`
          );
          return;
        }
      }
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Browser Anda tidak mendukung akses kamera langsung.');
      return;
    }

    const effectiveFacing: 'user' | 'environment' =
      next.urutan === 1 ? 'user' : requestedFacing;

    setCameraLoading(true);
    setCameraReady(false);
    try {
      const isPortraitViewport =
        typeof window !== 'undefined' && window.innerHeight > window.innerWidth;
      const videoConstraints: MediaTrackConstraints & { resizeMode?: ConstrainDOMString } = {
        facingMode: { ideal: effectiveFacing },
        width: { ideal: 1280 },
        height: { ideal: 960 },
        resizeMode: { ideal: 'none' },
      };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });

      if (requestId !== cameraRequestIdRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const videoTrack = stream.getVideoTracks()[0];
      const trackSettings = videoTrack?.getSettings();
      const actualFacing = trackSettings?.facingMode;
      if (isExplicitSwitch && actualFacing && actualFacing !== effectiveFacing) {
        stream.getTracks().forEach((track) => track.stop());
        setCameraError(
          effectiveFacing === 'environment'
            ? 'Kamera belakang tidak tersedia di perangkat ini. Gunakan kamera depan.'
            : 'Kamera depan tidak tersedia di perangkat ini. Gunakan kamera belakang.'
        );
        return;
      }

      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try {
          const capabilities = videoTrack.getCapabilities() as MediaTrackCapabilities & {
            zoom?: { min?: number; max?: number };
          };
          if (typeof capabilities.zoom?.min === 'number') {
            await videoTrack.applyConstraints({
              advanced: [{ zoom: capabilities.zoom.min } as MediaTrackConstraintSet],
            });
          }
        } catch {
          // Ignore when device/browser does not support programmatic zoom reset
        }
      }

      if (
        typeof trackSettings?.width === 'number' &&
        typeof trackSettings?.height === 'number' &&
        trackSettings.width > 0 &&
        trackSettings.height > 0
      ) {
        setCameraOrientation(trackSettings.height > trackSettings.width ? 'portrait' : 'landscape');
      } else {
        setCameraOrientation(isPortraitViewport ? 'portrait' : 'landscape');
      }

      const resolvedFacing: 'user' | 'environment' =
        next.urutan === 1
          ? 'user'
          : actualFacing === 'environment' || actualFacing === 'user'
            ? actualFacing
            : effectiveFacing;
      streamRef.current = stream;
      activeFacingRef.current = resolvedFacing;
      setFacingMode(resolvedFacing);
      setCameraActive(true);
    } catch (err) {
      if (requestId !== cameraRequestIdRef.current) return;
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        setCameraError('Izin kamera ditolak. Izinkan akses kamera di pengaturan browser.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError('Kamera tidak ditemukan pada perangkat ini.');
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setCameraError('Kamera sedang dipakai aplikasi lain. Tutup aplikasi tersebut lalu coba lagi.');
      } else {
        setCameraError('Kamera gagal dibuka. Periksa izin browser lalu coba lagi.');
      }
    } finally {
      if (requestId === cameraRequestIdRef.current) {
        setCameraLoading(false);
      }
    }
  };

  const toggleFacingMode = () => {
    if (data && data.day.sessionsCompleted === 0) {
      setCameraError('Sesi 1 (Masuk Kantor) wajib menggunakan kamera depan sesuai bingkai wajah.');
      return;
    }
    const nextMode = facingMode === 'user' ? 'environment' : 'user';
    setCameraError(null);
    if (cameraActive) {
      void startCamera(nextMode, true);
    } else {
      activeFacingRef.current = nextMode;
      setFacingMode(nextMode);
    }
  };

  const captureFromVideo = () => {
    const video = videoRef.current;
    if (
      !video ||
      !cameraReady ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      setCameraError('Kamera belum siap. Tunggu gambar tampil jelas lalu tekan Ambil Foto.');
      return;
    }

    const shouldMirror = activeFacingRef.current === 'user';
    if (shouldMirror && !poseLockedRef.current) {
      setCameraError(
        poseEvalRef.current.message ||
          'Posisikan wajah lurus di dalam bingkai panduan hingga indikator berwarna hijau.'
      );
      return;
    }

    try {
      // Resize to max 960px longest side (~75-130 KB JPEG) for fast hosted Beranda loading,
      // mirroring horizontally for front camera (Android & iPhone) without burned-in text watermark.
      const capturedPhoto = captureResizedVideoFrame(video, {
        mirror: shouldMirror,
        maxDimension: 960,
        quality: 0.78,
      });
      if (!capturedPhoto.startsWith('data:image/jpeg;base64,')) {
        setCameraError('Hasil foto tidak valid. Silakan ambil foto ulang.');
        return;
      }
      setPhotoDataUrl(capturedPhoto);
      stopCamera();
      setCameraError(null);
      setSubmitMsg(null);
    } catch {
      setCameraError('Foto gagal diproses. Silakan coba ambil foto kembali.');
    }
  };

  const retakePhoto = (requestedFacing: 'user' | 'environment' = facingMode) => {
    const enforcedFacing: 'user' | 'environment' =
      data && data.day.sessionsCompleted === 0 ? 'user' : requestedFacing;
    setPhotoDataUrl(null);
    setCameraError(null);
    setSubmitMsg(null);
    void startCamera(enforcedFacing);
  };

  const handleSubmitSession = async () => {
    if (!data || submitting) return;
    const nextUrutan = data.day.sessionsCompleted + 1;
    const nextSesiCfg = data.day.policySnapshot.sesiList[data.day.sessionsCompleted];

    const failSubmit = (message: string) => {
      setSubmitMsg({ type: 'err', text: message });
      onSessionFailed?.(message);
    };

    const requirePhoto = Boolean(
      nextSesiCfg &&
        (data.day.policySnapshot.wajibFotoSemuaSesi || nextSesiCfg.wajib_foto === 1)
    );
    const requireActivity = Boolean(
      nextSesiCfg &&
        nextUrutan >= 2 &&
        (data.day.policySnapshot.wajibAktivitasSesiLanjut || nextSesiCfg.wajib_aktivitas === 1)
    );
    if (requirePhoto && !photoDataUrl) {
      failSubmit('Ambil foto melalui kamera terlebih dahulu.');
      return;
    }
    if (requireActivity && !deskripsiAktivitas.trim()) {
      failSubmit('Isi keterangan aktivitas atau standby terlebih dahulu.');
      return;
    }

    const gpsRequiredBySystem = data.wajibGpsAbsensi !== false;
    setSubmitting(true);
    setSubmitMsg({
      type: 'loading',
      text: gpsRequiredBySystem
        ? 'Memverifikasi lokasi GPS terbaru...'
        : 'Menyiapkan pengiriman absensi...',
    });
    try {
      let freshCoords: { lat: number; lng: number; accuracy: number } | null = null;
      if (gpsRequiredBySystem) {
        setGpsStatus('loading');
        try {
          freshCoords = await readCurrentGps();
        } catch (gpsErr) {
          const message =
            gpsErr instanceof Error ? gpsErr.message : 'Gagal membaca lokasi GPS.';
          stopCamera();
          setCoords(null);
          setGpsStatus('error');
          setGpsError(message);
          failSubmit(message);
          return;
        }
        setCoords(freshCoords);
        setGpsStatus('ok');
        setGpsError(null);
        // Server endpoint /api/v1/attendance/session is the authoritative validator for region polygon & allowed offices.
      } else if (coords) {
        freshCoords = coords;
      }

      setSubmitMsg({
        type: 'loading',
        text: photoDataUrl
          ? 'Mengunggah foto dan menyimpan absensi...'
          : 'Menyimpan absensi ke server...',
      });
      const submitted = await apiFetch<{
        sessionId: number;
        day?: ResolvedDay;
        urutanSesi?: number;
        namaSesi?: string;
        waktuServer?: string;
        serverTime?: string;
        serverEpochMs?: number;
        statusKetepatan?: 'TEPAT_WAKTU' | 'TERLAMBAT';
        keterlambatanMenit?: number;
      }>('/api/v1/attendance/session', {
        method: 'POST',
        body: JSON.stringify({
          urutanSesi: nextUrutan,
          lat: freshCoords?.lat ?? null,
          lng: freshCoords?.lng ?? null,
          accuracyMeter: freshCoords?.accuracy ?? null,
          tipeAktivitas: nextUrutan === 1 ? 'CHECK_IN' : tipeAktivitas,
          deskripsiAktivitas: deskripsiAktivitas.trim(),
          fotoBase64: photoDataUrl,
          fotoSource: photoDataUrl ? 'BROWSER_CAMERA' : undefined,
        }),
      });

      const namaSesi = submitted.namaSesi || nextSesiCfg?.nama || `Sesi ${nextUrutan}`;
      const waktuHm = submitted.waktuServer
        ? submitted.waktuServer.slice(11, 16)
        : submitted.serverTime
          ? submitted.serverTime.slice(0, 5)
          : liveWibHm;
      const ketepatanLabel =
        submitted.statusKetepatan === 'TERLAMBAT' && (submitted.keterlambatanMenit ?? 0) > 0
          ? `Terlambat ${submitted.keterlambatanMenit} menit`
          : 'Tepat waktu';
      const successTitle = `Absensi ${namaSesi} Berhasil!`;
      const successMessage = `Tercatat pukul ${waktuHm} WIB (${ketepatanLabel}). Kehadiran Anda sudah tampil di Beranda.`;

      stopCamera();
      setPhotoDataUrl(null);
      setDeskripsiAktivitas('');
      setSubmitMsg(null);
      onSessionSubmitted({
        sessionId: submitted.sessionId,
        title: successTitle,
        message: successMessage,
        updatedDay: submitted.day,
        serverTime: submitted.serverTime,
        serverEpochMs: submitted.serverEpochMs,
      });
    } catch (err) {
      const errorMessage =
        err instanceof Error ? err.message : 'Gagal mengirim absensi sesi. Silakan coba lagi.';
      failSubmit(errorMessage);
      void loadToday(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartHolidayWork = async (e: FormEvent) => {
    e.preventDefault();
    if (holidaySubmitting) return;
    setHolidayError(null);
    const trimmedAlasan = holidayAlasan.trim();
    if (trimmedAlasan.length < 5) {
      setHolidayError('Tuliskan alasan atau nama pekerjaan urgent minimal 5 karakter.');
      return;
    }
    setHolidaySubmitting(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        requestId: number;
        day: ResolvedDay;
        serverTime?: string;
        serverEpochMs?: number;
      }>('/api/v1/attendance/holiday-work/start', {
        method: 'POST',
        body: JSON.stringify({
          alasan: trimmedAlasan,
          catatan: holidayCatatan.trim(),
        }),
      });
      setHolidayFormOpen(false);
      setHolidayAlasan('');
      setHolidayCatatan('');
      onDayUpdated?.(res.day, res.serverTime, res.serverEpochMs);
      await loadToday(true);
    } catch (err) {
      setHolidayError(
        err instanceof Error ? err.message : 'Gagal mengaktifkan mode kerja darurat hari libur.'
      );
    } finally {
      setHolidaySubmitting(false);
    }
  };

  const handleCancelHolidayWork = async (requestId: number) => {
    if (cancellingHoliday) return;
    setHolidayError(null);
    setCancellingHoliday(true);
    try {
      await apiFetch(`/api/v1/requests/${requestId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ alasan: 'Dibatalkan oleh karyawan sebelum melakukan check-in' }),
      });
      await loadToday(true);
      const latest = await apiFetch<TodayResponse>('/api/v1/attendance/today');
      onDayUpdated?.(latest.day, latest.serverTime, latest.serverEpochMs);
    } catch (err) {
      setHolidayError(
        err instanceof Error ? err.message : 'Gagal membatalkan mode kerja darurat.'
      );
    } finally {
      setCancellingHoliday(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-28 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl animate-pulse" />
        <div className="h-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 text-center">
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          {error || 'Data absensi tidak tersedia'}
        </p>
        <button
          type="button"
          onClick={() => void loadToday()}
          className="mt-3 min-h-[40px] px-4 py-2 text-xs font-semibold bg-brand-600 hover:bg-brand-700 text-white rounded-xl"
        >
          Muat Ulang
        </button>
      </div>
    );
  }

  const { day } = data;
  const nextSessionIndex = day.sessionsCompleted;
  const nextSesi = day.policySnapshot.sesiList[nextSessionIndex];
  const allSessionsDone = day.sessionsCompleted >= day.policySnapshot.jumlahSesi;
  const serverWindowFresh = isFreshServerWindowSnapshot(
    data.serverWindowCheckedAt,
    serverWindowSyncPerfRef.current
  );
  const nextWindowState: SessionWindowState = serverWindowFresh
    ? data.serverWindowState ?? 'INVALID'
    : 'INVALID';
  const hasServerWindowSnapshot = serverWindowFresh;
  const hasActiveCheckinOverride = Boolean(hasServerWindowSnapshot && day.checkinOverride?.active);
  const nextSessionExpired =
    hasServerWindowSnapshot && nextWindowState === 'EXPIRED' && !hasActiveCheckinOverride;
  const nextSessionStarted =
    hasServerWindowSnapshot && (nextWindowState === 'OPEN' || hasActiveCheckinOverride);
  const minutesUntilStart = data.serverMinutesUntilStart ?? 0;

  const photoRequired = Boolean(
    nextSesi && (day.policySnapshot.wajibFotoSemuaSesi || nextSesi.wajib_foto === 1)
  );
  const activityRequired = Boolean(
    nextSesi &&
      nextSesi.urutan >= 2 &&
      (day.policySnapshot.wajibAktivitasSesiLanjut || nextSesi.wajib_aktivitas === 1)
  );

  const gpsRequiredBySystem = data.wajibGpsAbsensi !== false;
  const distanceMeters = coords
    ? haversineClient(coords.lat, coords.lng, user.kantor_lat, user.kantor_lng)
    : null;
  const sessionRequiresOffice =
    gpsRequiredBySystem &&
    (nextSesi
      ? requiresOfficeGeofence(day.policySnapshot.aturanLokasi, nextSesi.urutan)
      : true);
  const gpsAccuracyOk = coords !== null && isGpsAccuracyAcceptable(coords.accuracy);
  const verifiedWithinRadius =
    distanceMeters !== null &&
    coords !== null &&
    isWithinVerifiedGeofence(distanceMeters, coords.accuracy, user.kantor_radius);
  const isOutOfRegionExempt =
    locationPreview?.statusWilayah === 'DI_LUAR_WILAYAH' &&
    Boolean(locationPreview?.geofenceExempted);
  const canCheckInByLocation =
    !gpsRequiredBySystem ||
    (gpsStatus === 'ok' &&
      coords !== null &&
      (!sessionRequiresOffice ||
        (locationPreview
          ? locationPreview.allowed
          : !checkingLocation && gpsAccuracyOk && verifiedWithinRadius)));

  const step1Done = canCheckInByLocation;
  const step2Done = !photoRequired || Boolean(photoDataUrl);
  const step3Done = !activityRequired || Boolean(deskripsiAktivitas.trim());
  const canSubmitAttendance =
    !submitting && nextSessionStarted && step1Done && step2Done && step3Done;

  const progressPercent = Math.min(
    100,
    Math.round((day.sessionsCompleted / Math.max(1, day.policySnapshot.jumlahSesi)) * 100)
  );

  // Live server-synced countdown for open or upcoming session (including configured tolerance window)
  const toleransiMenit = normalizeToleranceMinutes(day.policySnapshot.toleransiTerlambatMenit);
  const sessionStartSec = nextSesi ? parseHmToSeconds(nextSesi.jam_mulai) : null;
  const sessionEffectiveEndMin = nextSesi
    ? getSessionEffectiveEndMinutes(nextSesi.jam_selesai, toleransiMenit)
    : null;
  const sessionEffectiveEndHm = nextSesi
    ? getSessionEffectiveEndHm(nextSesi.jam_selesai, toleransiMenit)
    : '';
  const sessionEndSec =
    sessionEffectiveEndMin !== null ? Math.min(86399, sessionEffectiveEndMin * 60 + 59) : null;
  const overrideEndSec =
    hasActiveCheckinOverride && day.checkinOverride?.berlakuSampai
      ? parseHmToSeconds(day.checkinOverride.berlakuSampai.slice(11, 19))
      : null;
  const effectiveEndSec = hasActiveCheckinOverride && overrideEndSec !== null ? overrideEndSec : sessionEndSec;

  const liveWibMinutesOfDay =
    liveWibSecondsOfDay !== null ? Math.floor(liveWibSecondsOfDay / 60) : null;
  const isInToleranceWindow = Boolean(
    nextSesi &&
      nextSessionStarted &&
      !hasActiveCheckinOverride &&
      liveWibMinutesOfDay !== null &&
      isInSessionToleranceWindow(
        liveWibMinutesOfDay,
        nextSesi.jam_mulai,
        nextSesi.jam_selesai,
        toleransiMenit
      )
  );

  const secondsUntilOpen =
    liveWibSecondsOfDay !== null && sessionStartSec !== null && nextWindowState === 'NOT_STARTED'
      ? Math.max(0, sessionStartSec - liveWibSecondsOfDay)
      : null;
  const secondsUntilClose =
    liveWibSecondsOfDay !== null && effectiveEndSec !== null && nextSessionStarted
      ? Math.max(0, effectiveEndSec - liveWibSecondsOfDay)
      : null;
  const isClosingSoon = secondsUntilClose !== null && secondsUntilClose > 0 && secondsUntilClose <= 900;

  const isPotentiallyLate = Boolean(
    nextSesi &&
      nextWindowState === 'EXPIRED' &&
      hasActiveCheckinOverride
  );

  const totalSessionsToday = data?.day.policySnapshot.sesiList.length ?? 0;
  const isFinalSession = Boolean(
    nextSesi && totalSessionsToday > 1 && nextSesi.urutan === totalSessionsToday
  );

  const quickContextTags =
    nextSesi?.urutan === 1
      ? isPotentiallyLate
        ? [
            'Hadir',
            'Kendala Perjalanan',
            'Hujan / Macet',
            'Tugas Lapangan Pagi',
            'Koordinasi Klien',
            'Kendala Kendaraan',
            'Kendala Perangkat',
            'Keperluan Mendesak',
          ]
        : [
            'Hadir',
            'Masuk Kantor',
            'Siap Bertugas',
            'Briefing Pagi',
            'Persiapan Lapangan',
            'Standby Kantor',
            'Standby NOC',
            'Cek Perangkat',
            'Tugas Lapangan',
            'Koordinasi Tim',
          ]
      : isFinalSession
        ? [
            'Pulang Kerja',
            'Selesai Tugas',
            'Hadir',
            'Pekerjaan Selesai',
            'Serah Terima Shift',
            'Laporan Harian Selesai',
            'Kembali ke Kantor',
            'Standby Selesai',
            'Koordinasi Tim',
          ]
        : tipeAktivitas === 'STANDBY'
          ? [
              'Hadir',
              'Standby Kantor',
              'Standby NOC',
              'Standby Lapangan',
              'Standby Monitoring',
              'Siaga Gangguan',
              'Menunggu Tiket',
              'Koordinasi Tim',
            ]
          : !sessionRequiresOffice
            ? [
                'Hadir',
                'Instalasi Fiber',
                'Maintenance Jaringan',
                'Perbaikan Gangguan',
                'Survey Lokasi',
                'Kunjungan Klien',
                'Penarikan Kabel',
                'Standby Lapangan',
                'Standby Monitoring NOC',
                'Koordinasi Tim',
                'Standby Kantor',
              ]
            : [
                'Hadir',
                'Aktivitas Operasional',
                'Monitoring Jaringan',
                'Penanganan Tiket',
                'Administrasi & Laporan',
                'Koordinasi Tim',
                'Koordinasi Klien',
                'Standby Kantor',
                'Standby NOC',
                'Persiapan Lapangan',
              ];

  const applyQuickTag = (tag: string) => {
    setDeskripsiAktivitas((prev) => {
      const trimmed = prev.trim();
      const prefix = `[${tag}]`;
      if (trimmed === prefix) return '';
      if (trimmed.startsWith(prefix)) return prev;
      const cleaned = trimmed.replace(/^\[[^\]]+\]\s*/, '');
      return cleaned ? `${prefix} ${cleaned}` : `${prefix} `;
    });
    if (submitMsg?.type === 'err') setSubmitMsg(null);
  };

  return (
    <div className="space-y-5">
      {/* Compact Crimson Summary Banner */}
      <div className="bg-gradient-to-br from-[#c0392b] via-[#a93226] to-[#7b241c] text-white rounded-2xl p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium text-white/80 truncate">
              {user.kantor_nama} · {user.bidang_nama}
            </p>
            <h1 className="font-display text-lg sm:text-xl font-bold mt-0.5 tracking-tight">
              {day.dayLabel}
            </h1>
            <p className="text-xs text-white/80 mt-0.5">
              {day.policySnapshot.policyId !== null && day.policySnapshot.jumlahSesi > 0
                ? `${day.policySnapshot.policyName} · Min. ${day.policySnapshot.minSesiHadir} dari ${day.policySnapshot.jumlahSesi} sesi`
                : day.upcomingPolicy
                  ? `Kebijakan "${day.upcomingPolicy.policyName}" mulai berlaku ${day.upcomingPolicy.berlakuMulai}`
                  : 'Belum ada kebijakan sesi aktif hari ini'}
            </p>
          </div>
          <div className="flex items-center sm:flex-col sm:items-end justify-between gap-2 shrink-0">
            <StatusBadge status={day.operationalStatus} size="md" />
            <span className="font-mono text-xs text-white/90 tabular-nums">
              {day.policySnapshot.policyId !== null && day.policySnapshot.jumlahSesi > 0
                ? `${liveWibHm} WIB · ${day.sessionsCompleted}/${day.policySnapshot.jumlahSesi} Sesi`
                : `${liveWibHm} WIB · Belum Berlaku`}
            </span>
          </div>
        </div>
        {day.mustCheckIn && (
          <div className="mt-3.5 h-1.5 w-full rounded-full bg-black/20 overflow-hidden">
            <div
              className="h-full rounded-full bg-white transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        )}
      </div>

      {/* Scheduled Policy Not Yet Effective Notice (No Active Policy Today) */}
      {day.dayType === 'HARI_KERJA' && !day.mustCheckIn && day.policySnapshot.policyId === null && (
        <div className="bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/80 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-200 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div className="min-w-0 space-y-1">
              <h2 className="font-display text-base font-bold text-amber-950 dark:text-amber-100">
                {day.upcomingPolicy
                  ? 'Kebijakan Sesi Belum Berlaku — Tidak Perlu Absensi Hari Ini'
                  : 'Belum Ada Kebijakan Sesi Aktif'}
              </h2>
              <p className="text-xs sm:text-sm text-amber-900 dark:text-amber-200 leading-relaxed">
                {day.upcomingPolicy
                  ? `Jadwal absensi "${day.upcomingPolicy.policyName}" baru mulai berlaku pada tanggal ${day.upcomingPolicy.berlakuMulai}. Sebelum tanggal tersebut, sesi absensi tidak ditampilkan dan hari ini tidak dihitung Tidak Hadir.`
                  : 'Saat ini belum ada kebijakan sesi absensi yang berlaku untuk akun Anda. Hubungi Admin Operasional bila diperlukan.'}
              </p>
            </div>
          </div>

          {day.upcomingPolicy && (
            <div className="bg-white/90 dark:bg-slate-900/80 border border-amber-200/80 dark:border-amber-800/60 rounded-xl p-3.5 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-bold text-slate-900 dark:text-slate-100">
                  Pratinjau Jadwal Mendatang · {day.upcomingPolicy.policyName}
                </p>
                <span className="font-mono font-semibold text-amber-800 dark:text-amber-300">
                  Mulai {day.upcomingPolicy.berlakuMulai}
                </span>
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                Target minimal hadir:{' '}
                <strong className="font-mono text-slate-900 dark:text-slate-100">
                  {day.upcomingPolicy.minSesiHadir} dari {day.upcomingPolicy.jumlahSesi} sesi
                </strong>
              </p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {day.upcomingPolicy.sesiList.map((s) => (
                  <div key={s.urutan} className="py-1.5 flex items-center justify-between gap-2">
                    <span className="text-slate-700 dark:text-slate-300">{s.nama}</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 shrink-0">
                      {s.jam_mulai}–{s.jam_selesai} WIB
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Info Banner When Today Uses Active Policy & Newer Scheduled Policy Will Start Soon */}
      {day.mustCheckIn && day.upcomingPolicy && day.upcomingPolicy.policyId !== day.policySnapshot.policyId && (
        <div className="bg-sky-50 dark:bg-sky-950/35 border border-sky-200 dark:border-sky-800/70 rounded-xl px-4 py-3 flex items-start gap-2.5 text-xs text-sky-900 dark:text-sky-200">
          <Clock className="w-4 h-4 text-sky-700 dark:text-sky-400 shrink-0 mt-0.5" />
          <span>
            Jadwal baru <strong>{day.upcomingPolicy.policyName}</strong> ({day.upcomingPolicy.jumlahSesi} sesi) dijadwalkan mulai berlaku pada{' '}
            <strong className="font-mono">{day.upcomingPolicy.berlakuMulai}</strong>. Hari ini masih mengikuti kebijakan aktif{' '}
            <strong>{day.policySnapshot.policyName}</strong>.
          </span>
        </div>
      )}

      {/* Special Day Notices */}
      {day.dayType === 'HARI_LIBUR' && day.holidayEmergencyRequest?.status === 'PENDING' && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-200 flex items-center justify-center shrink-0">
                <Briefcase className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-sm sm:text-base font-bold text-amber-950 dark:text-amber-100">
                    Kerja Hari Libur — Menunggu Verifikasi Admin
                  </h2>
                  <StatusBadge status="PENDING" />
                </div>
                <p className="text-xs sm:text-sm text-amber-900 dark:text-amber-200">
                  <strong>Pekerjaan Urgent:</strong> {day.holidayEmergencyRequest.alasan}
                  {day.holidayEmergencyRequest.catatan ? ` · ${day.holidayEmergencyRequest.catatan}` : ''}
                </p>
                <p className="text-xs text-amber-800/90 dark:text-amber-300/90 leading-relaxed">
                  Bukti foto kamera langsung, GPS, dan jam WIB server langsung dicatat sekarang (00:00–23:59 WIB, lokasi fleksibel). Minimal <strong>1x absen (Mulai Kerja)</strong> sudah sah; Sesi 2 bersifat opsional. Status kehadiran &amp; Hak Off Pengganti akan aktif setelah diverifikasi Admin Operasional.
                </p>
              </div>
            </div>
            {day.sessionsCompleted === 0 && (
              <button
                type="button"
                disabled={cancellingHoliday}
                onClick={() => void handleCancelHolidayWork(day.holidayEmergencyRequest!.id)}
                className="min-h-[38px] px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white/80 dark:bg-slate-900/70 hover:bg-white text-xs font-semibold text-amber-900 dark:text-amber-200 inline-flex items-center justify-center gap-1.5 shrink-0 self-start disabled:opacity-60"
              >
                <XCircle className="w-3.5 h-3.5" />
                {cancellingHoliday ? 'Membatalkan...' : 'Batalkan Mode Darurat'}
              </button>
            )}
          </div>
          {holidayError && (
            <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-800 rounded-lg px-3 py-2">
              {holidayError}
            </p>
          )}
        </div>
      )}

      {day.dayType === 'HARI_LIBUR' && day.holidayEmergencyRequest?.status !== 'PENDING' && (
        <div className="bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800/70 rounded-2xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3.5">
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-sky-100 dark:bg-sky-900/70 text-sky-700 dark:text-sky-200 flex items-center justify-center shrink-0">
                <CalendarOff className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-base font-bold text-sky-950 dark:text-sky-100">
                  Hari Libur — Tidak Perlu Absensi
                </h2>
                <p className="text-xs sm:text-sm text-sky-900 dark:text-sky-200 mt-1">
                  {day.holidayInfo
                    ? `${day.holidayInfo.nama}. ${day.holidayInfo.keterangan}`
                    : 'Hari ini adalah hari libur sesuai kalender kantor Anda.'}
                </p>
                <p className="text-xs text-sky-800 dark:text-sky-300 mt-1.5 font-medium">
                  Payroll: {day.payrollStatus === 'DIHITUNG_MASUK' ? 'Dihitung Masuk' : 'Hari Libur Reguler'}
                </p>
              </div>
            </div>

            {day.canStartHolidayWork && !holidayFormOpen && (
              <button
                type="button"
                onClick={() => {
                  setHolidayError(null);
                  setHolidayFormOpen(true);
                }}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-2 shrink-0 shadow-xs transition-colors"
              >
                <Briefcase className="w-4 h-4" />
                Masuk Kerja Darurat / Hari Libur
              </button>
            )}
          </div>

          {day.holidayEmergencyRequest?.status === 'REJECTED' && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-900 dark:text-red-200 space-y-1">
              <p className="font-bold">Pengajuan Kerja Hari Libur Ditolak Admin</p>
              <p>
                <strong>Alasan pengajuan:</strong> {day.holidayEmergencyRequest.alasan}
              </p>
              {day.holidayEmergencyRequest.alasan_keputusan && (
                <p>
                  <strong>Keterangan Admin:</strong> {day.holidayEmergencyRequest.alasan_keputusan}
                </p>
              )}
            </div>
          )}

          {day.canStartHolidayWork && holidayFormOpen && (
            <form
              onSubmit={handleStartHolidayWork}
              className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/80 rounded-xl p-4 space-y-3"
            >
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                  Aktifkan Absensi Kerja Darurat Hari Libur
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Anda dapat langsung merekam foto kamera &amp; GPS sekarang tanpa menunggu Admin. Pengajuan akan masuk ke antrean verifikasi Admin Operasional.
                </p>
              </div>

              {holidayError && (
                <div className="p-2.5 rounded-lg bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-800 text-xs text-red-800 dark:text-red-200">
                  {holidayError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Alasan / Nama Pekerjaan Urgent <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  minLength={5}
                  maxLength={300}
                  value={holidayAlasan}
                  onChange={(e) => setHolidayAlasan(e.target.value)}
                  placeholder="Mis. Perbaikan kabel FO putus area Barat / gangguan server"
                  className="w-full min-h-[42px] px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Catatan Tambahan (Opsional)
                </label>
                <input
                  type="text"
                  maxLength={500}
                  value={holidayCatatan}
                  onChange={(e) => setHolidayCatatan(e.target.value)}
                  placeholder="Mis. koordinasi dengan teknisi NOC / lokasi pelanggan"
                  className="w-full min-h-[42px] px-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>

              <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={holidaySubmitting}
                  onClick={() => {
                    setHolidayFormOpen(false);
                    setHolidayError(null);
                  }}
                  className="min-h-[40px] px-4 text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={holidaySubmitting}
                  className="min-h-[40px] px-4 text-xs font-semibold bg-amber-600 hover:bg-amber-700 text-white rounded-lg inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {holidaySubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Mengaktifkan...
                    </>
                  ) : (
                    <>
                      <Camera className="w-3.5 h-3.5" />
                      Aktifkan &amp; Buka Absensi Sekarang
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {day.dayType === 'OFF_PENGGANTI' && day.offPenggantiInfo && (
        <div className="bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 rounded-2xl p-4 sm:p-5 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 flex items-center justify-center shrink-0">
            <FileCheck2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-indigo-950 dark:text-indigo-100">
              Off Pengganti — Tidak Perlu Absensi
            </h2>
            <p className="text-xs sm:text-sm text-indigo-900 dark:text-indigo-200 mt-1">
              Menggunakan hak Off Pengganti dari <strong>{day.offPenggantiInfo.namaProject}</strong> (
              <span className="font-mono">{day.offPenggantiInfo.tanggalKerjaSumber}</span>).
            </p>
          </div>
        </div>
      )}

      {day.pengajuanInfo && day.dayType !== 'OFF_PENGGANTI' && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-4 sm:p-5 flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-200 flex items-center justify-center shrink-0">
            <CalendarOff className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-amber-950 dark:text-amber-100">
              Pengajuan {day.pengajuanInfo.jenis} Disetujui
            </h2>
            <p className="text-xs sm:text-sm text-amber-900 dark:text-amber-200 mt-1">
              Tanggal <span className="font-mono">{day.pengajuanInfo.tanggal_mulai}</span> s/d{' '}
              <span className="font-mono">{day.pengajuanInfo.tanggal_akhir}</span> — {day.pengajuanInfo.alasan}.
            </p>
          </div>
        </div>
      )}

      {day.dayType === 'KERJA_KHUSUS' && day.kerjaKhususInfo && (
        <div className="bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 rounded-2xl p-4 flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/70 text-amber-700 dark:text-amber-200 flex items-center justify-center shrink-0">
            <Briefcase className="w-4 h-4" />
          </div>
          <div className="text-xs">
            <p className="font-bold text-amber-950 dark:text-amber-100">
              Kerja Khusus · {day.kerjaKhususInfo.nama_project}
            </p>
            <p className="text-amber-900 dark:text-amber-200 mt-0.5">
              Target {day.kerjaKhususInfo.min_sesi_hadir} dari {day.kerjaKhususInfo.jumlah_sesi} sesi
              {day.kerjaKhususInfo.berhak_off_pengganti ? ' · Berhak Off Pengganti' : ''}
            </p>
          </div>
        </div>
      )}

      {/* Main Attendance Grid: Active Check-in Card FIRST, Session Schedule Beside/Below */}
      {day.mustCheckIn && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Primary Action Card (Top on Mobile, Left 7 cols on Desktop) */}
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-[0_1px_3px_rgba(15,23,42,0.05)]">
            {submitMsg && (
              <div
                role={submitMsg.type === 'err' ? 'alert' : 'status'}
                aria-live="polite"
                className={`mb-4 flex items-start gap-2.5 p-3.5 rounded-xl border text-xs font-medium ${
                  submitMsg.type === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : submitMsg.type === 'loading'
                      ? 'bg-brand-50 dark:bg-brand-950/50 border-brand-200 dark:border-brand-700 text-brand-700 dark:text-brand-200'
                      : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-800 dark:text-red-200'
                }`}
              >
                {submitMsg.type === 'loading' ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin mt-0.5" />
                ) : submitMsg.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{submitMsg.text}</span>
              </div>
            )}

            {allSessionsDone ? (
              <div className="py-10 text-center space-y-2.5">
                <div className="w-14 h-14 rounded-full bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-7 h-7" />
                </div>
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                  Semua Sesi Hari Ini Selesai
                </h2>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  Anda telah menyelesaikan {day.sessionsCompleted} dari {day.policySnapshot.jumlahSesi} sesi. Kehadiran hari ini tercatat <strong>HADIR</strong>.
                </p>
              </div>
            ) : (
              nextSesi && (
                <div className="space-y-5">
                  {/* Active Session Header */}
                  <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-100 dark:border-slate-800">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-brand-600 dark:text-brand-400">
                          Sesi {nextSesi.urutan} dari {day.policySnapshot.jumlahSesi}
                        </span>
                        {nextSessionStarted ? (
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                              isInToleranceWindow
                                ? 'text-amber-700 dark:text-amber-400'
                                : 'text-emerald-700 dark:text-emerald-400'
                            }`}
                          >
                            ·{' '}
                            {hasActiveCheckinOverride
                              ? 'Izin Admin Aktif'
                              : isInToleranceWindow
                                ? `Masa Toleransi (+${toleransiMenit}m)`
                                : 'Dibuka'}
                          </span>
                        ) : nextSessionExpired ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-600 dark:text-red-400">
                            · Waktu Berakhir
                          </span>
                        ) : nextWindowState === 'NOT_STARTED' ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                            · Buka {nextSesi.jam_mulai} WIB
                          </span>
                        ) : null}
                      </div>
                      <h2 className="font-display text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100 mt-0.5">
                        {nextSesi.nama}
                      </h2>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="font-mono text-xs font-bold tabular-nums text-slate-800 dark:text-slate-100">
                        {nextSesi.jam_mulai}–{nextSesi.jam_selesai}
                      </p>
                      {toleransiMenit > 0 && (
                        <p className="font-mono text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                          Toleransi s/d {sessionEffectiveEndHm} WIB
                        </p>
                      )}
                      {secondsUntilClose !== null ? (
                        <p
                          className={`mt-0.5 inline-flex items-center gap-1 font-mono text-[11px] font-bold tabular-nums px-2 py-0.5 rounded-md ${
                            isClosingSoon
                              ? 'bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800 animate-pulse'
                              : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          Sisa {formatCountdownHms(secondsUntilClose)}
                        </p>
                      ) : (
                        <p className="text-[10px] text-slate-400">WIB</p>
                      )}
                    </div>
                  </div>

                  {/* Session Gate Banners (concise & clear) */}
                  {hasActiveCheckinOverride && (
                    <div className="p-3.5 rounded-xl bg-brand-50 dark:bg-brand-950/40 border border-brand-200 dark:border-brand-800 flex items-start gap-2.5 text-xs">
                      <CheckCircle2 className="w-4 h-4 text-brand-600 dark:text-brand-400 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <p className="font-bold text-brand-950 dark:text-brand-100">
                          Izin Check-in Khusus Aktif sampai {day.checkinOverride?.berlakuSampai.slice(11, 16)} WIB
                        </p>
                        <p className="text-brand-800 dark:text-brand-200">
                          Dibuka oleh {day.checkinOverride?.adminNama}: {day.checkinOverride?.alasan}
                        </p>
                      </div>
                    </div>
                  )}

                  {!hasActiveCheckinOverride && isInToleranceWindow && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-start gap-2.5 text-xs">
                      <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-amber-950 dark:text-amber-100">
                          Masa Toleransi Aktif hingga {sessionEffectiveEndHm} WIB (+{toleransiMenit} menit)
                        </p>
                        <p className="text-amber-800 dark:text-amber-200 mt-0.5">
                          Jadwal utama sesi berakhir pukul {nextSesi.jam_selesai} WIB. Anda masih dapat absen dalam rentang toleransi hingga {sessionEffectiveEndHm} WIB.
                        </p>
                      </div>
                    </div>
                  )}

                  {!hasActiveCheckinOverride && nextSessionExpired && (
                    <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 flex items-start gap-2.5 text-xs">
                      <Lock className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-red-950 dark:text-red-100">
                          Waktu sesi berakhir pukul {sessionEffectiveEndHm} WIB
                        </p>
                        <p className="text-red-800 dark:text-red-200 mt-0.5">
                          {toleransiMenit > 0
                            ? `Jadwal sesi (${nextSesi.jam_selesai} WIB) + toleransi ${toleransiMenit} menit telah berakhir. Hubungi Admin bila membutuhkan akses check-in khusus.`
                            : 'Hubungi Admin bila membutuhkan akses check-in khusus.'}
                        </p>
                      </div>
                    </div>
                  )}

                  {!hasActiveCheckinOverride && !nextSessionExpired && !serverWindowFresh && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center justify-between gap-3 text-xs">
                      <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200">
                        <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
                        <span>Menyinkronkan waktu server...</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadToday(true)}
                        className="font-semibold text-amber-800 dark:text-amber-300 underline shrink-0"
                      >
                        Muat ulang
                      </button>
                    </div>
                  )}

                  {!hasActiveCheckinOverride && serverWindowFresh && nextWindowState === 'NOT_STARTED' && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-start justify-between gap-3 text-xs">
                      <div className="flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold text-amber-950 dark:text-amber-100">
                            Sesi dibuka pukul {nextSesi.jam_mulai} WIB
                          </p>
                          <p className="text-amber-800 dark:text-amber-200 mt-0.5">
                            Tersisa {formatDurationMinutes(minutesUntilStart)} lagi (waktu server {data.serverTime} WIB).
                          </p>
                        </div>
                      </div>
                      {secondsUntilOpen !== null && (
                        <span className="font-mono text-xs font-bold tabular-nums px-2.5 py-1 rounded-lg bg-amber-100 dark:bg-amber-900/60 text-amber-950 dark:text-amber-100 shrink-0">
                          {formatCountdownHms(secondsUntilOpen)}
                        </span>
                      )}
                    </div>
                  )}

                  {day.holidayEmergencyRequest?.status === 'PENDING' && day.sessionsCompleted >= 1 && (
                    <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-start gap-2.5 text-xs text-emerald-900 dark:text-emerald-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      <p>
                        <strong>Sesi 1 (Mulai Kerja Darurat) sudah tercatat sebagai bukti sah.</strong> Sesi 2 di bawah bersifat opsional jika Anda ingin mencatat waktu selesai pekerjaan.
                      </p>
                    </div>
                  )}

                  {/* STEP 1: LOKASI GPS & ALAMAT */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                            step1Done
                              ? 'bg-emerald-600 text-white'
                              : 'bg-brand-600 text-white'
                          }`}
                        >
                          {step1Done ? <Check className="w-3.5 h-3.5" /> : '1'}
                        </span>
                        <div>
                          <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                            Deteksi Lokasi GPS {!gpsRequiredBySystem && '(Opsional)'}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {!gpsRequiredBySystem
                              ? 'Validasi GPS & geofence sedang dinonaktifkan di Pengaturan Sistem'
                              : isOutOfRegionExempt
                                ? `Di luar wilayah penempatan (${locationPreview?.wilayahPenempatanNama || 'wilayah utama'}) · Geofence kantor dibebaskan otomatis`
                                : sessionRequiresOffice
                                  ? user.wilayah_penempatan_nama
                                    ? `Wilayah ${user.wilayah_penempatan_nama} · ${
                                        user.cakupan_lokasi_absensi === 'KANTOR_TERTENTU'
                                          ? 'Kantor tertentu yang ditentukan Admin'
                                          : 'Semua kantor aktif dalam wilayah'
                                      }`
                                    : `Wajib di dalam radius ${user.kantor_radius}m kantor`
                                  : day.policySnapshot.aturanLokasi === 'BEBAS_LOKASI'
                                    ? 'Lokasi fleksibel (kantor atau lapangan) · Koordinat GPS tetap direkam sebagai bukti'
                                    : 'Sesi fleksibel · Boleh dari lokasi tugas lapangan'}
                          </p>
                        </div>
                      </div>
                      {gpsStatus === 'ok' && coords && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={requestGps}
                          className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline inline-flex items-center gap-1 shrink-0"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          Perbarui
                        </button>
                      )}
                    </div>

                    {gpsStatus !== 'ok' || !coords ? (
                      <div className="space-y-2">
                        <button
                          type="button"
                          disabled={gpsStatus === 'loading' || submitting}
                          onClick={requestGps}
                          className="w-full min-h-[46px] px-4 rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors"
                        >
                          {gpsStatus === 'loading' ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <MapPin className="w-4 h-4" />
                          )}
                          <span>
                            {gpsStatus === 'loading'
                              ? 'Mendeteksi Lokasi GPS...'
                              : gpsStatus === 'error'
                                ? 'Coba Deteksi Lokasi Lagi'
                                : 'Deteksi Lokasi Sekarang'}
                          </span>
                        </button>
                        {gpsStatus === 'error' && gpsError && (
                          <p role="alert" className="text-xs text-red-600 dark:text-red-400 flex items-start gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span>{gpsError}</span>
                          </p>
                        )}
                      </div>
                    ) : (
                      <div
                        className={`rounded-xl border p-3.5 space-y-2.5 ${
                          isOutOfRegionExempt
                            ? 'bg-sky-50/70 dark:bg-sky-950/30 border-sky-200 dark:border-sky-800/70'
                            : canCheckInByLocation
                              ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/70'
                              : checkingLocation
                                ? 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                                : 'bg-red-50/60 dark:bg-red-950/25 border-red-200 dark:border-red-800/70'
                        }`}
                      >
                        {/* Region Status Pill */}
                        {checkingLocation ? (
                          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Memverifikasi wilayah operasional di server...</span>
                          </div>
                        ) : locationPreview ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {locationPreview.statusWilayah === 'DI_LUAR_WILAYAH' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-200 dark:bg-sky-900/60 dark:text-sky-200 dark:border-sky-700">
                                <Globe className="w-3 h-3" />
                                Di Luar Wilayah Penempatan
                              </span>
                            ) : locationPreview.statusWilayah === 'DI_DALAM_WILAYAH' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-900 border border-emerald-200 dark:bg-emerald-900/60 dark:text-emerald-200 dark:border-emerald-700">
                                <Globe className="w-3 h-3" />
                                Dalam Wilayah {locationPreview.wilayahPenempatanNama}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200 dark:bg-amber-900/60 dark:text-amber-200 dark:border-amber-700">
                                <AlertTriangle className="w-3 h-3" />
                                {locationPreview.statusWilayah === 'POLYGON_BELUM_LENGKAP'
                                  ? 'Polygon Wilayah Belum Lengkap'
                                  : 'Wilayah Penempatan Belum Diatur'}
                              </span>
                            )}
                            {locationPreview.wilayahTerdeteksiNama &&
                              locationPreview.statusWilayah === 'DI_LUAR_WILAYAH' && (
                                <span className="text-[10px] font-medium text-sky-800 dark:text-sky-300">
                                  Terdeteksi di area: {locationPreview.wilayahTerdeteksiNama}
                                </span>
                              )}
                          </div>
                        ) : null}

                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-start gap-2 min-w-0">
                            <MapPin
                              className={`w-4 h-4 shrink-0 mt-0.5 ${
                                isOutOfRegionExempt
                                  ? 'text-sky-600 dark:text-sky-400'
                                  : canCheckInByLocation
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                              }`}
                            />
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-slate-900 dark:text-slate-100 leading-snug">
                                {addressLoading
                                  ? 'Mencari nama alamat lokasi...'
                                  : resolvedAddress || `${coords.lat.toFixed(5)}, ${coords.lng.toFixed(5)}`}
                              </p>
                              <p
                                className={`text-[11px] font-semibold mt-0.5 ${
                                  isOutOfRegionExempt
                                    ? 'text-sky-800 dark:text-sky-300'
                                    : canCheckInByLocation
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-red-700 dark:text-red-400'
                                }`}
                              >
                                {locationPreview
                                  ? locationPreview.geofenceExempted
                                    ? `Geofence kantor dibebaskan otomatis (di luar wilayah ${locationPreview.wilayahPenempatanNama || 'penempatan'}). Koordinat GPS & selfie tetap direkam (±${coords.accuracy}m).`
                                    : locationPreview.allowed
                                      ? locationPreview.kantorValidasiNama
                                        ? `Dalam radius ${locationPreview.kantorValidasiNama} · ${
                                            locationPreview.jarakKantorMeter !== null
                                              ? formatDistance(locationPreview.jarakKantorMeter)
                                              : '-'
                                          } (±${coords.accuracy}m)`
                                        : `Lokasi tercatat (±${coords.accuracy}m)`
                                      : locationPreview.errorMessage ||
                                        `Di luar radius kantor yang diizinkan (±${coords.accuracy}m)`
                                  : sessionRequiresOffice
                                    ? canCheckInByLocation
                                      ? `Dalam radius kantor · ${formatDistance(distanceMeters!)} (±${coords.accuracy}m)`
                                      : !gpsAccuracyOk
                                        ? `Akurasi GPS ±${coords.accuracy}m (maks ±${MAX_GPS_ACCURACY_METERS}m)`
                                        : `Di luar radius kantor · ${formatDistance(distanceMeters!)} (maks ${user.kantor_radius}m)`
                                    : `Lokasi tercatat · ${formatDistance(distanceMeters!)} dari kantor (±${coords.accuracy}m)`}
                              </p>

                              {locationPreview &&
                                locationPreview.statusWilayah === 'DI_DALAM_WILAYAH' &&
                                !locationPreview.allowed &&
                                locationPreview.allowedOffices.length > 0 && (
                                  <div className="mt-1.5 text-[10px] text-slate-600 dark:text-slate-300 space-y-0.5">
                                    <p className="font-semibold">Kantor yang diizinkan:</p>
                                    <ul className="list-disc pl-4 space-y-0.5">
                                      {locationPreview.allowedOffices.slice(0, 4).map((o) => (
                                        <li key={o.id}>
                                          {o.nama} (radius {o.radius_meter}m
                                          {o.jarak_meter !== null
                                            ? `, jarak ${formatDistance(o.jarak_meter)}`
                                            : ''}
                                          )
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                              {locationPreview?.configWarning && (
                                <p className="mt-1 text-[10px] text-amber-800 dark:text-amber-300">
                                  {locationPreview.configWarning}
                                </p>
                              )}

                              <p className="text-[10px] font-mono tabular-nums text-slate-400 mt-0.5">
                                {coords.lat}, {coords.lng}
                              </p>
                            </div>
                          </div>
                          <a
                            href={`https://www.google.com/maps/search/?api=1&query=${coords.lat},${coords.lng}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:text-brand-600 inline-flex items-center gap-1 shrink-0"
                          >
                            <Navigation className="w-3 h-3" />
                            Maps
                          </a>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* STEP 2: FOTO KAMERA LANGSUNG */}
                  <div className="space-y-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                          photoDataUrl
                            ? 'bg-emerald-600 text-white'
                            : step1Done && nextSessionStarted
                              ? 'bg-brand-600 text-white'
                              : 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                        }`}
                      >
                        {photoDataUrl ? <Check className="w-3.5 h-3.5" /> : '2'}
                      </span>
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          Ambil Foto Kamera {photoRequired ? '(Wajib)' : '(Opsional)'}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {nextSesi.urutan === 1
                            ? 'Wajib selfie kamera depan dengan posisi wajah lurus sesuai bingkai panduan'
                            : 'Kamera depan wajib sesuai bingkai wajah; kamera belakang untuk dokumentasi lapangan'}
                        </p>
                      </div>
                    </div>

                    {photoDataUrl ? (
                      <div className="space-y-2.5">
                        <div className="rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-950 max-h-[420px] mx-auto flex items-center justify-center">
                          <img
                            src={photoDataUrl}
                            alt="Pratinjau foto absensi"
                            className="w-full max-h-[420px] object-contain"
                          />
                        </div>
                        <div className={nextSesi.urutan === 1 ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-2 gap-2'}>
                          <button
                            type="button"
                            disabled={!nextSessionStarted || !canCheckInByLocation || cameraLoading || submitting}
                            onClick={() => retakePhoto(nextSesi.urutan === 1 ? 'user' : facingMode)}
                            className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            Ambil Ulang
                          </button>
                          {nextSesi.urutan !== 1 && (
                            <button
                              type="button"
                              disabled={!nextSessionStarted || !canCheckInByLocation || cameraLoading || submitting}
                              onClick={() => retakePhoto(facingMode === 'user' ? 'environment' : 'user')}
                              className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                            >
                              <SwitchCamera className="w-3.5 h-3.5" />
                              Kamera {facingMode === 'user' ? 'Belakang' : 'Depan'}
                            </button>
                          )}
                        </div>
                      </div>
                    ) : cameraActive && nextSessionStarted && canCheckInByLocation ? (
                      (() => {
                        const isSelfie = facingMode === 'user';
                        const isPoseAlert =
                          poseEval.status === 'no_face' ||
                          poseEval.status === 'multiple_faces' ||
                          poseEval.status === 'too_dark' ||
                          poseEval.status === 'unclear';
                        const guideStrokeColor = poseLocked
                          ? 'rgba(52, 211, 153, 0.96)'
                          : poseEval.status === 'loading'
                            ? 'rgba(255, 255, 255, 0.85)'
                            : isPoseAlert
                              ? 'rgba(251, 113, 133, 0.95)'
                              : 'rgba(251, 191, 36, 0.95)';
                        const guideAccentColor = poseLocked
                          ? 'rgba(110, 231, 183, 0.72)'
                          : poseEval.status === 'loading'
                            ? 'rgba(255, 255, 255, 0.36)'
                            : isPoseAlert
                              ? 'rgba(253, 164, 175, 0.65)'
                              : 'rgba(253, 224, 71, 0.65)';
                        const captureBlockedByPose = isSelfie && !poseLocked;

                        return (
                          <div className="space-y-2.5">
                            {cameraError && (
                              <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                                {cameraError}
                              </p>
                            )}
                            <div
                              className={`relative rounded-xl overflow-hidden border bg-black mx-auto flex items-center justify-center transition-colors ${
                                isSelfie && poseLocked
                                  ? 'border-emerald-400 ring-2 ring-emerald-400/40'
                                  : isSelfie && poseEval.status !== 'loading'
                                    ? isPoseAlert
                                      ? 'border-rose-400/90'
                                      : 'border-amber-400/90'
                                    : 'border-slate-300 dark:border-slate-700'
                              } ${
                                cameraOrientation === 'portrait'
                                  ? 'aspect-[3/4] max-w-[320px] w-full'
                                  : 'aspect-[4/3] max-h-80 w-full'
                              }`}
                            >
                              <video
                                ref={videoRef}
                                autoPlay
                                playsInline
                                muted
                                className={`w-full h-full object-contain ${
                                  isSelfie
                                    ? '[-webkit-transform:scaleX(-1)] [transform:scaleX(-1)]'
                                    : ''
                                }`}
                              />
                              {/* Camera Mode Indicator & Live Pose Badge */}
                              <div className="pointer-events-none absolute top-2.5 inset-x-2.5 z-10 flex items-center justify-between gap-2">
                                <div className="px-2.5 py-1 rounded-full bg-slate-950/65 text-white text-[10px] font-semibold tracking-wide backdrop-blur-xs border border-white/15">
                                  {isSelfie
                                    ? 'Kamera Depan · Mode Selfie'
                                    : 'Kamera Belakang · Bidik Aktivitas'}
                                </div>
                                {isSelfie && (
                                  <div
                                    className={`px-2 py-1 rounded-full text-[10px] font-bold tracking-wide backdrop-blur-xs border inline-flex items-center gap-1 ${
                                      poseLocked
                                        ? 'bg-emerald-950/80 text-emerald-200 border-emerald-400/50'
                                        : poseEval.status === 'loading'
                                          ? 'bg-slate-950/70 text-slate-200 border-white/15'
                                          : isPoseAlert
                                            ? 'bg-rose-950/80 text-rose-200 border-rose-400/50'
                                            : 'bg-amber-950/80 text-amber-200 border-amber-400/50'
                                    }`}
                                  >
                                    {poseLocked ? (
                                      <>
                                        <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                        Sesuai
                                      </>
                                    ) : poseEval.status === 'loading' ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        Deteksi
                                      </>
                                    ) : (
                                      <>
                                        <AlertTriangle className="w-3 h-3" />
                                        Sesuaikan
                                      </>
                                    )}
                                  </div>
                                )}
                              </div>

                              {/* Clean Spacious Face Oval Frame (No Cramped Body Silhouette) */}
                              {isSelfie ? (
                                <>
                                  <svg
                                    viewBox={cameraOrientation === 'portrait' ? '0 0 300 400' : '0 0 400 300'}
                                    preserveAspectRatio="xMidYMid meet"
                                    className="pointer-events-none absolute inset-0 w-full h-full"
                                    aria-hidden="true"
                                  >
                                    <defs>
                                      <mask id="selfie-oval-cutout">
                                        <rect
                                          x="0"
                                          y="0"
                                          width={cameraOrientation === 'portrait' ? 300 : 400}
                                          height={cameraOrientation === 'portrait' ? 400 : 300}
                                          fill="white"
                                        />
                                        {cameraOrientation === 'portrait' ? (
                                          <ellipse cx="150" cy="182" rx="86" ry="110" fill="black" />
                                        ) : (
                                          <ellipse cx="200" cy="138" rx="74" ry="90" fill="black" />
                                        )}
                                      </mask>
                                      <filter id="selfie-guide-shadow" x="-10%" y="-10%" width="120%" height="120%">
                                        <feDropShadow dx="0" dy="1" stdDeviation="2" floodColor="rgba(0,0,0,0.45)" />
                                      </filter>
                                    </defs>

                                    {/* Subtle Soft Scrim Outside Face Oval */}
                                    <rect
                                      x="0"
                                      y="0"
                                      width={cameraOrientation === 'portrait' ? 300 : 400}
                                      height={cameraOrientation === 'portrait' ? 400 : 300}
                                      fill="rgba(15, 23, 42, 0.24)"
                                      mask="url(#selfie-oval-cutout)"
                                    />

                                    {cameraOrientation === 'portrait' ? (
                                      <>
                                        {/* Clean Spacious Face Oval Outline */}
                                        <ellipse
                                          cx="150"
                                          cy="182"
                                          rx="86"
                                          ry="110"
                                          fill="none"
                                          stroke={guideStrokeColor}
                                          strokeWidth={poseLocked ? '3.2' : '2.6'}
                                          filter="url(#selfie-guide-shadow)"
                                        />
                                        {/* Corner Framing Brackets */}
                                        <path
                                          d="M 32 82 V 56 H 58 M 242 56 H 268 V 82 M 32 282 V 308 H 58 M 242 308 H 268 V 282"
                                          fill="none"
                                          stroke={guideAccentColor}
                                          strokeWidth="2.2"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        />
                                      </>
                                    ) : (
                                      <>
                                        {/* Clean Spacious Face Oval Outline (Landscape) */}
                                        <ellipse
                                          cx="200"
                                          cy="138"
                                          rx="74"
                                          ry="90"
                                          fill="none"
                                          stroke={guideStrokeColor}
                                          strokeWidth={poseLocked ? '3.2' : '2.6'}
                                          filter="url(#selfie-guide-shadow)"
                                        />
                                        {/* Corner Framing Brackets */}
                                        <path
                                          d="M 96 62 V 38 H 120 M 280 38 H 304 V 62 M 96 214 V 238 H 120 M 280 238 H 304 V 214"
                                          fill="none"
                                          stroke={guideAccentColor}
                                          strokeWidth="2.2"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        />
                                      </>
                                    )}
                                  </svg>
                                  <div className="pointer-events-none absolute bottom-2.5 inset-x-3 z-10 flex justify-center">
                                    <span
                                      className={`px-3 py-1.5 rounded-full text-[11px] font-semibold tracking-wide backdrop-blur-xs border text-center inline-flex items-center gap-1.5 shadow-sm ${
                                        poseLocked
                                          ? 'bg-emerald-950/85 text-emerald-100 border-emerald-400/50'
                                          : poseEval.status === 'loading'
                                            ? 'bg-slate-950/75 text-white/95 border-white/15'
                                            : isPoseAlert
                                              ? 'bg-rose-950/85 text-rose-100 border-rose-400/50'
                                              : 'bg-amber-950/85 text-amber-100 border-amber-400/50'
                                      }`}
                                    >
                                      {poseLocked ? (
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                      ) : poseEval.status === 'loading' ? (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                                      ) : (
                                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                      )}
                                      <span>{poseEval.message}</span>
                                    </span>
                                  </div>
                                </>
                              ) : (
                                <svg
                                  viewBox="0 0 400 300"
                                  preserveAspectRatio="xMidYMid meet"
                                  className="pointer-events-none absolute inset-0 w-full h-full"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M36 68 V36 H68 M332 36 H364 V68 M36 232 V264 H68 M332 264 H364 V232"
                                    fill="none"
                                    stroke="rgba(255,255,255,0.78)"
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                  />
                                  <circle
                                    cx="200"
                                    cy="150"
                                    r="4"
                                    fill="rgba(255,255,255,0.55)"
                                  />
                                </svg>
                              )}
                            </div>
                            <div
                              className={
                                nextSesi.urutan === 1
                                  ? 'grid grid-cols-[minmax(0,1fr)_auto] gap-2'
                                  : 'grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2'
                              }
                            >
                              <button
                                type="button"
                                disabled={!cameraReady || cameraLoading || captureBlockedByPose}
                                onClick={captureFromVideo}
                                className={`min-h-[44px] px-4 text-white text-xs sm:text-sm font-bold rounded-xl inline-flex items-center justify-center gap-1.5 transition-colors disabled:cursor-not-allowed ${
                                  isSelfie && poseLocked
                                    ? 'bg-emerald-600 hover:bg-emerald-700'
                                    : captureBlockedByPose
                                      ? 'bg-slate-400 dark:bg-slate-700 text-white/95'
                                      : 'bg-brand-600 hover:bg-brand-700 disabled:opacity-55'
                                }`}
                              >
                                {captureBlockedByPose && poseEval.status === 'loading' ? (
                                  <Loader2 className="w-4 h-4 animate-spin" />
                                ) : captureBlockedByPose ? (
                                  <Lock className="w-4 h-4" />
                                ) : (
                                  <Camera className="w-4 h-4" />
                                )}
                                {!cameraReady
                                  ? 'Menyiapkan...'
                                  : captureBlockedByPose
                                    ? poseEval.status === 'loading'
                                      ? 'Memuat Deteksi...'
                                      : 'Sesuaikan Wajah'
                                    : 'Ambil Foto'}
                              </button>
                              {nextSesi.urutan !== 1 && (
                                <button
                                  type="button"
                                  disabled={cameraLoading}
                                  onClick={toggleFacingMode}
                                  className="min-h-[44px] px-3 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5"
                                >
                                  <SwitchCamera className="w-4 h-4" />
                                  <span className="hidden sm:inline">{isSelfie ? 'Belakang' : 'Depan'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={stopCamera}
                                className="min-h-[44px] px-3 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                              >
                                Batal
                              </button>
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      <div className="space-y-2">
                        {cameraError && (
                          <p role="alert" className="text-xs text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 rounded-xl p-3">
                            {cameraError}
                          </p>
                        )}
                        <div className="flex flex-col sm:flex-row gap-2">
                          <button
                            type="button"
                            disabled={!nextSessionStarted || !canCheckInByLocation || cameraLoading}
                            onClick={() => void startCamera(nextSesi.urutan === 1 ? 'user' : facingMode)}
                            className="flex-1 min-h-[44px] px-4 bg-slate-900 hover:bg-slate-800 dark:bg-brand-600 dark:hover:bg-brand-500 text-white text-xs font-semibold rounded-xl inline-flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                          >
                            <Camera className="w-4 h-4" />
                            {cameraLoading
                              ? 'Membuka Kamera...'
                              : !canCheckInByLocation
                                ? 'Selesaikan Langkah 1 (Lokasi)'
                                : !nextSessionStarted
                                  ? 'Menunggu Sesi Dibuka'
                                  : nextSesi.urutan === 1
                                    ? 'Buka Kamera Selfie (Wajib Sesuai Bingkai)'
                                    : `Buka Kamera (${facingMode === 'user' ? 'Depan' : 'Belakang'})`}
                          </button>
                          {nextSesi.urutan !== 1 && (
                            <button
                              type="button"
                              disabled={!nextSessionStarted || !canCheckInByLocation || cameraLoading}
                              onClick={toggleFacingMode}
                              className="min-h-[44px] px-3.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-medium rounded-xl inline-flex items-center justify-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed"
                            >
                              <SwitchCamera className="w-4 h-4" />
                              {facingMode === 'user' ? 'Belakang' : 'Depan'}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* STEP 3: KETERANGAN & KIRIM */}
                  <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                          step3Done && deskripsiAktivitas.trim()
                            ? 'bg-emerald-600 text-white'
                            : step1Done && step2Done && nextSessionStarted
                              ? 'bg-brand-600 text-white'
                              : 'bg-slate-200 dark:bg-slate-700 text-slate-500 dark:text-slate-300'
                        }`}
                      >
                        {step3Done && deskripsiAktivitas.trim() ? <Check className="w-3.5 h-3.5" /> : '3'}
                      </span>
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          {nextSesi.urutan === 1 ? 'Catatan Singkat (Opsional)' : 'Keterangan Aktivitas'}
                          {activityRequired && <span className="ml-1 text-red-600">*</span>}
                        </p>
                      </div>
                    </div>

                    {nextSesi.urutan >= 2 && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={!nextSessionStarted || submitting}
                          onClick={() => setTipeAktivitas('AKTIVITAS')}
                          className={`min-h-[40px] rounded-xl border text-xs font-semibold transition-colors disabled:opacity-50 ${
                            tipeAktivitas === 'AKTIVITAS'
                              ? 'bg-brand-600 text-white border-brand-600'
                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                          }`}
                        >
                          Aktivitas Pekerjaan
                        </button>
                        <button
                          type="button"
                          disabled={!nextSessionStarted || submitting}
                          onClick={() => setTipeAktivitas('STANDBY')}
                          className={`min-h-[40px] rounded-xl border text-xs font-semibold transition-colors disabled:opacity-50 ${
                            tipeAktivitas === 'STANDBY'
                              ? 'bg-brand-600 text-white border-brand-600'
                              : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700'
                          }`}
                        >
                          Standby / Siaga
                        </button>
                      </div>
                    )}

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-0.5">
                          {isPotentiallyLate ? 'Alasan cepat:' : 'Pesan cepat:'}
                        </span>
                        {quickContextTags.map((tag) => {
                          const isActiveTag = deskripsiAktivitas.trim().startsWith(`[${tag}]`);
                          return (
                            <button
                              key={tag}
                              type="button"
                              disabled={!nextSessionStarted || submitting}
                              onClick={() => applyQuickTag(tag)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors disabled:opacity-45 ${
                                isActiveTag
                                  ? 'bg-[#c0392b] text-white border-[#c0392b]'
                                  : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:border-brand-400'
                              }`}
                            >
                              {tag}
                            </button>
                          );
                        })}
                      </div>
                      <textarea
                        rows={2}
                        disabled={!nextSessionStarted || submitting}
                        value={deskripsiAktivitas}
                        maxLength={500}
                        onChange={(e) => {
                          setDeskripsiAktivitas(e.target.value);
                          if (submitMsg?.type === 'err') setSubmitMsg(null);
                        }}
                        placeholder={
                          nextSesi.urutan === 1
                            ? isPotentiallyLate
                              ? 'Tuliskan alasan keterlambatan singkat...'
                              : 'Contoh: Mulai kerja di kantor...'
                            : tipeAktivitas === 'STANDBY'
                              ? 'Contoh: Standby monitoring jaringan & tiket NOC...'
                              : 'Contoh: Instalasi fiber & pengecekan perangkat...'
                        }
                        className="w-full p-3 text-sm bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500/20 focus:border-brand-600 disabled:opacity-60"
                      />
                    </div>

                    {submitMsg?.type === 'err' && (
                      <div
                        role="alert"
                        aria-live="assertive"
                        className="flex items-start gap-2.5 p-3.5 rounded-xl border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/60 text-red-800 dark:text-red-200 text-xs font-medium"
                      >
                        <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold text-red-900 dark:text-red-100">Absensi Gagal</p>
                          <p className="mt-0.5 leading-relaxed">{submitMsg.text}</p>
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={!canSubmitAttendance}
                      onClick={handleSubmitSession}
                      className="w-full min-h-[48px] px-4 py-3 bg-brand-600 hover:bg-brand-700 text-white font-bold text-sm rounded-xl transition-colors flex items-center justify-center gap-2 shadow-sm disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {submitting ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4" />
                      )}
                      <span>
                        {submitting
                          ? 'Mengirim Absensi...'
                          : !nextSessionStarted
                            ? nextSessionExpired
                              ? `Sesi Berakhir (${sessionEffectiveEndHm} WIB)`
                              : `Terkunci hingga ${nextSesi.jam_mulai} WIB`
                            : !step1Done
                              ? 'Deteksi Lokasi Terlebih Dahulu'
                              : !step2Done
                                ? 'Ambil Foto Terlebih Dahulu'
                                : !step3Done
                                  ? 'Isi Keterangan Aktivitas'
                                  : `Kirim Absensi ${nextSesi.nama}`}
                      </span>
                    </button>
                  </div>
                </div>
              )
            )}
          </div>

          {/* Secondary: Today's Session Schedule (Below on Mobile, Right 5 cols on Desktop) */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="flex items-center justify-between gap-2 mb-3.5">
              <h2 className="font-display text-sm font-bold text-slate-900 dark:text-slate-100">
                Jadwal Sesi Hari Ini
              </h2>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {day.sessionsCompleted}/{day.policySnapshot.jumlahSesi} selesai
              </span>
            </div>
            <div className="space-y-2.5">
              {day.policySnapshot.sesiList.map((sesi, idx) => {
                const record = day.sessionRecords.find((r) => r.urutan_sesi === sesi.urutan);
                const isNext = !record && idx === day.sessionsCompleted;
                const sesiWindowState = serverWindowFresh
                  ? data.serverSessionWindowStates?.[idx] ?? 'INVALID'
                  : 'INVALID';
                const sesiExpired = sesiWindowState === 'EXPIRED';
                const sesiStarted = sesiWindowState === 'OPEN';
                const sesiEffectiveEndHm = getSessionEffectiveEndHm(sesi.jam_selesai, toleransiMenit);
                const sesiInTolerance =
                  sesiStarted &&
                  liveWibMinutesOfDay !== null &&
                  isInSessionToleranceWindow(
                    liveWibMinutesOfDay,
                    sesi.jam_mulai,
                    sesi.jam_selesai,
                    toleransiMenit
                  );

                return (
                  <div
                    key={sesi.urutan}
                    className={`p-3 rounded-xl border transition-colors ${
                      record
                        ? 'bg-emerald-50/50 dark:bg-emerald-950/25 border-emerald-200 dark:border-emerald-800/70'
                        : isNext && (sesiStarted || hasActiveCheckinOverride)
                          ? 'bg-brand-50/60 dark:bg-brand-950/35 border-brand-500/80'
                          : isNext
                            ? 'bg-amber-50/50 dark:bg-amber-950/25 border-amber-300/80 dark:border-amber-700/70'
                            : 'bg-slate-50/80 dark:bg-slate-800/50 border-slate-200/80 dark:border-slate-800 opacity-75'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                          {sesi.nama}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums mt-0.5">
                          {sesi.jam_mulai} – {sesi.jam_selesai} WIB
                          {toleransiMenit > 0 ? ` (+${toleransiMenit}m s/d ${sesiEffectiveEndHm})` : ''}
                        </p>
                      </div>
                      {record ? (
                        <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-emerald-700 dark:text-emerald-400 shrink-0">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {record.waktu_server.slice(11, 16)}
                        </span>
                      ) : isNext && hasActiveCheckinOverride ? (
                        <span className="text-[11px] font-bold text-brand-600 dark:text-brand-400 shrink-0">
                          Izin Admin
                        </span>
                      ) : isNext && sesiInTolerance ? (
                        <span className="text-[11px] font-bold text-amber-700 dark:text-amber-400 shrink-0">
                          Toleransi
                        </span>
                      ) : isNext && sesiStarted ? (
                        <span className="text-[11px] font-bold text-brand-600 dark:text-brand-400 shrink-0">
                          Aktif
                        </span>
                      ) : isNext && sesiExpired ? (
                        <span className="text-[11px] font-semibold text-red-600 dark:text-red-400 shrink-0">
                          Berakhir
                        </span>
                      ) : isNext ? (
                        <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 shrink-0">
                          Buka {sesi.jam_mulai}
                        </span>
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      )}
                    </div>

                    {record && (
                      <div className="mt-2 pt-2 border-t border-emerald-200/60 dark:border-emerald-800/50 flex items-center justify-between gap-2.5">
                        <div className="text-[11px] text-slate-600 dark:text-slate-300 min-w-0">
                          <p className="truncate">{record.deskripsi_aktivitas}</p>
                          {record.lokasi_alamat && (
                            <p className="text-[10px] text-slate-400 truncate mt-0.5">
                              {record.lokasi_alamat}
                            </p>
                          )}
                        </div>
                        {record.has_foto && (
                          <img
                            src={getAuthorizedPhotoUrl(record.id)}
                            alt={`Bukti ${sesi.nama}`}
                            className="w-9 h-9 rounded-lg object-cover border border-emerald-200 dark:border-emerald-800 shrink-0"
                          />
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export type SessionWindowState = 'NOT_STARTED' | 'OPEN' | 'EXPIRED' | 'INVALID';

function parseHmStrict(value: string): number | null {
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

export function normalizeToleranceMinutes(toleranceMinutes?: number | null): number {
  if (typeof toleranceMinutes !== 'number' || !Number.isFinite(toleranceMinutes)) return 0;
  return Math.max(0, Math.floor(toleranceMinutes));
}

export function getSessionEffectiveEndMinutes(
  endTime: string,
  toleranceMinutes = 0
): number | null {
  const end = parseHmStrict(endTime);
  if (end === null) return null;
  return Math.min(1439, end + normalizeToleranceMinutes(toleranceMinutes));
}

export function formatMinutesAsHm(totalMinutes: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function getSessionEffectiveEndHm(endTime: string, toleranceMinutes = 0): string {
  const eff = getSessionEffectiveEndMinutes(endTime, toleranceMinutes);
  return eff === null ? endTime : formatMinutesAsHm(eff);
}

export function isInSessionToleranceWindow(
  nowMinutes: number,
  startTime: string,
  endTime: string,
  toleranceMinutes = 0
): boolean {
  const start = parseHmStrict(startTime);
  const end = parseHmStrict(endTime);
  const safeTol = normalizeToleranceMinutes(toleranceMinutes);
  if (
    start === null ||
    end === null ||
    end < start ||
    safeTol <= 0 ||
    !Number.isFinite(nowMinutes) ||
    nowMinutes < 0 ||
    nowMinutes > 1439
  ) {
    return false;
  }
  const effectiveEnd = Math.min(1439, end + safeTol);
  return nowMinutes > end && nowMinutes <= effectiveEnd;
}

export function getSessionWindowState(
  nowMinutes: number,
  startTime: string,
  endTime: string,
  toleranceMinutes = 0
): SessionWindowState {
  const start = parseHmStrict(startTime);
  const end = parseHmStrict(endTime);
  if (
    start === null ||
    end === null ||
    !Number.isFinite(nowMinutes) ||
    nowMinutes < 0 ||
    nowMinutes > 1439 ||
    end < start
  ) {
    return 'INVALID';
  }
  if (nowMinutes < start) return 'NOT_STARTED';
  const effectiveEnd = Math.min(1439, end + normalizeToleranceMinutes(toleranceMinutes));
  if (nowMinutes > effectiveEnd) return 'EXPIRED';
  return 'OPEN';
}

/**
 * Client-side image optimization helpers so uploaded avatars and captured
 * attendance photos stay crisp on retina mobile screens while staying small
 * (~25-130 KB instead of 1-8 MB) for fast loading on hosted networks.
 */

export async function optimizeImageFileToDataUrl(
  file: File,
  options?: { maxDimension?: number; quality?: number }
): Promise<string> {
  const maxDimension = options?.maxDimension ?? 480;
  const quality = options?.quality ?? 0.82;

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Gagal membaca file gambar.'));
      }
    };
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.readAsDataURL(file);
  });

  // Skip canvas re-encoding for SVG or tiny files already under 60 KB
  if (file.type === 'image/svg+xml' || file.size <= 60 * 1024) {
    return rawDataUrl;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Format gambar tidak dapat dibaca.'));
      el.src = rawDataUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (naturalW <= 0 || naturalH <= 0) return rawDataUrl;

    const scale = Math.min(1, maxDimension / Math.max(naturalW, naturalH));
    const targetW = Math.max(1, Math.round(naturalW * scale));
    const targetH = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return rawDataUrl;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const compressed = canvas.toDataURL('image/jpeg', quality);
    if (compressed.startsWith('data:image/jpeg;base64,') && compressed.length < rawDataUrl.length) {
      return compressed;
    }
    return rawDataUrl;
  } catch {
    return rawDataUrl;
  }
}

export function captureResizedVideoFrame(
  video: HTMLVideoElement,
  options: { mirror: boolean; maxDimension?: number; quality?: number }
): string {
  const maxDimension = options.maxDimension ?? 960;
  const quality = options.quality ?? 0.78;
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  const scale = Math.min(1, maxDimension / Math.max(srcW, srcH));
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Gagal memproses gambar dari kamera.');
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (options.mirror) {
    ctx.save();
    ctx.translate(targetW, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, targetW, targetH);
    ctx.restore();
  } else {
    ctx.drawImage(video, 0, 0, targetW, targetH);
  }

  return canvas.toDataURL('image/jpeg', quality);
}

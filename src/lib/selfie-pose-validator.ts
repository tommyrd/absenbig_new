import { FaceDetector, FilesetResolver, type Detection } from '@mediapipe/tasks-vision';

export type SelfiePoseStatus =
  | 'loading'
  | 'valid'
  | 'no_face'
  | 'multiple_faces'
  | 'too_dark'
  | 'too_far'
  | 'too_close'
  | 'off_center'
  | 'tilted'
  | 'not_frontal'
  | 'unclear';

export interface SelfiePoseEvaluation {
  valid: boolean;
  status: SelfiePoseStatus;
  message: string;
  detectorMode: 'mediapipe' | 'native' | 'fallback';
}

interface NativeDetectedFace {
  boundingBox: DOMRectReadOnly;
}

interface NativeFaceDetectorCtor {
  new (options?: { fastMode?: boolean; maxDetectedFaces?: number }): {
    detect: (image: HTMLVideoElement) => Promise<NativeDetectedFace[]>;
  };
}

let mediaPipeDetectorPromise: Promise<FaceDetector | null> | null = null;
let mediaPipeDetectorInstance: FaceDetector | null = null;
let lastVideoTimestampMs = 0;
let sampleCanvas: HTMLCanvasElement | null = null;

async function createMediaPipeDetector(
  wasmBasePath: string,
  modelAssetPath: string
): Promise<FaceDetector> {
  const vision = await FilesetResolver.forVisionTasks(wasmBasePath);
  return FaceDetector.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath,
      delegate: 'CPU',
    },
    runningMode: 'VIDEO',
    minDetectionConfidence: 0.5,
    minSuppressionThreshold: 0.3,
  });
}

export async function initSelfieFaceDetector(): Promise<'mediapipe' | 'native' | 'fallback'> {
  if (mediaPipeDetectorInstance) return 'mediapipe';

  if (!mediaPipeDetectorPromise) {
    mediaPipeDetectorPromise = (async () => {
      try {
        const detector = await createMediaPipeDetector(
          '/mediapipe/wasm',
          '/mediapipe/blaze_face_short_range.tflite'
        );
        mediaPipeDetectorInstance = detector;
        return detector;
      } catch {
        try {
          const detector = await createMediaPipeDetector(
            'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm',
            'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite'
          );
          mediaPipeDetectorInstance = detector;
          return detector;
        } catch {
          return null;
        }
      }
    })();
  }

  const detector = await mediaPipeDetectorPromise;
  if (detector) return 'mediapipe';

  const win = window as unknown as { FaceDetector?: NativeFaceDetectorCtor };
  if (typeof win.FaceDetector === 'function') {
    return 'native';
  }
  return 'fallback';
}

function measureFrameLightingAndCenterContrast(video: HTMLVideoElement): {
  meanLuma: number;
  centerLuma: number;
  centerVariance: number;
} {
  if (!sampleCanvas) {
    sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = 48;
    sampleCanvas.height = 48;
  }
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { meanLuma: 120, centerLuma: 120, centerVariance: 500 };
  }
  ctx.drawImage(video, 0, 0, 48, 48);
  const { data } = ctx.getImageData(0, 0, 48, 48);

  let totalSum = 0;
  let totalCount = 0;
  let centerSum = 0;
  let centerSqSum = 0;
  let centerCount = 0;

  for (let y = 0; y < 48; y += 1) {
    for (let x = 0; x < 48; x += 1) {
      const idx = (y * 48 + x) * 4;
      const luma = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      totalSum += luma;
      totalCount += 1;
      if (x >= 13 && x <= 34 && y >= 7 && y <= 27) {
        centerSum += luma;
        centerSqSum += luma * luma;
        centerCount += 1;
      }
    }
  }

  const meanLuma = totalCount > 0 ? totalSum / totalCount : 0;
  const centerLuma = centerCount > 0 ? centerSum / centerCount : 0;
  const centerVariance =
    centerCount > 0 ? Math.max(0, centerSqSum / centerCount - centerLuma * centerLuma) : 0;

  return { meanLuma, centerLuma, centerVariance };
}

function evaluateBoundingBoxAndKeypoints(
  detection: Detection,
  videoWidth: number,
  videoHeight: number,
  options: { mirrored: boolean; orientation: 'portrait' | 'landscape' }
): SelfiePoseEvaluation {
  const bbox = detection.boundingBox;
  if (!bbox || bbox.width <= 0 || bbox.height <= 0) {
    return {
      valid: false,
      status: 'no_face',
      message: 'Wajah tidak terdeteksi. Posisikan wajah di dalam bingkai panduan.',
      detectorMode: 'mediapipe',
    };
  }

  const score = detection.categories?.[0]?.score ?? 0;
  if (score > 0 && score < 0.52) {
    return {
      valid: false,
      status: 'unclear',
      message: 'Wajah kurang jelas. Pastikan wajah tidak tertutup.',
      detectorMode: 'mediapipe',
    };
  }

  const isPortrait = options.orientation === 'portrait';
  const faceW = bbox.width / videoWidth;
  const faceH = bbox.height / videoHeight;

  // 1. Only reject when face is genuinely cut off at the frame edge
  const borderPadX = 2;
  const borderPadY = 2;
  if (
    bbox.originX < borderPadX ||
    bbox.originY < borderPadY ||
    bbox.originX + bbox.width > videoWidth - borderPadX ||
    bbox.originY + bbox.height > videoHeight - borderPadY
  ) {
    return {
      valid: false,
      status: 'off_center',
      message: 'Sebagian wajah terpotong pinggir layar. Posisikan wajah utuh di dalam bingkai.',
      detectorMode: 'mediapipe',
    };
  }

  // 2. Comfortable distance range (only blocks way-too-far or lens-touching close-ups)
  const minW = isPortrait ? 0.17 : 0.12;
  const maxW = isPortrait ? 0.74 : 0.6;
  const minH = isPortrait ? 0.13 : 0.16;
  const maxH = isPortrait ? 0.64 : 0.7;

  if (faceW < minW || faceH < minH) {
    return {
      valid: false,
      status: 'too_far',
      message: 'Wajah terlalu jauh. Dekatkan sedikit ke dalam bingkai.',
      detectorMode: 'mediapipe',
    };
  }
  if (faceW > maxW || faceH > maxH) {
    return {
      valid: false,
      status: 'too_close',
      message: 'Wajah terlalu dekat. Jauhkan sedikit agar wajah terlihat utuh.',
      detectorMode: 'mediapipe',
    };
  }

  // 3. Generous natural position inside the face oval
  const rawCx = (bbox.originX + bbox.width / 2) / videoWidth;
  const displayCx = options.mirrored ? 1 - rawCx : rawCx;
  const cy = (bbox.originY + bbox.height / 2) / videoHeight;

  const targetCy = 0.46;
  const tolX = 0.19;
  const tolY = 0.19;

  if (displayCx < 0.5 - tolX) {
    return {
      valid: false,
      status: 'off_center',
      message: 'Geser wajah ke kanan agar masuk bingkai.',
      detectorMode: 'mediapipe',
    };
  }
  if (displayCx > 0.5 + tolX) {
    return {
      valid: false,
      status: 'off_center',
      message: 'Geser wajah ke kiri agar masuk bingkai.',
      detectorMode: 'mediapipe',
    };
  }
  if (cy < targetCy - tolY) {
    return {
      valid: false,
      status: 'off_center',
      message: 'Turunkan sedikit posisi wajah agar masuk bingkai.',
      detectorMode: 'mediapipe',
    };
  }
  if (cy > targetCy + tolY) {
    return {
      valid: false,
      status: 'off_center',
      message: 'Naikkan sedikit posisi wajah agar masuk bingkai.',
      detectorMode: 'mediapipe',
    };
  }

  // 4. Anti-asal-pose check: blocks tilted/lying down or turned-away profile poses,
  //    while allowing natural relaxed angles and glancing at the phone shutter button.
  const keypoints = detection.keypoints;
  if (keypoints && keypoints.length >= 4) {
    const eye0 = keypoints[0];
    const eye1 = keypoints[1];
    const nose = keypoints[2];
    const mouth = keypoints[3];

    if (eye0 && eye1 && nose && mouth) {
      const eyeDxPx = Math.abs(eye1.x - eye0.x) * videoWidth;
      const eyeDyPx = Math.abs(eye1.y - eye0.y) * videoHeight;

      // Reject clearly tilted / lying-sideways head (> 25 degrees)
      const rollDeg = (Math.atan2(eyeDyPx, Math.max(1, eyeDxPx)) * 180) / Math.PI;
      if (rollDeg > 25) {
        return {
          valid: false,
          status: 'tilted',
          message: 'Kepala terlalu miring. Tegakkan wajah menghadap kamera.',
          detectorMode: 'mediapipe',
        };
      }

      // Reject side-profile poses where nose leaves the eye span
      const minEyeX = Math.min(eye0.x, eye1.x);
      const maxEyeX = Math.max(eye0.x, eye1.x);
      const eyeSpanX = maxEyeX - minEyeX;
      if (eyeSpanX > 0.01) {
        const noseRatio = (nose.x - minEyeX) / eyeSpanX;
        if (noseRatio < 0.16 || noseRatio > 0.84) {
          return {
            valid: false,
            status: 'not_frontal',
            message: 'Hadapkan wajah ke kamera (jangan menoleh ke samping).',
            detectorMode: 'mediapipe',
          };
        }
      }

      // Reject extreme looking straight down/up while allowing natural downward glance at screen
      const eyeMidY = (eye0.y + eye1.y) / 2;
      const eyeToMouthY = mouth.y - eyeMidY;
      if (eyeToMouthY <= 0.008 || nose.y <= eyeMidY || nose.y >= mouth.y) {
        return {
          valid: false,
          status: 'not_frontal',
          message: 'Hadapkan wajah ke depan kamera.',
          detectorMode: 'mediapipe',
        };
      }
      const nosePitchRatio = (nose.y - eyeMidY) / eyeToMouthY;
      if (nosePitchRatio < 0.12 || nosePitchRatio > 0.92) {
        return {
          valid: false,
          status: 'not_frontal',
          message: 'Posisikan wajah menghadap kamera.',
          detectorMode: 'mediapipe',
        };
      }
    }
  }

  return {
    valid: true,
    status: 'valid',
    message: 'Wajah terdeteksi · Siap ambil foto',
    detectorMode: 'mediapipe',
  };
}

export async function evaluateSelfiePose(
  video: HTMLVideoElement,
  options: { mirrored: boolean; orientation: 'portrait' | 'landscape' }
): Promise<SelfiePoseEvaluation> {
  const videoWidth = video.videoWidth;
  const videoHeight = video.videoHeight;
  if (videoWidth <= 0 || videoHeight <= 0 || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    return {
      valid: false,
      status: 'loading',
      message: 'Menyiapkan pendeteksi posisi wajah...',
      detectorMode: 'mediapipe',
    };
  }

  // Only block pitch-black / covered lens (allow dim indoor/night-shift rooms)
  const lighting = measureFrameLightingAndCenterContrast(video);
  if (lighting.meanLuma < 15 || lighting.centerLuma < 17) {
    return {
      valid: false,
      status: 'too_dark',
      message: 'Kamera tertutup atau terlalu gelap. Pastikan wajah terlihat.',
      detectorMode: mediaPipeDetectorInstance ? 'mediapipe' : 'fallback',
    };
  }

  // Primary: MediaPipe BlazeFace (works on Android Chrome, iPhone Safari, and Desktop)
  if (mediaPipeDetectorInstance) {
    try {
      const nowMs = Math.max(performance.now(), lastVideoTimestampMs + 1);
      lastVideoTimestampMs = nowMs;
      const result = mediaPipeDetectorInstance.detectForVideo(video, nowMs);
      const rawDetections = result.detections || [];

      if (rawDetections.length === 0) {
        return {
          valid: false,
          status: 'no_face',
          message: 'Wajah tidak terdeteksi. Posisikan wajah Anda di dalam bingkai panduan.',
          detectorMode: 'mediapipe',
        };
      }

      // Sort largest face first and reject when a second substantial face is present
      const sorted = [...rawDetections].sort((a, b) => {
        const areaA = (a.boundingBox?.width ?? 0) * (a.boundingBox?.height ?? 0);
        const areaB = (b.boundingBox?.width ?? 0) * (b.boundingBox?.height ?? 0);
        return areaB - areaA;
      });
      const mainFace = sorted[0];
      const mainArea = (mainFace.boundingBox?.width ?? 0) * (mainFace.boundingBox?.height ?? 0);
      const hasSecondFace = sorted.slice(1).some((d) => {
        const area = (d.boundingBox?.width ?? 0) * (d.boundingBox?.height ?? 0);
        return area >= mainArea * 0.3 && (d.categories?.[0]?.score ?? 0) >= 0.6;
      });
      if (hasSecondFace) {
        return {
          valid: false,
          status: 'multiple_faces',
          message: 'Terdeteksi lebih dari 1 wajah. Pastikan hanya wajah Anda di dalam frame.',
          detectorMode: 'mediapipe',
        };
      }

      return evaluateBoundingBoxAndKeypoints(mainFace, videoWidth, videoHeight, options);
    } catch {
      // Fall through to native/fallback if WASM throws transiently
    }
  }

  // Secondary: Browser native FaceDetector API (Chromium)
  const win = window as unknown as { FaceDetector?: NativeFaceDetectorCtor };
  if (typeof win.FaceDetector === 'function') {
    try {
      const nativeDetector = new win.FaceDetector({ fastMode: true, maxDetectedFaces: 3 });
      const faces = await nativeDetector.detect(video);
      if (faces.length === 0) {
        return {
          valid: false,
          status: 'no_face',
          message: 'Wajah tidak terdeteksi. Posisikan wajah Anda di dalam bingkai panduan.',
          detectorMode: 'native',
        };
      }
      if (faces.length > 1) {
        return {
          valid: false,
          status: 'multiple_faces',
          message: 'Terdeteksi lebih dari 1 wajah. Pastikan hanya wajah Anda di dalam frame.',
          detectorMode: 'native',
        };
      }
      const box = faces[0].boundingBox;
      const synthetic: Detection = {
        boundingBox: {
          originX: box.x,
          originY: box.y,
          width: box.width,
          height: box.height,
          angle: 0,
        },
        categories: [{ score: 0.9, index: 0, categoryName: 'face', displayName: 'face' }],
        keypoints: [],
      };
      const evalRes = evaluateBoundingBoxAndKeypoints(synthetic, videoWidth, videoHeight, options);
      return { ...evalRes, detectorMode: 'native' };
    } catch {
      // Fall through to contrast/lighting fallback
    }
  }

  // Graceful fallback only if neither MediaPipe nor native FaceDetector could initialize
  if (lighting.centerVariance < 140) {
    return {
      valid: false,
      status: 'no_face',
      message: 'Objek wajah belum terlihat jelas di area panduan. Hadapkan kamera ke wajah Anda.',
      detectorMode: 'fallback',
    };
  }
  return {
    valid: true,
    status: 'valid',
    message: 'Pastikan wajah & bahu berada tepat di dalam panduan',
    detectorMode: 'fallback',
  };
}

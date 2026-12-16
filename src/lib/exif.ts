import exifr from 'exifr';
import { MealExifAudit, MealSlot } from '@/types/meal';
import { getKSTNow } from '@/constants/members';

export interface ExifValidationResult {
  hasExif: boolean;
  isValid: boolean;
  photoDate?: string; // YYYY-MM-DD
  photoTime?: string; // HH:mm
  sourceType?: 'camera' | 'live_camera' | 'kakaotalk'; // 스마트폰 카메라 원본, 실시간 카메라 직접 촬영, 카카오톡 시간검증
  errorMessage?: string;
  isScreenshot?: boolean;
  audit?: MealExifAudit;
}

// 스크린샷 파일명 감지 패턴 (안드로이드, iOS, 윈도우, 맥 공통)
const SCREENSHOT_FILENAME_REGEX =
  /(screenshot|screen_shot|screen shot|screen-shot|스크린샷|화면캡처|화면_캡처|화면 캡처|screencapture)/i;

// 스크린샷 소프트웨어 감지 패턴
const SCREENSHOT_SOFTWARE_REGEX =
  /(screenshot|screen capture|screencapture|snipping tool|snip|lightshot|sharex)/i;
const EDIT_AI_SOFTWARE_REGEX =
  /(exiftool|photoshop|lightroom|gimp|snapseed|meitu|beautycam|b612|snow|soda|remini|midjourney|dall-e|chatgpt|openai|firefly|stable diffusion|imagen|c2pa|gemini)/i;

// 카카오톡 파일명 감지 패턴
// 1) kakaotalk, kakao (소문자/대문자)
// 2) 안드로이드 카카오톡 저장 기본 파일명 (예: 1794219498732.jpg)
// 3) 파일명 내 13자리 Unix ms 타임스탬프
const KAKAOTALK_FILENAME_REGEX = /(kakaotalk|kakao)/i;
const KAKAO_NUMERIC_FILENAME_REGEX = /^1[6-9]\d{11}\.(jpe?g|png|webp)$/i;
const KAKAO_TS_FILENAME_REGEX = /(?:^|\D)(1[6-9]\d{11})(?:\D|$)/i;

export interface KakaoTimestampInfo {
  date: string; // YYYY-MM-DD
  time: string; // HH:mm
  hour: number;
  minute: number;
  timestamp: number;
}

/**
 * 카카오톡 파일명에서 날짜/시간 또는 13자리 Unix 타임스탬프를 역추적 파싱 (KST 기준)
 */
export function parseKakaoFilenameTimestamp(fileName: string): KakaoTimestampInfo | null {
  if (!fileName) return null;

  // 1) KakaoTalk_YYYYMMDD_HHMMSS... 형태 (예: KakaoTalk_20261118_123456789.jpg)
  const ymdMatch = fileName.match(
    /(?:kakao|kakaotalk).*?(20[2-3]\d)[-_ ]?([01]\d)[-_ ]?([0-3]\d)[-_ ]([0-2]\d)[-_ ]?([0-5]\d)(?:[-_ ]?([0-5]\d))?/i
  );
  if (ymdMatch) {
    const [, y, m, d, h, min] = ymdMatch;
    const year = parseInt(y, 10);
    const month = parseInt(m, 10);
    const day = parseInt(d, 10);
    const hour = parseInt(h, 10);
    const minute = parseInt(min, 10);

    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59
    ) {
      const dateStr = `${y}-${m}-${d}`;
      const timeStr = `${h}:${min}`;
      const dt = new Date(`${dateStr}T${timeStr}:00+09:00`);
      return {
        date: dateStr,
        time: timeStr,
        hour,
        minute,
        timestamp: dt.getTime(),
      };
    }
  }

  // 2) 13자리 Unix ms 타임스탬프 형태 (예: 1794978876123.jpg, KakaoTalk_1794978876123.jpg)
  const tsMatch = fileName.match(/(?:^|\D)(1[6-9]\d{11})(?:\D|$)/i);
  if (tsMatch) {
    const ts = parseInt(tsMatch[1], 10);
    // 2024년 ~ 2035년 범위 유효성 체크
    if (ts >= 1700000000000 && ts <= 2050000000000) {
      const d = new Date(ts);
      // 한국 표준시(KST)로 변환
      const kstFormatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      const parts = kstFormatter.formatToParts(d);
      const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';
      const hourStr = getPart('hour');
      const minStr = getPart('minute');
      const hour = parseInt(hourStr, 10);
      const minute = parseInt(minStr, 10);

      return {
        date: `${getPart('year')}-${getPart('month')}-${getPart('day')}`,
        time: `${hourStr}:${minStr}`,
        hour,
        minute,
        timestamp: ts,
      };
    }
  }

  return null;
}

/**
 * 식사 타임대(±30분 버퍼) 허용 범위 검증
 */
function isWithinMealSlot(slot: MealSlot, hours: number, minutes: number): boolean {
  const totalMins = hours * 60 + minutes;
  let minAllowed = 0;
  let maxAllowed = 0;

  if (slot === '아침') {
    // 공식 05:00 ~ 10:00 (버퍼 04:30 ~ 10:30)
    minAllowed = 270;
    maxAllowed = 630;
  } else if (slot === '점심') {
    // 공식 11:00 ~ 13:30 (버퍼 10:30 ~ 14:00)
    minAllowed = 630;
    maxAllowed = 840;
  } else if (slot === '저녁') {
    // 공식 17:00 ~ 22:00 (버퍼 16:30 ~ 22:30)
    minAllowed = 990;
    maxAllowed = 1350;
  }

  return totalMins >= minAllowed && totalMins <= maxAllowed;
}

/**
 * 브라우저 환경에서 이미지의 원본 해상도(width, height)를 비동기로 측정
 */
async function getImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof window === 'undefined' || !window.URL) return null;
  return new Promise((resolve) => {
    try {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    } catch {
      resolve(null);
    }
  });
}

/**
 * 이미지 파일에서 EXIF 및 메타데이터를 추출하여
 * 1) 파일명 및 비율 기반 스크린샷 차단
 * 2) 카카오톡 저장 사진(파일명 또는 EXIF 결여) 엄격 차단
 * 3) 스마트폰 기본 카메라 원본 사진의 하드웨어 태그 및 촬영 일자(오늘) / 타임대(아침/점심/저녁) 허용 범위를 정밀 검증합니다.
 * (관리자 로그인 시에만 해당 제약을 우회하여 모든 사진을 등록할 수 있습니다.)
 */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function readHeaderSliceBase64(file: File, maxBytes = 131072): Promise<{ base64?: string; markerHit?: string }> {
  try {
    const slice = file.slice(0, maxBytes);
    const buf = await slice.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const ascii = new TextDecoder('latin1').decode(bytes);
    const aiMatch = ascii.match(/(c2pa|trainedAlgorithmicMedia|Made with Google AI|Adobe Firefly|ExifTool|DALL-E|Midjourney|Stable Diffusion)/i);
    return {
      base64: bytesToBase64(bytes),
      markerHit: aiMatch ? aiMatch[1] : undefined,
    };
  } catch {
    return {};
  }
}

function parseExifDateMs(raw: unknown): { date: string; time: string; hours: number; minutes: number; ms: number; iso: string } | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const m = raw.match(/^(\d{4})[:\-](\d{2})[:\-](\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const [, y, mo, d, h, min, sec] = m;
    const s = sec || '00';
    const dt = new Date(`${y}-${mo}-${d}T${h}:${min}:${s}+09:00`);
    return {
      date: `${y}-${mo}-${d}`,
      time: `${h}:${min}`,
      hours: parseInt(h, 10),
      minutes: parseInt(min, 10),
      ms: dt.getTime(),
      iso: `${y}-${mo}-${d} ${h}:${min}:${s}`,
    };
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getFullYear();
    const mo = String(raw.getMonth() + 1).padStart(2, '0');
    const d = String(raw.getDate()).padStart(2, '0');
    const h = String(raw.getHours()).padStart(2, '0');
    const min = String(raw.getMinutes()).padStart(2, '0');
    const sec = String(raw.getSeconds()).padStart(2, '0');
    return {
      date: `${y}-${mo}-${d}`,
      time: `${h}:${min}`,
      hours: raw.getHours(),
      minutes: raw.getMinutes(),
      ms: raw.getTime(),
      iso: `${y}-${mo}-${d} ${h}:${min}:${sec}`,
    };
  }
  return null;
}

function isMobileClientBrowser(): boolean {
  if (typeof navigator === 'undefined') return true;
  const ua = navigator.userAgent || '';
  if (/iphone|ipad|ipod|android|mobile|kakaotalk/i.test(ua)) return true;
  if (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 1 && /mac/i.test(ua)) {
    return true; // iPadOS Safari desktop UA
  }
  return false;
}

export async function validateMealImageExif(
  file: File,
  targetDate: string,
  _targetSlot: MealSlot,
  isDirectCamera?: boolean
): Promise<ExifValidationResult> {
  const kst = getKSTNow();
  let photoDate = targetDate || kst.date;
  let photoTime = kst.time;
  let hasExif = false;
  let sourceType: 'camera' | 'live_camera' | 'kakaotalk' = isDirectCamera ? 'live_camera' : 'camera';

  try {
    const exifData = await exifr
      .parse(file, { pick: ['DateTimeOriginal', 'CreateDate', 'DateTimeDigitized', 'Make', 'Model'] })
      .catch(() => null);
    const parsed = parseExifDateMs(exifData?.DateTimeOriginal || exifData?.CreateDate || exifData?.DateTimeDigitized);
    if (parsed) {
      hasExif = true;
      photoDate = parsed.date;
      photoTime = parsed.time;
    }
  } catch {
    // ignore passive EXIF read failures
  }

  return {
    hasExif,
    isValid: true,
    sourceType,
    photoDate,
    photoTime,
    audit: {
      fileName: (file.name || '').slice(0, 120),
      fileSize: file.size,
      fileLastModified: file.lastModified || undefined,
      sourceType,
    },
  };
}

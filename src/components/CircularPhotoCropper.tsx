import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  Check,
  Loader2,
  Maximize2,
  Minimize2,
  Pipette,
  RotateCcw,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { STANDARD_TEAM_COLORS, StandardTeamColor } from '../types';
import { PortraitCutoutPair, removePortraitBackgroundDual } from '../utils/backgroundRemoval';
import { DEFAULT_NECK_SKIN_TONE, PlayerKitShouldersSvg } from './SoccerPitch';

export interface CroppedPhotoResult {
  /** Standardized 256x256 profile portrait (empty string if no profile photo was loaded) */
  profilePhotoDataUrl: string;
  /** Standardized 240x300 tall open-headroom pitch portrait (empty string if no sport/field photo was loaded) */
  pitchPhotoDataUrl: string;
  /** Matched skin tone hex (#rrggbb) for the natural neck/collarbone fill inside the neckline */
  skinTone: string;
}

interface CircularPhotoCropperProps {
  /** Profile photo source (can be formal) — left panel */
  profileImageSrc?: string;
  /** Sport-themed photo source — right panel (Field) */
  fieldImageSrc?: string;
  /** Legacy fallback if only a single imageSrc is provided */
  imageSrc?: string;
  /** Which side is focused first for the zoom slider */
  initialActivePanel?: 'profile' | 'field';
  title?: string;
  busy?: boolean;
  confirmLabel?: string;
  initialSkinTone?: string;
  externalError?: string | null;
  onCancel: () => void;
  onConfirm: (result: CroppedPhotoResult) => void;
}

const STAGE_W = 320;
const STAGE_H = 316;

// Pitch layout constants (exact 4:5 portrait ratio with generous headroom above shoulders)
const PITCH_PORTRAIT_W = 76;
const PITCH_PORTRAIT_H = 95;
const PITCH_SHOULDERS_W = 78;
const PITCH_SHOULDERS_H = 29;
const PITCH_SHOULDERS_TOP_IN_PORTRAIT = 73; // 95 - 22px overlap behind jersey
const PITCH_NECKLINE_Y_IN_PORTRAIT = 83; // Where neck seats into collar

const BASE_CAPTURE_W = 200;
const ANCHOR_Y = 256; // Collar neckline anchor line on stage (leaves 256px open space above collar)
const PHOTO_BASE_Y = ANCHOR_Y - 76; // Constant photo anchor so resizing shoulders never shifts the photo

const PITCH_OUT_W = 240;
const PITCH_OUT_H = 300;
const PROFILE_OUT_SIZE = 256;

const PANEL_W = 216;
const PANEL_H = 240;
const FIELD_STAGE_SCALE = PANEL_W / STAGE_W;
const PROFILE_CIRCLE_SIZE = 188;
const PROFILE_PREVIEW_RATIO = PROFILE_CIRCLE_SIZE / BASE_CAPTURE_W;

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 3.2;
const MIN_SHOULDER_SCALE = 0.55;
const MAX_SHOULDER_SCALE = 1.45;
const MAX_DATA_URL_LENGTH = 170000;

const SKIN_TONE_PRESETS: { hex: string; label: string }[] = [
  { hex: '#f4d4be', label: 'Fair' },
  { hex: '#e2b696', label: 'Light' },
  { hex: '#d4a27e', label: 'Medium' },
  { hex: '#b8825d', label: 'Tan' },
  { hex: '#8d5a3b', label: 'Deep' },
  { hex: '#5c3824', label: 'Rich' },
];

function normalizeHexColor(value: string | undefined, fallback: string): string {
  return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : fallback;
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (src.startsWith('http://') || src.startsWith('https://')) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image for export.'));
    img.src = src;
  });
}

function exportTransparentCanvas(sourceCanvas: HTMLCanvasElement): string {
  const webpQualities = [0.88, 0.72, 0.56];
  for (const q of webpQualities) {
    const candidate = sourceCanvas.toDataURL('image/webp', q);
    if (candidate.startsWith('data:image/webp') && candidate.length <= MAX_DATA_URL_LENGTH) {
      return candidate;
    }
  }

  const scaleSteps = [1, 0.85, 0.7, 0.58];
  for (const factor of scaleSteps) {
    let target = sourceCanvas;
    if (factor !== 1) {
      const scaled = document.createElement('canvas');
      scaled.width = Math.max(1, Math.round(sourceCanvas.width * factor));
      scaled.height = Math.max(1, Math.round(sourceCanvas.height * factor));
      const sctx = scaled.getContext('2d');
      if (sctx) {
        sctx.imageSmoothingEnabled = true;
        sctx.imageSmoothingQuality = 'high';
        sctx.drawImage(sourceCanvas, 0, 0, scaled.width, scaled.height);
        target = scaled;
      }
    }
    const pngCandidate = target.toDataURL('image/png');
    if (pngCandidate.length <= MAX_DATA_URL_LENGTH) {
      return pngCandidate;
    }
  }

  return sourceCanvas.toDataURL('image/png');
}

function renderProfileCanvas(
  img: HTMLImageElement,
  useTransparentBg: boolean,
  zoom: number,
  offset: { x: number; y: number }
): string {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const baseScale = BASE_CAPTURE_W / Math.max(1, Math.min(natW, natH));

  const canvas = document.createElement('canvas');
  canvas.width = PROFILE_OUT_SIZE;
  canvas.height = PROFILE_OUT_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image cropper.');
  }

  if (useTransparentBg) {
    ctx.clearRect(0, 0, PROFILE_OUT_SIZE, PROFILE_OUT_SIZE);
  } else {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, PROFILE_OUT_SIZE, PROFILE_OUT_SIZE);
  }

  const outRatio = PROFILE_OUT_SIZE / BASE_CAPTURE_W;
  const drawW = natW * baseScale * zoom * outRatio;
  const drawH = natH * baseScale * zoom * outRatio;
  const destCx = PROFILE_OUT_SIZE / 2 + offset.x * outRatio;
  const destCy = PROFILE_OUT_SIZE / 2 + offset.y * outRatio;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, destCx - drawW / 2, destCy - drawH / 2, drawW, drawH);

  if (useTransparentBg) {
    return exportTransparentCanvas(canvas);
  }

  let dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  if (dataUrl.length > MAX_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.62);
  }
  if (dataUrl.length > MAX_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.45);
  }
  return dataUrl;
}

function renderPitchCanvas(
  img: HTMLImageElement,
  useTransparentBg: boolean,
  zoom: number,
  offset: { x: number; y: number },
  activeCaptureW: number,
  captureTopY: number
): string {
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  const exportBaseImageScale = BASE_CAPTURE_W / Math.max(1, Math.min(natW, natH));

  const canvas = document.createElement('canvas');
  canvas.width = PITCH_OUT_W;
  canvas.height = PITCH_OUT_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize image cropper.');
  }

  if (useTransparentBg) {
    ctx.clearRect(0, 0, PITCH_OUT_W, PITCH_OUT_H);
  } else {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, PITCH_OUT_W, PITCH_OUT_H);
  }

  const outRatio = PITCH_OUT_W / activeCaptureW;
  const stageImgW = natW * exportBaseImageScale * zoom;
  const stageImgH = natH * exportBaseImageScale * zoom;
  const drawW = stageImgW * outRatio;
  const drawH = stageImgH * outRatio;
  const destCx = PITCH_OUT_W / 2 + offset.x * outRatio;
  const destCy = (PHOTO_BASE_Y + offset.y - captureTopY) * outRatio;
  const drawX = destCx - drawW / 2;
  const drawY = destCy - drawH / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, drawX, drawY, drawW, drawH);

  if (useTransparentBg) {
    return exportTransparentCanvas(canvas);
  }

  let dataUrl = canvas.toDataURL('image/jpeg', 0.84);
  if (dataUrl.length > MAX_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.62);
  }
  if (dataUrl.length > MAX_DATA_URL_LENGTH) {
    dataUrl = canvas.toDataURL('image/jpeg', 0.45);
  }
  return dataUrl;
}

export const CircularPhotoCropper: React.FC<CircularPhotoCropperProps> = ({
  profileImageSrc,
  fieldImageSrc,
  imageSrc,
  initialActivePanel,
  title = 'Fit Profile & Field Photos',
  busy = false,
  confirmLabel = 'Apply Photos',
  initialSkinTone,
  externalError = null,
  onCancel,
  onConfirm,
}) => {
  const resolvedInitialProfile = profileImageSrc !== undefined ? profileImageSrc : imageSrc || '';
  const resolvedInitialField = fieldImageSrc !== undefined ? fieldImageSrc : imageSrc || '';

  const [profileSrc, setProfileSrc] = useState<string>(resolvedInitialProfile);
  const [fieldSrc, setFieldSrc] = useState<string>(resolvedInitialField);
  const [activePanel, setActivePanel] = useState<'profile' | 'field'>(() => {
    if (initialActivePanel) return initialActivePanel;
    if (!resolvedInitialProfile && resolvedInitialField) return 'field';
    return 'profile';
  });

  // Left Panel (Profile — formal) independent state
  const [profileNaturalSize, setProfileNaturalSize] = useState<{ w: number; h: number }>({
    w: BASE_CAPTURE_W,
    h: BASE_CAPTURE_W,
  });
  const [profileReady, setProfileReady] = useState(false);
  const [profileZoom, setProfileZoom] = useState<number>(1);
  const [profileOffset, setProfileOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [profileCutoutUrl, setProfileCutoutUrl] = useState<string | null>(null);
  const [removingProfileBg, setRemovingProfileBg] = useState<boolean>(Boolean(resolvedInitialProfile));

  // Right Panel (Field — sport theme) independent state
  const [fieldNaturalSize, setFieldNaturalSize] = useState<{ w: number; h: number }>({
    w: BASE_CAPTURE_W,
    h: BASE_CAPTURE_W,
  });
  const [fieldReady, setFieldReady] = useState(false);
  const [fieldZoom, setFieldZoom] = useState<number>(1);
  const [fieldOffset, setFieldOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [shoulderScale, setShoulderScale] = useState<number>(1);
  const [fieldCutoutUrl, setFieldCutoutUrl] = useState<string | null>(null);
  const [removingFieldBg, setRemovingFieldBg] = useState<boolean>(Boolean(resolvedInitialField));

  const [draggingPanel, setDraggingPanel] = useState<'profile' | 'field' | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [bgError, setBgError] = useState<string | null>(null);

  const previewKitColor: StandardTeamColor = 'Blue';
  const [skinTone, setSkinTone] = useState<string>(() =>
    normalizeHexColor(initialSkinTone, DEFAULT_NECK_SKIN_TONE)
  );
  const [autoDetectedSkinTone, setAutoDetectedSkinTone] = useState<string | null>(null);

  // Deduplicate cutout computation when both panels share a source or one is swapped
  const cutoutPromiseCacheRef = useRef<Map<string, Promise<PortraitCutoutPair>>>(new Map());
  const getCutoutForSrc = useCallback((src: string) => {
    let promise = cutoutPromiseCacheRef.current.get(src);
    if (!promise) {
      promise = removePortraitBackgroundDual(src);
      cutoutPromiseCacheRef.current.set(src, promise);
    }
    return promise;
  }, []);

  // Process Profile photo cutout
  useEffect(() => {
    if (!profileSrc) {
      setProfileCutoutUrl(null);
      setRemovingProfileBg(false);
      setProfileReady(false);
      return;
    }
    let active = true;
    setRemovingProfileBg(true);
    setProfileCutoutUrl(null);
    getCutoutForSrc(profileSrc)
      .then((pair) => {
        if (!active) return;
        setProfileCutoutUrl(pair.profileCutoutUrl);
      })
      .catch((err) => {
        if (!active) return;
        console.warn('Profile photo cutout fallback:', err);
        setBgError(
          err instanceof Error ? err.message : 'Using original photo fallback for alignment.'
        );
      })
      .finally(() => {
        if (active) setRemovingProfileBg(false);
      });

    return () => {
      active = false;
    };
  }, [profileSrc, getCutoutForSrc]);

  // Process Field (sport) photo cutout + auto neck skin tone
  useEffect(() => {
    if (!fieldSrc) {
      setFieldCutoutUrl(null);
      setRemovingFieldBg(false);
      setFieldReady(false);
      return;
    }
    let active = true;
    setRemovingFieldBg(true);
    setFieldCutoutUrl(null);
    getCutoutForSrc(fieldSrc)
      .then((pair) => {
        if (!active) return;
        setFieldCutoutUrl(pair.pitchCutoutUrl);
        if (pair.detectedSkinTone && /^#[0-9a-fA-F]{6}$/.test(pair.detectedSkinTone)) {
          const matched = pair.detectedSkinTone.toLowerCase();
          setAutoDetectedSkinTone(matched);
          setSkinTone(matched);
        }
      })
      .catch((err) => {
        if (!active) return;
        console.warn('Field photo cutout fallback:', err);
        setBgError(
          err instanceof Error ? err.message : 'Using original photo fallback for alignment.'
        );
      })
      .finally(() => {
        if (active) setRemovingFieldBg(false);
      });

    return () => {
      active = false;
    };
  }, [fieldSrc, getCutoutForSrc]);

  const activeProfileSrc = profileCutoutUrl || profileSrc;
  const activeFieldSrc = fieldCutoutUrl || fieldSrc;
  const isRemovingAny = removingProfileBg || removingFieldBg;
  const isLocked = busy || isRemovingAny || exporting;

  // Probe natural dimensions for Profile image
  useEffect(() => {
    if (!activeProfileSrc) {
      setProfileReady(false);
      return;
    }
    let cancelled = false;
    const probe = new Image();
    if (activeProfileSrc.startsWith('http://') || activeProfileSrc.startsWith('https://')) {
      probe.crossOrigin = 'anonymous';
    }
    probe.onload = () => {
      if (!cancelled && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        setProfileNaturalSize({ w: probe.naturalWidth, h: probe.naturalHeight });
        setProfileReady(true);
      }
    };
    probe.src = activeProfileSrc;
    return () => {
      cancelled = true;
    };
  }, [activeProfileSrc]);

  // Probe natural dimensions for Field image
  useEffect(() => {
    if (!activeFieldSrc) {
      setFieldReady(false);
      return;
    }
    let cancelled = false;
    const probe = new Image();
    if (activeFieldSrc.startsWith('http://') || activeFieldSrc.startsWith('https://')) {
      probe.crossOrigin = 'anonymous';
    }
    probe.onload = () => {
      if (!cancelled && probe.naturalWidth > 0 && probe.naturalHeight > 0) {
        setFieldNaturalSize({ w: probe.naturalWidth, h: probe.naturalHeight });
        setFieldReady(true);
      }
    };
    probe.src = activeFieldSrc;
    return () => {
      cancelled = true;
    };
  }, [activeFieldSrc]);

  const dragOriginRef = useRef<{
    panel: 'profile' | 'field';
    pointerX: number;
    pointerY: number;
    startX: number;
    startY: number;
  } | null>(null);

  // Geometry for Profile panel (independent of shoulderScale)
  const profileBaseImageScale =
    BASE_CAPTURE_W / Math.max(1, Math.min(profileNaturalSize.w, profileNaturalSize.h));
  const profileRenderW = profileNaturalSize.w * profileBaseImageScale * profileZoom;
  const profileRenderH = profileNaturalSize.h * profileBaseImageScale * profileZoom;
  const largeProfileCx = PROFILE_CIRCLE_SIZE / 2 + profileOffset.x * PROFILE_PREVIEW_RATIO;
  const largeProfileCy = PROFILE_CIRCLE_SIZE / 2 + profileOffset.y * PROFILE_PREVIEW_RATIO;

  // Geometry for Field panel (shoulder-calibrated open headroom)
  const activeCaptureW = BASE_CAPTURE_W * shoulderScale;
  const pitchRatio = activeCaptureW / PITCH_PORTRAIT_W;
  const shouldersW = Math.round(PITCH_SHOULDERS_W * pitchRatio);
  const shouldersH = Math.round(PITCH_SHOULDERS_H * pitchRatio);
  const captureCx = STAGE_W / 2;
  const captureTop = ANCHOR_Y - PITCH_NECKLINE_Y_IN_PORTRAIT * pitchRatio;
  const shouldersTop = captureTop + PITCH_SHOULDERS_TOP_IN_PORTRAIT * pitchRatio;

  const fieldBaseImageScale =
    BASE_CAPTURE_W / Math.max(1, Math.min(fieldNaturalSize.w, fieldNaturalSize.h));
  const fieldRenderW = fieldNaturalSize.w * fieldBaseImageScale * fieldZoom;
  const fieldRenderH = fieldNaturalSize.h * fieldBaseImageScale * fieldZoom;

  const clampProfileOffset = useCallback(
    (nextX: number, nextY: number, nextZoom: number) => {
      const scaledW = profileNaturalSize.w * profileBaseImageScale * nextZoom;
      const scaledH = profileNaturalSize.h * profileBaseImageScale * nextZoom;
      const maxX = Math.max(BASE_CAPTURE_W * 0.9, Math.abs(scaledW - BASE_CAPTURE_W) / 2 + 120);
      const maxY = Math.max(BASE_CAPTURE_W * 0.9, Math.abs(scaledH - BASE_CAPTURE_W) / 2 + 120);
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [profileNaturalSize, profileBaseImageScale]
  );

  const clampFieldOffset = useCallback(
    (nextX: number, nextY: number, nextZoom: number, nextShoulderScale: number) => {
      const scaledW = fieldNaturalSize.w * fieldBaseImageScale * nextZoom;
      const scaledH = fieldNaturalSize.h * fieldBaseImageScale * nextZoom;
      const captureDim = BASE_CAPTURE_W * nextShoulderScale;
      const maxX = Math.max(captureDim * 0.9, Math.abs(scaledW - captureDim) / 2 + 120);
      const maxY = Math.max(captureDim * 0.9, Math.abs(scaledH - captureDim) / 2 + 120);
      return {
        x: Math.max(-maxX, Math.min(maxX, nextX)),
        y: Math.max(-maxY, Math.min(maxY, nextY)),
      };
    },
    [fieldNaturalSize, fieldBaseImageScale]
  );

  const applyProfileZoom = useCallback(
    (nextRawZoom: number) => {
      const clampedZoom =
        Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextRawZoom)) * 100) / 100;
      setProfileZoom(clampedZoom);
      setProfileOffset((prev) => clampProfileOffset(prev.x, prev.y, clampedZoom));
    },
    [clampProfileOffset]
  );

  const applyFieldZoom = useCallback(
    (nextRawZoom: number) => {
      const clampedZoom =
        Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextRawZoom)) * 100) / 100;
      setFieldZoom(clampedZoom);
      setFieldOffset((prev) => clampFieldOffset(prev.x, prev.y, clampedZoom, shoulderScale));
    },
    [clampFieldOffset, shoulderScale]
  );

  const applyShoulderScale = useCallback(
    (nextRawScale: number) => {
      const clampedScale =
        Math.round(Math.max(MIN_SHOULDER_SCALE, Math.min(MAX_SHOULDER_SCALE, nextRawScale)) * 100) /
        100;
      setShoulderScale(clampedScale);
      setFieldOffset((prev) => clampFieldOffset(prev.x, prev.y, fieldZoom, clampedScale));
    },
    [clampFieldOffset, fieldZoom]
  );

  const handlePanelFilePick = (panel: 'profile' | 'field', e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setExportError(null);
    setBgError(null);

    const reader = new FileReader();
    reader.onerror = () => setExportError('Could not read the selected image file.');
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        if (panel === 'profile') {
          setProfileSrc(reader.result);
          setProfileZoom(1);
          setProfileOffset({ x: 0, y: 0 });
          setActivePanel('profile');
        } else {
          setFieldSrc(reader.result);
          setFieldZoom(1);
          setFieldOffset({ x: 0, y: 0 });
          setActivePanel('field');
        }
      } else {
        setExportError('Invalid image file.');
      }
    };
    reader.readAsDataURL(file);
  };

  const handlePointerDown = (panel: 'profile' | 'field', e: React.PointerEvent<HTMLDivElement>) => {
    setActivePanel(panel);
    const hasImage = panel === 'profile' ? Boolean(profileSrc) : Boolean(fieldSrc);
    if (isLocked || !hasImage) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }
    const startOffset = panel === 'profile' ? profileOffset : fieldOffset;
    setDraggingPanel(panel);
    dragOriginRef.current = {
      panel,
      pointerX: e.clientX,
      pointerY: e.clientY,
      startX: startOffset.x,
      startY: startOffset.y,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingPanel || !dragOriginRef.current) return;
    const origin = dragOriginRef.current;
    const scale = origin.panel === 'profile' ? PROFILE_PREVIEW_RATIO : FIELD_STAGE_SCALE;
    const dx = (e.clientX - origin.pointerX) / scale;
    const dy = (e.clientY - origin.pointerY) / scale;
    if (origin.panel === 'profile') {
      setProfileOffset(clampProfileOffset(origin.startX + dx, origin.startY + dy, profileZoom));
    } else {
      setFieldOffset(
        clampFieldOffset(origin.startX + dx, origin.startY + dy, fieldZoom, shoulderScale)
      );
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPanel) {
      setDraggingPanel(null);
      dragOriginRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer already released
      }
    }
  };

  const handleWheel = (panel: 'profile' | 'field', e: React.WheelEvent<HTMLDivElement>) => {
    const hasImage = panel === 'profile' ? Boolean(profileSrc) : Boolean(fieldSrc);
    if (isLocked || !hasImage) return;
    e.preventDefault();
    setActivePanel(panel);
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    if (panel === 'profile') {
      applyProfileZoom(profileZoom + delta);
    } else {
      applyFieldZoom(fieldZoom + delta);
    }
  };

  const handleReset = () => {
    if (activePanel === 'profile') {
      setProfileZoom(1);
      setProfileOffset({ x: 0, y: 0 });
    } else {
      setFieldZoom(1);
      setShoulderScale(1);
      setFieldOffset({ x: 0, y: 0 });
    }
  };

  const handleConfirmCrop = async () => {
    setExportError(null);
    setExporting(true);
    try {
      const [profileImg, pitchImg] = await Promise.all([
        activeProfileSrc ? loadHtmlImage(activeProfileSrc) : Promise.resolve(null),
        activeFieldSrc ? loadHtmlImage(activeFieldSrc) : Promise.resolve(null),
      ]);

      const profilePhotoDataUrl = profileImg
        ? renderProfileCanvas(profileImg, Boolean(profileCutoutUrl), profileZoom, profileOffset)
        : '';

      const pitchPhotoDataUrl = pitchImg
        ? renderPitchCanvas(
            pitchImg,
            Boolean(fieldCutoutUrl),
            fieldZoom,
            fieldOffset,
            activeCaptureW,
            captureTop
          )
        : '';

      onConfirm({
        profilePhotoDataUrl,
        pitchPhotoDataUrl,
        skinTone: normalizeHexColor(skinTone, DEFAULT_NECK_SKIN_TONE),
      });
    } catch {
      setExportError(
        'Unable to export this photo. Please try choosing an image file from your device.'
      );
    } finally {
      setExporting(false);
    }
  };

  const isFieldRemoteHttp =
    activeFieldSrc.startsWith('http://') || activeFieldSrc.startsWith('https://');
  const isProfileRemoteHttp =
    activeProfileSrc.startsWith('http://') || activeProfileSrc.startsWith('https://');
  const previewKitIndex = STANDARD_TEAM_COLORS.indexOf(previewKitColor);

  const activeZoom = activePanel === 'profile' ? profileZoom : fieldZoom;
  const activePanelHasImage = activePanel === 'profile' ? Boolean(profileSrc) : Boolean(fieldSrc);
  const canConfirm =
    !isLocked &&
    ((Boolean(profileSrc) && profileReady) || (Boolean(fieldSrc) && fieldReady));

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/75 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="photo-cropper-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden my-auto">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <h3 id="photo-cropper-title" className="text-base font-semibold text-slate-900">
            {title}
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isLocked || !activePanelHasImage}
              onClick={handleReset}
              className="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 inline-flex items-center gap-1 disabled:opacity-40"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
            <button
              type="button"
              disabled={isLocked}
              onClick={onCancel}
              aria-label="Close photo editor"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Two Equal-Size Side-by-Side Independent Panels: Left = Profile (Formal), Right = Field (Sport) */}
        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-3.5 justify-items-center">
            {/* Left Panel: Profile Photo (can be formal) */}
            <div className="flex flex-col items-center gap-2 w-full">
              <div
                onPointerDown={(e) => handlePointerDown('profile', e)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onWheel={(e) => handleWheel('profile', e)}
                style={{ width: PANEL_W, height: PANEL_H }}
                className={`relative rounded-xl overflow-hidden select-none touch-none bg-slate-900 border flex items-center justify-center shadow-inner transition-shadow ${
                  activePanel === 'profile'
                    ? 'ring-2 ring-emerald-500 border-emerald-500'
                    : 'border-slate-200'
                } ${
                  draggingPanel === 'profile'
                    ? 'cursor-grabbing'
                    : isLocked
                      ? 'cursor-wait'
                      : profileSrc
                        ? 'cursor-grab'
                        : 'cursor-default'
                }`}
              >
                {profileSrc ? (
                  <div
                    style={{ width: PROFILE_CIRCLE_SIZE, height: PROFILE_CIRCLE_SIZE }}
                    className="relative rounded-full bg-gradient-to-b from-[#0b1f44] to-[#173b7a] border-2 border-white/80 overflow-hidden shadow-md pointer-events-none"
                  >
                    <img
                      src={activeProfileSrc}
                      alt="Profile preview"
                      crossOrigin={isProfileRemoteHttp ? 'anonymous' : undefined}
                      draggable={false}
                      style={{
                        width: `${profileRenderW * PROFILE_PREVIEW_RATIO}px`,
                        height: `${profileRenderH * PROFILE_PREVIEW_RATIO}px`,
                        left: `${largeProfileCx}px`,
                        top: `${largeProfileCy}px`,
                        transform: 'translate(-50%, -50%)',
                      }}
                      className="absolute max-w-none pointer-events-none select-none"
                    />
                  </div>
                ) : (
                  <label
                    onPointerDown={(e) => e.stopPropagation()}
                    className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center cursor-pointer text-slate-300 hover:text-white transition-colors"
                  >
                    <div className="w-12 h-12 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center">
                      <Camera className="w-5 h-5 text-emerald-400" />
                    </div>
                    <span className="text-xs font-semibold">Upload Profile Photo</span>
                    <span className="text-[10px] text-slate-400">Can be formal</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={isLocked}
                      onChange={(e) => handlePanelFilePick('profile', e)}
                      className="hidden"
                    />
                  </label>
                )}

                {removingProfileBg && (
                  <div className="absolute inset-0 z-40 bg-slate-950/70 flex flex-col items-center justify-center gap-2 text-white">
                    <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 w-full max-w-[216px]">
                <button
                  type="button"
                  onClick={() => setActivePanel('profile')}
                  className={`text-xs font-bold transition-colors ${
                    activePanel === 'profile' ? 'text-emerald-700' : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  Profile <span className="font-normal text-slate-400">(formal)</span>
                </button>
                <label className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer transition-colors">
                  <Upload className="w-3 h-3 text-emerald-700" />
                  {profileSrc ? 'Change' : 'Upload'}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isLocked}
                    onChange={(e) => handlePanelFilePick('profile', e)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Right Panel: Field Icon (sport theme) */}
            <div className="flex flex-col items-center gap-2 w-full">
              <div
                onPointerDown={(e) => handlePointerDown('field', e)}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onWheel={(e) => handleWheel('field', e)}
                style={{ width: PANEL_W, height: PANEL_H }}
                className={`relative rounded-xl overflow-hidden select-none touch-none border shadow-inner pitch-stripes transition-shadow ${
                  activePanel === 'field'
                    ? 'ring-2 ring-emerald-500 border-emerald-500'
                    : 'border-slate-200'
                } ${
                  draggingPanel === 'field'
                    ? 'cursor-grabbing'
                    : isLocked
                      ? 'cursor-wait'
                      : fieldSrc
                        ? 'cursor-grab'
                        : 'cursor-default'
                }`}
              >
                <div
                  style={{
                    width: STAGE_W,
                    height: STAGE_H,
                    transform: `scale(${FIELD_STAGE_SCALE})`,
                    transformOrigin: 'bottom center',
                    left: '50%',
                    bottom: 0,
                    marginLeft: -(STAGE_W / 2),
                  }}
                  className="absolute pointer-events-none"
                >
                  {/* Layer 1: Back Interior Collar */}
                  <div
                    aria-hidden="true"
                    style={{
                      width: `${shouldersW}px`,
                      height: `${shouldersH}px`,
                      left: `${captureCx - shouldersW / 2}px`,
                      top: `${shouldersTop}px`,
                    }}
                    className="absolute z-10 pointer-events-none"
                  >
                    <PlayerKitShouldersSvg
                      color={previewKitColor}
                      teamIndex={previewKitIndex}
                      layer="back"
                      skinTone={skinTone}
                      className="w-full h-full"
                    />
                  </div>

                  {/* Layer 2: Draggable & Zoomable Sport Photo */}
                  {fieldSrc && (
                    <img
                      src={activeFieldSrc}
                      alt="Field alignment preview"
                      crossOrigin={isFieldRemoteHttp ? 'anonymous' : undefined}
                      draggable={false}
                      onLoad={(e) => {
                        const target = e.currentTarget;
                        if (target.naturalWidth > 0 && target.naturalHeight > 0) {
                          setFieldNaturalSize({
                            w: target.naturalWidth,
                            h: target.naturalHeight,
                          });
                          setFieldReady(true);
                        }
                      }}
                      style={{
                        width: `${fieldRenderW}px`,
                        height: `${fieldRenderH}px`,
                        left: `${captureCx + fieldOffset.x}px`,
                        top: `${PHOTO_BASE_Y + fieldOffset.y}px`,
                        transform: 'translate(-50%, -50%)',
                      }}
                      className="absolute z-20 max-w-none pointer-events-none select-none"
                    />
                  )}

                  {/* Layer 3: Front Pro Realistic Soccer Jersey Shoulders */}
                  <div
                    aria-hidden="true"
                    style={{
                      width: `${shouldersW}px`,
                      height: `${shouldersH}px`,
                      left: `${captureCx - shouldersW / 2}px`,
                      top: `${shouldersTop}px`,
                    }}
                    className="absolute z-30 pointer-events-none"
                  >
                    <PlayerKitShouldersSvg
                      color={previewKitColor}
                      teamIndex={previewKitIndex}
                      layer="front"
                      skinTone={skinTone}
                      className="w-full h-full drop-shadow-[0_4px_10px_rgba(0,0,0,0.5)]"
                    />
                  </div>

                  {/* Layer 4: Dashed Neck-Opening & Shoulder Alignment Guide */}
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 96 36"
                    fill="none"
                    style={{
                      width: `${shouldersW}px`,
                      height: `${shouldersH}px`,
                      left: `${captureCx - shouldersW / 2}px`,
                      top: `${shouldersTop}px`,
                    }}
                    className="absolute z-30 pointer-events-none overflow-visible"
                  >
                    <path
                      d="M32.8 6.0C36.8 12.8 42.0 16.5 48 16.5C54.0 16.5 59.2 12.8 63.2 6.0"
                      stroke="#ffffff"
                      strokeOpacity="0.9"
                      strokeWidth="1.3"
                      strokeDasharray="3.2 2.6"
                      strokeLinecap="round"
                    />
                    <path
                      d="M1.2 35.6C2.4 30.2 3.8 25.2 5.6 20.6C6.6 17.2 8.4 14.6 11.7 12.8C16.6 10.2 24.8 7.8 32.8 6.0M63.2 6.0C71.2 7.8 79.4 10.2 84.3 12.8C87.6 14.6 89.4 17.2 90.4 20.6C92.2 25.2 93.6 30.2 94.8 35.6"
                      stroke="#ffffff"
                      strokeOpacity="0.62"
                      strokeWidth="1"
                      strokeDasharray="3.2 3.2"
                      strokeLinecap="round"
                    />
                  </svg>
                </div>

                {!fieldSrc && (
                  <label
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute inset-x-3 top-6 z-40 flex flex-col items-center justify-center gap-1.5 px-3 py-4 rounded-xl bg-slate-950/65 hover:bg-slate-950/80 border border-white/25 text-center cursor-pointer text-white transition-colors"
                  >
                    <Camera className="w-5 h-5 text-emerald-400" />
                    <span className="text-xs font-semibold">Upload Sport Photo</span>
                    <span className="text-[10px] text-slate-300">Sport-themed for pitch</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={isLocked}
                      onChange={(e) => handlePanelFilePick('field', e)}
                      className="hidden"
                    />
                  </label>
                )}

                {draggingPanel === 'field' && (
                  <div
                    aria-hidden="true"
                    className="absolute left-1/2 top-0 bottom-0 w-px bg-white/35 z-30 pointer-events-none"
                  />
                )}

                {removingFieldBg && (
                  <div className="absolute inset-0 z-40 bg-slate-950/70 flex flex-col items-center justify-center gap-2 text-white">
                    <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 w-full max-w-[216px]">
                <button
                  type="button"
                  onClick={() => setActivePanel('field')}
                  className={`text-xs font-bold transition-colors ${
                    activePanel === 'field' ? 'text-emerald-700' : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  Field <span className="font-normal text-slate-400">(sport)</span>
                </button>
                <label className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer transition-colors">
                  <Upload className="w-3 h-3 text-emerald-700" />
                  {fieldSrc ? 'Change' : 'Upload'}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isLocked}
                    onChange={(e) => handlePanelFilePick('field', e)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>

          {bgError && (
            <div className="w-full p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
              {bgError}
            </div>
          )}

          {/* Natural Neck Skin Match Controls (for Field jersey) */}
          <div className="w-full rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-700 shrink-0">
                Neck Skin Match
              </span>
              <div className="flex items-center gap-1.5 flex-wrap justify-end">
                {autoDetectedSkinTone && (
                  <button
                    type="button"
                    disabled={isLocked}
                    onClick={() => setSkinTone(autoDetectedSkinTone)}
                    title="Use auto-sampled skin tone from sport photo"
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold transition-all disabled:opacity-50 ${
                      skinTone.toLowerCase() === autoDetectedSkinTone.toLowerCase()
                        ? 'border-slate-900 bg-white text-slate-900 ring-1 ring-slate-900'
                        : 'border-slate-300 bg-white/80 text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <span
                      className="w-2.5 h-2.5 rounded-full border border-black/15 shrink-0"
                      style={{ backgroundColor: autoDetectedSkinTone }}
                    />
                    Auto
                  </button>
                )}
                {SKIN_TONE_PRESETS.map((preset) => {
                  const active = skinTone.toLowerCase() === preset.hex.toLowerCase();
                  return (
                    <button
                      key={preset.hex}
                      type="button"
                      disabled={isLocked}
                      onClick={() => setSkinTone(preset.hex)}
                      title={`${preset.label} skin tone`}
                      aria-label={`Set neck skin tone to ${preset.label}`}
                      style={{ backgroundColor: preset.hex }}
                      className={`w-4 h-4 rounded-full border border-black/20 transition-transform disabled:opacity-50 ${
                        active
                          ? 'ring-2 ring-slate-900 ring-offset-1 scale-110'
                          : 'hover:scale-110'
                      }`}
                    />
                  );
                })}
                <label
                  title="Fine-tune exact skin tone color"
                  className="w-5 h-5 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 flex items-center justify-center cursor-pointer transition-colors relative overflow-hidden"
                >
                  <Pipette className="w-3 h-3" />
                  <input
                    type="color"
                    disabled={isLocked}
                    value={skinTone}
                    onChange={(e) =>
                      setSkinTone(normalizeHexColor(e.target.value, DEFAULT_NECK_SKIN_TONE))
                    }
                    aria-label="Custom neck skin tone color"
                    className="absolute inset-0 opacity-0 cursor-pointer"
                  />
                </label>
              </div>
            </div>
          </div>

          {/* Dual Independent Controls: Active Panel Zoom + Field Shoulder & Collar Size */}
          <div className="space-y-3 pt-1">
            {/* Control 1: Active Photo Zoom */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-700">Photo Size (Zoom)</span>
                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[10px] font-semibold">
                    <button
                      type="button"
                      onClick={() => setActivePanel('profile')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        activePanel === 'profile'
                          ? 'bg-white text-emerald-700 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Profile
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePanel('field')}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        activePanel === 'field'
                          ? 'bg-white text-emerald-700 shadow-2xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Field
                    </button>
                  </div>
                </div>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {Math.round(activeZoom * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={isLocked || !activePanelHasImage || activeZoom <= MIN_ZOOM}
                  onClick={() =>
                    activePanel === 'profile'
                      ? applyProfileZoom(profileZoom - 0.12)
                      : applyFieldZoom(fieldZoom - 0.12)
                  }
                  aria-label="Zoom out photo"
                  className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <input
                  type="range"
                  min={MIN_ZOOM}
                  max={MAX_ZOOM}
                  step={0.02}
                  value={activeZoom}
                  disabled={isLocked || !activePanelHasImage}
                  onChange={(e) =>
                    activePanel === 'profile'
                      ? applyProfileZoom(Number(e.target.value))
                      : applyFieldZoom(Number(e.target.value))
                  }
                  aria-label="Photo zoom level"
                  className="w-full accent-emerald-700 cursor-pointer disabled:opacity-40"
                />
                <button
                  type="button"
                  disabled={isLocked || !activePanelHasImage || activeZoom >= MAX_ZOOM}
                  onClick={() =>
                    activePanel === 'profile'
                      ? applyProfileZoom(profileZoom + 0.12)
                      : applyFieldZoom(fieldZoom + 0.12)
                  }
                  aria-label="Zoom in photo"
                  className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Control 2: Shoulder & Collar Size (Field Jersey) */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-700">Shoulder &amp; Collar Size (Field)</span>
                <span className="font-mono-tabular font-semibold text-slate-900">
                  {Math.round(shoulderScale * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  disabled={isLocked || !fieldSrc || shoulderScale <= MIN_SHOULDER_SCALE}
                  onClick={() => applyShoulderScale(shoulderScale - 0.08)}
                  aria-label="Shrink jersey shoulders"
                  className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                >
                  <Minimize2 className="w-3.5 h-3.5" />
                </button>
                <input
                  type="range"
                  min={MIN_SHOULDER_SCALE}
                  max={MAX_SHOULDER_SCALE}
                  step={0.02}
                  value={shoulderScale}
                  disabled={isLocked || !fieldSrc}
                  onChange={(e) => applyShoulderScale(Number(e.target.value))}
                  aria-label="Shoulder and collar size"
                  className="w-full accent-slate-800 cursor-pointer disabled:opacity-40"
                />
                <button
                  type="button"
                  disabled={isLocked || !fieldSrc || shoulderScale >= MAX_SHOULDER_SCALE}
                  onClick={() => applyShoulderScale(shoulderScale + 0.08)}
                  aria-label="Expand jersey shoulders"
                  className="w-8 h-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 flex items-center justify-center shrink-0 disabled:opacity-40 transition-colors"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>

          {(exportError || externalError) && (
            <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
              {exportError || externalError}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isLocked}
            onClick={onCancel}
            className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-40 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={handleConfirmCrop}
            className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
          >
            {busy || exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            {busy || exporting ? 'Saving...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};

import { useCallback, useEffect, useRef, useState } from 'react';

export interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

interface UseMapCameraOptions {
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly initialFocusPoint?: { readonly x: number; readonly y: number };
  readonly rightInset?: number;
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly minZoomRatio?: number;
  readonly maxZoomRatio?: number;
}

const DRAG_THRESHOLD_PX = 6;
/** Starting zoom on small screens: hexes about 42px wide, large enough to tap. */
const TOUCH_START_SCALE = 0.7;
const TOUCH_MAX_SCALE = 1.4;

/** Screen space covered by the floating panels. Mirrors the breakpoints in app.css. */
export function computeViewportInsets(drawerOpen: boolean) {
  const width = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const height = typeof window === 'undefined' ? 860 : window.innerHeight;
  if (width > 960) {
    return { topInset: 62, rightInset: drawerOpen ? 360 : 0, bottomInset: 0 };
  }
  if (width > height && height <= 600) {
    return { topInset: 56, rightInset: drawerOpen ? 316 : 0, bottomInset: 0 };
  }
  return { topInset: 88, rightInset: 0, bottomInset: drawerOpen ? Math.round(height * 0.3) : 0 };
}

export function useMapCamera({
  imageWidth,
  imageHeight,
  initialFocusPoint,
  rightInset = 0,
  topInset = 0,
  bottomInset = 0,
  minZoomRatio = 0.85,
  maxZoomRatio = 4.5,
}: UseMapCameraOptions) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 1280, height: 860 });
  const [camera, setCamera] = useState<CameraState>({ x: 0, y: 0, scale: 0.7 });
  const [isDragging, setIsDragging] = useState(false);

  const initializedRef = useRef(false);
  const initialFocusRef = useRef(initialFocusPoint);
  const rightInsetRef = useRef(rightInset);
  const topInsetRef = useRef(topInset);
  const bottomInsetRef = useRef(bottomInset);
  rightInsetRef.current = rightInset;
  topInsetRef.current = topInset;
  bottomInsetRef.current = bottomInset;
  const fitScaleRef = useRef(0.5);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickRef = useRef(false);

  const computeFitScale = useCallback(
    (vw: number, vh: number) => {
      if (vw <= 0 || vh <= 0) return 0.5;
      const safeW = Math.max(240, vw - rightInsetRef.current - 24);
      const safeH = Math.max(160, vh - topInsetRef.current - bottomInsetRef.current - 16);
      return Math.min(safeW / imageWidth, safeH / imageHeight);
    },
    [imageWidth, imageHeight],
  );

  const clampCamera = useCallback(
    (next: CameraState, vw: number, vh: number): CameraState => {
      const fit = computeFitScale(vw, vh);
      const minScale = Math.max(0.1, fit * minZoomRatio);
      const maxScale = Math.max(minScale * 2, fit * maxZoomRatio, TOUCH_MAX_SCALE);
      const scale = Math.min(maxScale, Math.max(minScale, next.scale));

      const mapW = imageWidth * scale;
      const mapH = imageHeight * scale;
      const keepVisibleX = Math.min(180, mapW * 0.45);
      const keepVisibleY = Math.min(150, mapH * 0.45);

      const minX = keepVisibleX - mapW;
      const maxX = vw - keepVisibleX;
      const minY = keepVisibleY - mapH;
      const maxY = vh - keepVisibleY;

      return {
        scale,
        x: Math.min(maxX, Math.max(minX, next.x)),
        y: Math.min(maxY, Math.max(minY, next.y)),
      };
    },
    [computeFitScale, imageWidth, imageHeight, minZoomRatio, maxZoomRatio],
  );

  const fitToViewport = useCallback(
    (vw = viewportSize.width, vh = viewportSize.height) => {
      const fit = computeFitScale(vw, vh);
      fitScaleRef.current = fit;
      const safeRight = rightInsetRef.current;
      const safeTop = topInsetRef.current;
      const safeBottom = bottomInsetRef.current;
      const availW = Math.max(240, vw - safeRight);
      const availH = Math.max(160, vh - safeTop - safeBottom);
      setCamera({
        scale: fit,
        x: (availW - imageWidth * fit) / 2,
        y: safeTop + (availH - imageHeight * fit) / 2,
      });
    },
    [viewportSize.width, viewportSize.height, computeFitScale, imageWidth, imageHeight],
  );

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;

    const updateSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setViewportSize({ width, height });
      const newFit = computeFitScale(width, height);
      const prevFit = fitScaleRef.current;
      fitScaleRef.current = newFit;

      if (!initializedRef.current) {
        initializedRef.current = true;
        const coverScale = Math.max(width / imageWidth, height / imageHeight);
        const startScale = Math.max(
          newFit,
          coverScale * 1.12,
          window.innerWidth <= 960 ? TOUCH_START_SCALE : 0,
        );
        const mapW = imageWidth * startScale;
        const mapH = imageHeight * startScale;
        const focus = initialFocusRef.current ?? { x: imageWidth / 2, y: imageHeight / 2 };
        const centerX = Math.max(80, (width - rightInsetRef.current) / 2);
        const availH = Math.max(160, height - topInsetRef.current - bottomInsetRef.current);
        const centerY = topInsetRef.current + availH / 2;
        const rawX = centerX - focus.x * startScale;
        const rawY = centerY - focus.y * startScale;
        setCamera({
          scale: startScale,
          x: Math.min(0, Math.max(width - mapW, rawX)),
          y: Math.min(0, Math.max(height - mapH, rawY)),
        });
      } else {
        const ratio = prevFit > 0 ? newFit / prevFit : 1;
        setCamera((prev) =>
          clampCamera(
            {
              scale: prev.scale * ratio,
              x: prev.x,
              y: prev.y,
            },
            width,
            height,
          ),
        );
      }
    };

    const rect = el.getBoundingClientRect();
    updateSize(rect.width, rect.height);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateSize(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [computeFitScale, clampCamera, imageWidth, imageHeight]);

  const zoomAtPoint = useCallback(
    (factor: number, clientX: number, clientY: number) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;

      setCamera((prev) => {
        const clamped = clampCamera({ ...prev, scale: prev.scale * factor }, rect.width, rect.height);
        const ratio = clamped.scale / prev.scale;
        return clampCamera(
          {
            scale: clamped.scale,
            x: sx - (sx - prev.x) * ratio,
            y: sy - (sy - prev.y) * ratio,
          },
          rect.width,
          rect.height,
        );
      });
    },
    [clampCamera],
  );

  const zoomByStep = useCallback(
    (factor: number) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      zoomAtPoint(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
    },
    [zoomAtPoint],
  );

  const panBy = useCallback(
    (dx: number, dy: number) => {
      setCamera((prev) =>
        clampCamera(
          { ...prev, x: prev.x + dx, y: prev.y + dy },
          viewportSize.width,
          viewportSize.height,
        ),
      );
    },
    [clampCamera, viewportSize.width, viewportSize.height],
  );

  const centerOnMapPoint = useCallback(
    (mapX: number, mapY: number, minZoomMultiplier = 1.65) => {
      const vw = viewportSize.width;
      const vh = viewportSize.height;
      const fit = fitScaleRef.current;
      const centerX = Math.max(80, (vw - rightInsetRef.current) / 2);
      const availH = Math.max(160, vh - topInsetRef.current - bottomInsetRef.current);
      const centerY = topInsetRef.current + availH / 2;
      setCamera((prev) => {
        const targetScale = Math.max(prev.scale, fit * minZoomMultiplier);
        return clampCamera(
          {
            scale: targetScale,
            x: centerX - mapX * targetScale,
            y: centerY - mapY * targetScale,
          },
          vw,
          vh,
        );
      });
    },
    [clampCamera, viewportSize.width, viewportSize.height],
  );

  // Native non-passive wheel listener so preventDefault works cleanly without console warnings
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // Smooth proportional zoom for both trackpad pinch/scroll and mouse wheels
      const delta = -event.deltaY;
      const factor = Math.exp(Math.max(-0.25, Math.min(0.25, delta * 0.0022)));
      zoomAtPoint(factor, event.clientX, event.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAtPoint]);

  const handlePointerDown: React.PointerEventHandler<HTMLDivElement> = (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    // Ignore clicks starting inside floating control buttons
    if ((event.target as HTMLElement).closest('.map-controls')) return;

    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointersRef.current.size === 1) {
      dragStartRef.current = { x: event.clientX, y: event.clientY };
      suppressNextClickRef.current = false;
    } else {
      // Multi-touch pinch suppresses click
      suppressNextClickRef.current = true;
    }
  };

  const handlePointerMove: React.PointerEventHandler<HTMLDivElement> = (event) => {
    const prevPtr = pointersRef.current.get(event.pointerId);
    if (!prevPtr) return;

    const el = viewportRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();

    if (pointersRef.current.size === 1) {
      const dx = event.clientX - prevPtr.x;
      const dy = event.clientY - prevPtr.y;
      pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

      const start = dragStartRef.current;
      if (
        start &&
        !suppressNextClickRef.current &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRAG_THRESHOLD_PX
      ) {
        suppressNextClickRef.current = true;
        setIsDragging(true);
      }

      if (suppressNextClickRef.current) {
        setCamera((prev) =>
          clampCamera({ ...prev, x: prev.x + dx, y: prev.y + dy }, rect.width, rect.height),
        );
      }
      return;
    }

    if (pointersRef.current.size === 2) {
      const entries = Array.from(pointersRef.current.entries());
      const otherEntry = entries.find(([id]) => id !== event.pointerId);
      if (!otherEntry) return;
      const other = otherEntry[1];

      const prevMidX = (prevPtr.x + other.x) / 2 - rect.left;
      const prevMidY = (prevPtr.y + other.y) / 2 - rect.top;
      const prevDist = Math.hypot(prevPtr.x - other.x, prevPtr.y - other.y);

      const nextPtr = { x: event.clientX, y: event.clientY };
      pointersRef.current.set(event.pointerId, nextPtr);

      const currMidX = (nextPtr.x + other.x) / 2 - rect.left;
      const currMidY = (nextPtr.y + other.y) / 2 - rect.top;
      const currDist = Math.hypot(nextPtr.x - other.x, nextPtr.y - other.y);

      if (prevDist > 10 && currDist > 10) {
        const scaleFactor = currDist / prevDist;
        setCamera((prev) => {
          const clamped = clampCamera(
            { ...prev, scale: prev.scale * scaleFactor },
            rect.width,
            rect.height,
          );
          const ratio = clamped.scale / prev.scale;
          return clampCamera(
            {
              scale: clamped.scale,
              x: currMidX - (prevMidX - prev.x) * ratio,
              y: currMidY - (prevMidY - prev.y) * ratio,
            },
            rect.width,
            rect.height,
          );
        });
      }
    }
  };

  const handlePointerUpOrCancel: React.PointerEventHandler<HTMLDivElement> = (event) => {
    pointersRef.current.delete(event.pointerId);
    if (pointersRef.current.size === 0) {
      dragStartRef.current = null;
      setIsDragging(false);
    }
  };

  const consumeClickSuppression = useCallback(() => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return true;
    }
    return false;
  }, []);

  const zoomPercent = Math.round((camera.scale / (fitScaleRef.current || 1)) * 100);

  return {
    viewportRef,
    viewportSize,
    camera,
    zoomPercent,
    isDragging,
    fitToViewport,
    zoomByStep,
    panBy,
    centerOnMapPoint,
    handlePointerDown,
    handlePointerMove,
    handlePointerUpOrCancel,
    consumeClickSuppression,
  };
}

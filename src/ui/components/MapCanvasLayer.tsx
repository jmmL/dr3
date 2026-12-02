import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() =>
    typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const sync = () => {
      setDpr(window.devicePixelRatio || 1);
    };
    sync();
    if (typeof window.matchMedia !== 'function') {
      window.addEventListener('resize', sync);
      return () => window.removeEventListener('resize', sync);
    }
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    mq.addEventListener?.('change', sync);
    window.addEventListener('resize', sync);
    return () => {
      mq.removeEventListener?.('change', sync);
      window.removeEventListener('resize', sync);
    };
  }, [dpr]);

  return dpr;
}

interface MapCanvasLayerProps {
  readonly imagePath: string;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly dpr: number;
  readonly cameraX: number;
  readonly cameraY: number;
  readonly scale: number;
}

export const MapCanvasLayer: React.FC<MapCanvasLayerProps> = ({
  imagePath,
  imageWidth,
  imageHeight,
  viewportWidth,
  viewportHeight,
  dpr,
  cameraX,
  cameraY,
  scale,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    let active = true;
    setLoadedImg(null);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (active) setLoadedImg(img);
    };
    img.src = imagePath;
    if (img.complete && img.naturalWidth > 0) {
      setLoadedImg(img);
    }
    return () => {
      active = false;
    };
  }, [imagePath]);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewportWidth <= 0 || viewportHeight <= 0 || scale <= 0) return;

    const backingW = Math.max(1, Math.round(viewportWidth * dpr));
    const backingH = Math.max(1, Math.round(viewportHeight * dpr));
    if (canvas.width !== backingW) canvas.width = backingW;
    if (canvas.height !== backingH) canvas.height = backingH;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, backingW, backingH);
    if (!loadedImg) return;

    const scaleX = backingW / viewportWidth;
    const scaleY = backingH / viewportHeight;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(scale * scaleX, 0, 0, scale * scaleY, cameraX * scaleX, cameraY * scaleY);
    ctx.drawImage(loadedImg, 0, 0, imageWidth, imageHeight);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1 / scale;
    ctx.strokeRect(0, 0, imageWidth, imageHeight);
  }, [loadedImg, viewportWidth, viewportHeight, dpr, cameraX, cameraY, scale, imageWidth, imageHeight]);

  return (
    <canvas
      ref={canvasRef}
      className="board-map-canvas"
      data-testid="board-map-canvas"
      data-map-loaded={loadedImg ? 'true' : 'false'}
      style={{ width: viewportWidth, height: viewportHeight }}
      aria-hidden="true"
    />
  );
};

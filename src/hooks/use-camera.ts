"use client";

import { useEffect, useRef, useState, useCallback } from "react";

export type CameraFacingMode = "environment" | "user";

const METADATA_TIMEOUT_MS = 15_000;

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function abortError() {
  const error = new Error("Camera acquisition cancelled");
  error.name = "AbortError";
  return error;
}

/** Resolve only once the video has real frame dimensions, not merely a stream. */
export function waitForVideoMetadata(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  const isReady = () => video.readyState >= HTMLMediaElement.HAVE_METADATA && video.videoWidth > 0 && video.videoHeight > 0;
  if (signal.aborted) return Promise.reject(abortError());
  if (isReady()) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const finish = (callback: () => void) => {
      cleanup();
      callback();
    };
    const onReady = () => {
      if (isReady()) finish(resolve);
    };
    const onError = () => finish(() => reject(new Error("تعذر قراءة إطار الكاميرا")));
    const onAbort = () => finish(() => reject(abortError()));
    const timeout = window.setTimeout(
      () => finish(() => reject(new Error("انتهت مهلة انتظار صورة الكاميرا"))),
      METADATA_TIMEOUT_MS,
    );
    const cleanup = () => {
      window.clearTimeout(timeout);
      video.removeEventListener("loadedmetadata", onReady);
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };

    video.addEventListener("loadedmetadata", onReady);
    video.addEventListener("loadeddata", onReady);
    video.addEventListener("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    onReady();
  });
}

/**
 * Manages camera acquisition as a cancellable generation. A late getUserMedia
 * result can therefore never replace a newer stream or survive unmount.
 */
export function useCamera() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const generationRef = useRef(0);
  const acquisitionRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [facingMode, setFacingMode] = useState<CameraFacingMode>("environment");

  const detachCurrentStream = useCallback(() => {
    const stream = streamRef.current;
    streamRef.current = null;
    stopStream(stream);

    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // Some embedded browsers throw while their media element is unloading.
      }
      video.srcObject = null;
    }
  }, []);

  const stopCamera = useCallback(() => {
    generationRef.current += 1;
    acquisitionRef.current?.abort();
    acquisitionRef.current = null;
    detachCurrentStream();
    if (mountedRef.current) {
      setCameraActive(false);
      setCameraStarting(false);
    }
  }, [detachCurrentStream]);

  /** Request, attach, and wait for a usable camera frame. */
  const startCamera = useCallback(
    async (requestedFacingMode?: CameraFacingMode) => {
      const generation = ++generationRef.current;
      acquisitionRef.current?.abort();
      detachCurrentStream();

      const controller = new AbortController();
      acquisitionRef.current = controller;
      const nextFacingMode = requestedFacingMode ?? facingMode;
      let acquiredStream: MediaStream | null = null;
      let attached = false;
      const isCurrent = () =>
        mountedRef.current && generationRef.current === generation && !controller.signal.aborted;

      setCameraActive(false);
      setCameraStarting(true);

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("تعذر الوصول إلى الكاميرا. تأكد من منح إذن الوصول.");
        }
        acquiredStream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: nextFacingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        if (!isCurrent()) {
          stopStream(acquiredStream);
          return;
        }

        const video = videoRef.current;
        if (!video) throw new Error("تعذر تهيئة معاينة الكاميرا");
        streamRef.current = acquiredStream;
        attached = true;
        video.srcObject = acquiredStream;

        const track = acquiredStream.getVideoTracks()[0];
        track?.addEventListener(
          "ended",
          () => {
            if (isCurrent() && streamRef.current === acquiredStream) stopCamera();
          },
          { once: true },
        );

        await waitForVideoMetadata(video, controller.signal);
        if (!isCurrent()) return;
        await video.play();
        if (!isCurrent()) return;
        setCameraActive(true);
      } catch (error) {
        if (!isCurrent()) {
          // If this generation was attached, stopCamera/a newer start already
          // owned its cleanup. Otherwise this late stream is still ours.
          if (!attached) stopStream(acquiredStream);
          return;
        }
        detachCurrentStream();
        setCameraActive(false);
        if (error instanceof Error && error.name === "AbortError") return;
        throw new Error("تعذر الوصول إلى الكاميرا. تأكد من منح إذن الوصول.");
      } finally {
        if (mountedRef.current && generationRef.current === generation) {
          acquisitionRef.current = null;
          setCameraStarting(false);
        }
      }
    },
    [detachCurrentStream, facingMode, stopCamera],
  );

  /** Capture a frame only after metadata has supplied non-zero dimensions. */
  const capturePhoto = useCallback((): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (
      !cameraActive ||
      !video ||
      !canvas ||
      video.readyState < HTMLMediaElement.HAVE_METADATA ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }

    const width = video.videoWidth;
    const height = video.videoHeight;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.9);
  }, [cameraActive]);

  /** Switch facing mode and reacquire the active/pending stream immediately. */
  const toggleFacingMode = useCallback(async () => {
    const next = facingMode === "environment" ? "user" : "environment";
    setFacingMode(next);
    if (cameraActive || cameraStarting) await startCamera(next);
  }, [cameraActive, cameraStarting, facingMode, startCamera]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      acquisitionRef.current?.abort();
      acquisitionRef.current = null;
      detachCurrentStream();
    };
  }, [detachCurrentStream]);

  return {
    videoRef,
    canvasRef,
    cameraActive,
    cameraStarting,
    facingMode,
    startCamera,
    stopCamera,
    capturePhoto,
    toggleFacingMode,
  } as const;
}

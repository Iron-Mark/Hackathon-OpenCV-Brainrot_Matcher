'use client';

import Image from "next/image";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BRAINROT_CHARACTERS } from "../lib/characters";
import { warmupClip } from "../lib/clip-match";
import { detectForMatch, detectObjectsOverlay } from "../lib/detect-match";
import { generateHybrid } from "../lib/hybrid";
import { warmupIsolation } from "../lib/isolate";
import { ensureGallery, matchBrainrot, rerankWithVision, type MatchRow } from "../lib/match-brainrot";
import { generateMashup } from "../lib/mashup";
import {
  playMatchComplete,
  setSoundEnabled,
  soundEnabled,
  unlockMatchAudio,
} from "../lib/match-sound";
import { ensureNanoDet } from "../lib/nanodet";
import {
  type PipelineId,
  drawToCanvas,
  fileToImageData,
  isOpenCvReady,
  preloadOpenCv,
  runBrowserPipeline,
} from "../lib/opencv-browser";
import { paintDetections } from "../lib/overlay";
import type { LiveMaskController } from "../lib/live-mask";
import type { Detection } from "../lib/types";

const SCANS: { id: PipelineId; label: string }[] = [
  { id: "faces", label: "Faces" },
  { id: "objects", label: "Objects" },
  { id: "edges", label: "Edges" },
  { id: "grayscale", label: "Gray" },
  { id: "blur", label: "Blur" },
];
const CAMERA_MAX_EDGE = 320;

function cameraErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access was blocked. Allow it in your browser settings, or choose a photo.";
    case "NotFoundError":
      return "No camera was found. Choose a photo instead.";
    case "NotReadableError":
      return "The camera is in use or unavailable. Close other camera apps and try again, or choose a photo.";
    case "OverconstrainedError":
      return "This camera cannot use the requested settings. Try another camera or choose a photo.";
    default:
      return "Could not start the camera. Try again or choose a photo.";
  }
}

export default function Page() {
  const [engine, setEngine] = useState<"off" | "loading" | "browser" | "failed">("off");
  const [galleryReady, setGalleryReady] = useState(false);
  const [scan, setScan] = useState<PipelineId>("faces");
  const [fileLabel, setFileLabel] = useState("Drop a PNG, JPEG, or WebP");
  const [busy, setBusy] = useState(false);
  const [visionBusy, setVisionBusy] = useState(false);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [live, setLive] = useState(false);
  const [liveMaskOn, setLiveMaskOn] = useState(false);
  const [liveMaskLoading, setLiveMaskLoading] = useState(false);
  const [liveMaskHasFace, setLiveMaskHasFace] = useState(false);
  const [liveMaskError, setLiveMaskError] = useState("");
  const [selectedLiveFilterId, setSelectedLiveFilterId] = useState(BRAINROT_CHARACTERS[0].id);
  const [liveFilterLoadingId, setLiveFilterLoadingId] = useState("");
  const [hasFrame, setHasFrame] = useState(false);
  const [fps, setFps] = useState(0);
  const [error, setError] = useState("");
  const [matches, setMatches] = useState<MatchRow[] | null>(null);
  const [scanNote, setScanNote] = useState("");
  const [soundOn, setSoundOn] = useState(true);
  const [soundPlayed, setSoundPlayed] = useState(false);
  const [hybridUrl, setHybridUrl] = useState("");
  const [hybridName, setHybridName] = useState("");
  const [hybridKind, setHybridKind] = useState<"sticker" | "ai" | "">("");
  const [hybridBusy, setHybridBusy] = useState(false);
  const [hybridError, setHybridError] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveMaskRef = useRef<LiveMaskController | null>(null);
  const liveMaskRequestRef = useRef(0);
  const liveFilterRequestRef = useRef(0);
  const selectedLiveFilterRef = useRef(selectedLiveFilterId);
  const lastLiveMaskInferenceRef = useRef(0);
  const liveMaskHasFaceRef = useRef(false);
  const scratchRef = useRef<HTMLCanvasElement | null>(null);
  const stillRef = useRef<ImageData | null>(null);
  const detectionsRef = useRef<Detection[]>([]);
  const hasFrameRef = useRef(false);
  const cvReadyRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestRef = useRef(0);
  const rafRef = useRef(0);
  const lastUiRef = useRef(0);
  const lastObjectsRef = useRef(0);
  const inferringRef = useRef(false);
  const cameraInferenceCountRef = useRef(0);
  const scanRef = useRef(scan);
  scanRef.current = scan;
  selectedLiveFilterRef.current = selectedLiveFilterId;
  const selectedLiveFilter =
    BRAINROT_CHARACTERS.find((character) => character.id === selectedLiveFilterId) ??
    BRAINROT_CHARACTERS[0];

  const loadCv = useCallback(() => {
    if (cvReadyRef.current || engine === "browser") {
      return;
    }
    setEngine("loading");
    void preloadOpenCv()
      .then(() => {
        cvReadyRef.current = true;
        setEngine("browser");
      })
      .catch(() => {
        cvReadyRef.current = false;
        setEngine("failed");
      });
  }, [engine]);

  useEffect(() => {
    setSoundOn(soundEnabled());
  }, []);

  useEffect(() => {
    let cancelled = false;
    void ensureGallery()
      .then(() => {
        if (!cancelled) {
          setGalleryReady(true);
        }
        warmupIsolation();
        warmupClip();
        void ensureNanoDet().catch(() => undefined);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Character gallery failed to load");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const stopCamera = useCallback(() => {
    cameraRequestRef.current += 1;
    liveMaskRequestRef.current += 1;
    liveFilterRequestRef.current += 1;
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    liveMaskRef.current?.dispose();
    liveMaskRef.current = null;
    liveMaskHasFaceRef.current = false;
    setLive(false);
    setLiveMaskOn(false);
    setLiveMaskLoading(false);
    setLiveMaskHasFace(false);
    setLiveMaskError("");
    setLiveFilterLoadingId("");
    setFps(0);
    setCameraBusy(false);
  }, []);

  const loop = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }
    const scale = Math.min(1, CAMERA_MAX_EDGE / Math.max(w, h));
    const width = Math.round(w * scale);
    const height = Math.round(h * scale);
    if (!scratchRef.current) {
      scratchRef.current = document.createElement("canvas");
    }
    const scratch = scratchRef.current;
    if (scratch.width !== width) {
      scratch.width = width;
    }
    if (scratch.height !== height) {
      scratch.height = height;
    }
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }
    ctx.drawImage(video, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    stillRef.current = frame;
    if (!hasFrameRef.current) {
      hasFrameRef.current = true;
      setHasFrame(true);
    }
    const liveMask = liveMaskRef.current;
    if (liveMask) {
      drawToCanvas(canvas, frame);
      try {
        const now = performance.now();
        if (now - lastLiveMaskInferenceRef.current >= 66) {
          lastLiveMaskInferenceRef.current = now;
          liveMaskHasFaceRef.current = liveMask.render(video, now, width, height);
          setLiveMaskHasFace(liveMaskHasFaceRef.current);
          if (now - lastUiRef.current > 500) {
            lastUiRef.current = now;
            setFps(15);
          }
        }
        const context = canvas.getContext("2d");
        if (liveMaskHasFaceRef.current && context) {
          context.save();
          context.globalAlpha = 0.48;
          context.globalCompositeOperation = "soft-light";
          context.drawImage(liveMask.canvas, 0, 0, width, height);
          context.restore();
        }
        rafRef.current = requestAnimationFrame(loop);
        return;
      } catch (err) {
        liveMask.dispose();
        liveMaskRef.current = null;
        liveMaskHasFaceRef.current = false;
        setLiveMaskOn(false);
        setLiveMaskHasFace(false);
        setLiveMaskError(err instanceof Error ? err.message : "The live filter stopped unexpectedly.");
      }
    }
    if (inferringRef.current) {
      rafRef.current = requestAnimationFrame(loop);
      return;
    }
    inferringRef.current = true;
    const measureInference = process.env.NODE_ENV !== "production" && cameraInferenceCountRef.current < 2;
    const inferenceStarted = measureInference ? performance.now() : 0;
    const current = scanRef.current;
    void (async () => {
      let inferenceResult: { elapsedMs: number; model: string } | null = null;
      try {
        if (current === "objects") {
          const now = performance.now();
          if (now - lastObjectsRef.current > 380) {
            lastObjectsRef.current = now;
            const objects = await detectObjectsOverlay(frame);
            detectionsRef.current = objects;
            paintDetections(canvas, frame, objects);
            if (now - lastUiRef.current > 200) {
              lastUiRef.current = now;
              setFps(Math.round(1000 / Math.max(1, now - lastObjectsRef.current + 380)));
            }
          } else {
            paintDetections(canvas, frame, detectionsRef.current);
          }
        } else if (isOpenCvReady()) {
          const processed = await runBrowserPipeline(frame, current);
          inferenceResult = processed;
          drawToCanvas(canvas, processed.imageData);
          if (current === "faces") {
            detectionsRef.current = processed.detections;
          }
          const now = performance.now();
          if (now - lastUiRef.current > 200) {
            lastUiRef.current = now;
            setFps(processed.elapsedMs > 0 ? Math.round(1000 / processed.elapsedMs) : 0);
          }
        } else {
          drawToCanvas(canvas, frame);
        }
      } catch {
        drawToCanvas(canvas, frame);
      } finally {
        if (measureInference && inferenceResult) {
          if (cameraInferenceCountRef.current === 0) {
            performance.clearMeasures("brainrot-camera-first-frame-e2e");
            performance.measure("brainrot-camera-first-frame-e2e", {
              start: inferenceStarted,
              end: performance.now(),
            });
          } else if (cameraInferenceCountRef.current === 1) {
            performance.clearMarks("brainrot-camera-warm-inference");
            performance.mark("brainrot-camera-warm-inference", {
              detail: {
                elapsedMs: inferenceResult.elapsedMs,
                model: inferenceResult.model,
                frameWidth: frame.width,
                frameHeight: frame.height,
              },
            });
          }
          cameraInferenceCountRef.current += 1;
        }
        inferringRef.current = false;
      }
    })();
    rafRef.current = requestAnimationFrame(loop);
  }, []);

  async function startCamera() {
    const requestId = ++cameraRequestRef.current;
    setError("");
    setMatches(null);
    setHybridUrl("");
    setHybridName("");
    setHybridKind("");
    setHybridError("");
    setLiveMaskError("");
    stillRef.current = null;
    detectionsRef.current = [];
    cameraInferenceCountRef.current = 0;
    setCameraBusy(true);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      if (requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      if (requestId !== cameraRequestRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      setLive(true);
      setHasFrame(false);
      hasFrameRef.current = false;
      rafRef.current = requestAnimationFrame(loop);
    } catch (err) {
      if (requestId === cameraRequestRef.current) {
        setError(cameraErrorMessage(err));
      } else {
        stream?.getTracks().forEach((track) => track.stop());
      }
    } finally {
      if (requestId === cameraRequestRef.current) {
        setCameraBusy(false);
      }
    }
  }

  async function toggleLiveMask() {
    if (liveMaskRef.current) {
      liveMaskRequestRef.current += 1;
      liveFilterRequestRef.current += 1;
      liveMaskRef.current.dispose();
      liveMaskRef.current = null;
      liveMaskHasFaceRef.current = false;
      setLiveMaskOn(false);
      setLiveMaskHasFace(false);
      setLiveMaskError("");
      return;
    }
    if (!live || !streamRef.current) {
      return;
    }

    const requestId = ++liveMaskRequestRef.current;
    setLiveMaskLoading(true);
    setLiveMaskError("");
    try {
      const { createLiveMaskController } = await import("../lib/live-mask");
      const requestedFilterId = selectedLiveFilterRef.current;
      const controller = await createLiveMaskController(requestedFilterId);
      if (requestId !== liveMaskRequestRef.current || !streamRef.current) {
        controller.dispose();
        return;
      }
      let loadedFilterId = requestedFilterId;
      while (loadedFilterId !== selectedLiveFilterRef.current) {
        loadedFilterId = selectedLiveFilterRef.current;
        await controller.setCharacter(loadedFilterId);
      }
      if (requestId !== liveMaskRequestRef.current || !streamRef.current) {
        controller.dispose();
        return;
      }
      liveMaskRef.current = controller;
      lastLiveMaskInferenceRef.current = 0;
      liveMaskHasFaceRef.current = false;
      setLiveMaskOn(true);
      setLiveMaskHasFace(false);
    } catch (err) {
      if (requestId === liveMaskRequestRef.current) {
        setLiveMaskError(err instanceof Error ? err.message : "Could not load the live mask.");
      }
    } finally {
      if (requestId === liveMaskRequestRef.current) {
        setLiveMaskLoading(false);
      }
    }
  }

  async function chooseLiveFilter(characterId: string) {
    selectedLiveFilterRef.current = characterId;
    setSelectedLiveFilterId(characterId);
    setLiveMaskError("");
    const controller = liveMaskRef.current;
    if (!controller) {
      return;
    }

    const requestId = ++liveFilterRequestRef.current;
    setLiveFilterLoadingId(characterId);
    try {
      await controller.setCharacter(characterId);
    } catch (err) {
      if (requestId === liveFilterRequestRef.current) {
        setLiveMaskError(err instanceof Error ? err.message : "Could not load this character filter.");
      }
    } finally {
      if (requestId === liveFilterRequestRef.current) {
        setLiveFilterLoadingId("");
      }
    }
  }

  useEffect(() => () => stopCamera(), [stopCamera]);

  async function onPickFile(next: File | null) {
    if (!next) {
      return;
    }
    stopCamera();
    setMatches(null);
    setHybridUrl("");
    setHybridName("");
    setHybridKind("");
    setHybridError("");
    setError("");
    setFileLabel(next.name);
    try {
      const input = await fileToImageData(next);
      stillRef.current = input;
      hasFrameRef.current = true;
      setHasFrame(true);
      const canvas = canvasRef.current;
      if (canvas && scanRef.current === "objects") {
        const objects = await detectObjectsOverlay(input);
        detectionsRef.current = objects;
        paintDetections(canvas, input, objects);
      } else if (canvas && isOpenCvReady() && scanRef.current !== "objects") {
        try {
          const processed = await runBrowserPipeline(input, scanRef.current);
          drawToCanvas(canvas, processed.imageData);
          if (scanRef.current === "faces") {
            detectionsRef.current = processed.detections;
          }
        } catch {
          drawToCanvas(canvas, input);
        }
      } else if (canvas) {
        drawToCanvas(canvas, input);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read image");
    }
  }

  async function analyze() {
    const frame = stillRef.current;
    if (!frame) {
      setError("Start the camera or upload a photo first.");
      return;
    }
    setBusy(true);
    setError("");
    setHybridUrl("");
    setHybridName("");
    setHybridKind("");
    setHybridError("");
    setScanNote("On-device match: clothes, pose zones, silhouette. No AI credits.");
    void unlockMatchAudio();
    let winner: MatchRow | undefined;
    try {
      const detections = await Promise.race([
        detectForMatch(frame),
        new Promise<Detection[]>((resolve) => {
          window.setTimeout(() => resolve([]), 6000);
        }),
      ]);
      detectionsRef.current = detections;
      const rows = await Promise.race([
        matchBrainrot(frame, detections),
        new Promise<never>((_, reject) => {
          window.setTimeout(() => reject(new Error("Match timed out. Try Analyze again.")), 18000);
        }),
      ]);
      setMatches(rows);
      winner = rows[0];
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analyze failed");
    } finally {
      setBusy(false);
    }
    if (winner) {
      setSoundPlayed(playMatchComplete(winner.character));
    }
  }

  async function askAi() {
    const frame = stillRef.current;
    if (!frame || !matches) {
      setError("Analyze a photo first, then ask AI to rerank.");
      return;
    }
    setVisionBusy(true);
    setError("");
    setScanNote("Asking AI to rerank — uses AI Gateway credits and is rate limited.");
    try {
      const rows = await rerankWithVision(frame, matches);
      setMatches(rows);
      if (rows[0]) {
        setSoundPlayed(playMatchComplete(rows[0].character));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI rerank failed");
    } finally {
      setVisionBusy(false);
    }
  }

  async function makeSticker(id: string) {
    const frame = stillRef.current;
    if (!frame) {
      setHybridError("Start the camera or upload a photo first.");
      return;
    }
    setHybridBusy(true);
    setHybridError("");
    try {
      const result = await generateMashup(frame, id, detectionsRef.current);
      setHybridUrl(result.image);
      setHybridName(result.name);
      setHybridKind("sticker");
    } catch (err) {
      setHybridError(err instanceof Error ? err.message : "Sticker mashup failed");
    } finally {
      setHybridBusy(false);
    }
  }

  async function brewPaid(id: string) {
    const frame = stillRef.current;
    if (!frame) {
      setHybridError("Start the camera or upload a photo first.");
      return;
    }
    setHybridBusy(true);
    setHybridError("");
    try {
      const result = await generateHybrid(frame, id);
      setHybridUrl(result.image);
      setHybridName(result.name);
      setHybridKind("ai");
    } catch (err) {
      setHybridError(err instanceof Error ? err.message : "AI brew failed");
    } finally {
      setHybridBusy(false);
    }
  }

  const top = matches?.[0];
  const rest = matches?.slice(1, 4);
  const weak = Boolean(top?.reasons.some((reason) => /weak vibe|not a strong lock/i.test(reason)));
  const status = useMemo(() => {
    if (live) {
      return engine === "browser" ? "Live scan" : "Live camera";
    }
    if (!galleryReady) {
      return "Loading character gallery";
    }
    if (engine === "loading") {
      return "Loading OpenCV overlay";
    }
    if (engine === "browser") {
      return "Ready to match";
    }
    if (engine === "failed") {
      return "Matcher ready (OpenCV overlay off)";
    }
    return "Matcher ready";
  }, [engine, galleryReady, live]);

  return (
    <main className="shell" data-sound-played={soundPlayed ? "yes" : "no"}>
      <header className="top">
        <div>
          <div className="brand-kicker">
            <p className="kicker">Brainrot match lab</p>
            <Image
              className="brand-scanner"
              src="/brainrot-scanner.png"
              alt=""
              aria-hidden="true"
              width={72}
              height={72}
            />
          </div>
          <h1>Find your brainrot double.</h1>
          <p className="lede">Match the outfit and silhouette, not your face.</p>
        </div>
        <div className={`status ${galleryReady ? "ok" : ""}`} role="status" aria-live="polite">
          <strong>{status}</strong>
          <span>
            {galleryReady ? `${BRAINROT_CHARACTERS.length} characters ready` : "Preparing the roster…"}
          </span>
        </div>
      </header>

      <div className="lab-layout">
        <section className="scan-section" aria-labelledby="scan-title">
          <div className="section-heading">
            <h2 id="scan-title">Your scan</h2>
            <span className={`scan-status ${live ? "is-live" : ""}`}>
              {live
                ? liveMaskOn
                  ? "Live filter"
                  : `Camera live · ${fps} fps`
                : hasFrame
                  ? "Photo ready"
                  : "Waiting for a photo"}
            </span>
          </div>
          <div className={`stage ${hasFrame ? "has-frame" : ""}`} aria-busy={cameraBusy}>
            <video ref={videoRef} playsInline muted hidden />
            <canvas ref={canvasRef} className={hasFrame ? "show" : "hide"} />
            {!hasFrame ? (
              <p className="stage-message" aria-live="polite">
                {cameraBusy
                  ? "Approve camera access in your browser."
                  : live
                    ? "Waiting for the first frame…"
                    : "Your camera or photo will appear here."}
              </p>
            ) : null}
          </div>
        </section>

        <section className="controls" aria-labelledby="controls-title">
          <div className="section-heading">
            <h2 id="controls-title">Set up the match</h2>
          </div>
          <div className="input-actions">
            <button
              className="run secondary"
              type="button"
              onClick={() => (live || cameraBusy ? stopCamera() : void startCamera())}
            >
              {cameraBusy ? "Cancel camera request" : live ? "Stop camera" : "Start camera"}
            </button>
            <fieldset className="live-filter-picker">
              <legend>Choose a brainrot filter</legend>
              <div className="live-filter-list" role="group" aria-label="Brainrot character filters">
                {BRAINROT_CHARACTERS.map((character) => (
                  <button
                    className="live-filter-option"
                    key={character.id}
                    type="button"
                    aria-label={`Use ${character.name} filter`}
                    aria-pressed={selectedLiveFilterId === character.id}
                    aria-busy={liveFilterLoadingId === character.id}
                    onClick={() => void chooseLiveFilter(character.id)}
                  >
                    <Image
                      className="live-filter-image"
                      src={character.image}
                      alt=""
                      width={52}
                      height={52}
                      unoptimized
                    />
                    <span>{character.name}</span>
                  </button>
                ))}
              </div>
              <p className="hint" id="live-filter-description">
                Selected: {selectedLiveFilter.name}. Its art blends into your tracked face.
              </p>
            </fieldset>
            <button
              className="run secondary"
              type="button"
              aria-pressed={liveMaskOn}
              aria-busy={liveMaskLoading}
              disabled={!live || liveMaskLoading}
              onClick={() => void toggleLiveMask()}
            >
              {liveMaskLoading
                ? "Loading live filter…"
                : liveMaskOn
                  ? "Turn off live filter"
                  : "Try live filter"}
            </button>
            <p className="hint live-mask-status" aria-live="polite" aria-atomic="true">
              {!live
                ? "Start the camera to try the on-device character sticker."
                : liveMaskLoading
                  ? "Loading the face tracker and selected art…"
                  : liveFilterLoadingId
                    ? `Loading ${selectedLiveFilter.name}…`
                  : liveMaskOn
                    ? liveMaskHasFace
                      ? `${selectedLiveFilter.name} is tracking your face.`
                      : "Filter is on. Move into the camera view."
                    : "Camera frames stay on this device."}
            </p>
            {liveMaskError ? <p className="error" role="alert">{liveMaskError}</p> : null}
          </div>
          <label className="file" htmlFor="photo-input">
            <input
              id="photo-input"
              className="file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/bmp"
              disabled={live}
              onChange={(event) => void onPickFile(event.target.files?.[0] ?? null)}
            />
            {live ? "Camera is live" : fileLabel === "Drop a PNG, JPEG, or WebP" ? "Choose a photo" : fileLabel}
          </label>

          <fieldset className="scan-options">
            <legend>Scan overlay</legend>
            <div className="scans">
              {SCANS.map((item) => (
                <label key={item.id}>
                  <input
                    type="radio"
                    name="scan"
                    value={item.id}
                    checked={scan === item.id}
                    onChange={() => {
                      setScan(item.id);
                      if (item.id !== "objects") {
                        void loadCv();
                      } else {
                        void ensureNanoDet().catch(() => undefined);
                      }
                    }}
                  />
                  {item.label}
                </label>
              ))}
            </div>
            <p className="hint">
              {engine === "loading"
                ? "Loading OpenCV overlay…"
                : engine === "failed"
                  ? "OpenCV overlay unavailable; matching still works."
                  : "Optional image processing preview."}
            </p>
          </fieldset>

          <div className="match-controls">
            <button
              className="run"
              type="button"
              onClick={() => void analyze()}
              disabled={busy || !hasFrame || !galleryReady}
            >
              {busy ? "Analyzing…" : "Analyze match"}
            </button>
            <button
              className="run quiet"
              type="button"
              onClick={() => void askAi()}
              disabled={visionBusy || busy || !matches}
            >
              {visionBusy ? "Reranking with AI…" : "Ask AI to rerank"}
            </button>
            <p className="hint">
              On-device matching is free. AI reranking uses Gateway credits.
            </p>
          </div>

          <button
            className="sound-toggle"
            type="button"
            aria-pressed={soundOn}
            onClick={() => {
              const next = !soundOn;
              setSoundOn(next);
              setSoundEnabled(next);
              if (next) {
                void unlockMatchAudio();
              }
            }}
          >
            {soundOn ? "Sound on · match sting and chant" : "Sound off"}
          </button>
          {error ? <p className="error" role="alert">{error}</p> : null}
        </section>
      </div>

      {top ? (
        <section
          className="match-panel"
          aria-labelledby="match-title"
          data-sound={soundOn ? "on" : "off"}
          data-weak={weak ? "yes" : "no"}
        >
          <div className="section-heading match-heading">
            <h2 id="match-title">Closest match</h2>
            {weak ? <span className="match-caveat">Low confidence</span> : null}
          </div>
          <div className="match-hero">
            <Image
              src={top.character.image}
              alt={top.character.name}
              width={360}
              height={360}
              sizes="(max-width: 640px) 42vw, 220px"
            />
            <div>
              <p className="kicker">{top.character.origin}</p>
              <h3>{top.character.name}</h3>
              <p className="percent">{top.percent}%</p>
              <p className="lede">{top.character.blurb}</p>
              <p className="meta why">
                {top.reasons.map((reason) => (
                  <span key={reason}>{reason}</span>
                ))}
              </p>
              {scanNote ? <p className="meta">{scanNote}</p> : null}
              <div className="match-actions">
                <button
                  className="replay"
                  type="button"
                  data-chant={top.character.id}
                  disabled={!soundOn}
                  onClick={() => {
                    void unlockMatchAudio();
                    setSoundPlayed(playMatchComplete(top.character));
                  }}
                >
                  Replay {top.character.name}
                </button>
                <button
                  className="replay"
                  type="button"
                  disabled={hybridBusy || !hasFrame}
                  onClick={() => void makeSticker(top.character.id)}
                >
                  {hybridBusy && hybridKind !== "ai" ? "Making sticker…" : `Free sticker · ${top.character.name}`}
                </button>
                <button
                  className="replay secondary"
                  type="button"
                  disabled={hybridBusy || !hasFrame}
                  onClick={() => void brewPaid(top.character.id)}
                >
                  {hybridBusy && hybridKind === "ai" ? "Brewing…" : "Brew AI hybrid (credits)"}
                </button>
              </div>
            </div>
          </div>
          {rest && rest.length > 0 ? (
            <ol className="runners">
              {rest.map((row) => (
                <li key={row.character.id}>
                  <button
                    type="button"
                    className="runner-play"
                    onClick={() => {
                      void unlockMatchAudio();
                      playMatchComplete(row.character);
                    }}
                  >
                    <Image
                      src={row.character.image}
                      alt=""
                      width={64}
                      height={64}
                      sizes="48px"
                    />
                    <span>
                      {row.character.name}
                      <small>{row.percent}%</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          ) : null}
          {hybridError ? <p className="error" role="alert">{hybridError}</p> : null}
          {hybridUrl ? (
            <div className="hybrid">
              <p className="kicker">
                {hybridKind === "ai" ? "AI brew" : "Free sticker"} · you as {hybridName}
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element -- Generated blob/data URLs have runtime dimensions. */}
              <img src={hybridUrl} alt={`${hybridName} mashup`} />
              <a className="download" href={hybridUrl} download={`${hybridName || "brainrot"}-mashup.png`}>
                Download mashup
              </a>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="roster" aria-labelledby="roster-title">
        <div className="section-heading">
          <h2 id="roster-title">Character roster</h2>
          <p className="lede">Play any character’s sting and chant.</p>
        </div>
        <ul className="roster-grid">
          {BRAINROT_CHARACTERS.map((character) => (
            <li key={character.id}>
              <button
                type="button"
                className="roster-play"
                onClick={() => {
                  void unlockMatchAudio();
                  playMatchComplete(character);
                }}
              >
                <Image
                  src={character.image}
                  alt=""
                  width={240}
                  height={240}
                  sizes="(max-width: 640px) 28vw, 120px"
                />
                <span>{character.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

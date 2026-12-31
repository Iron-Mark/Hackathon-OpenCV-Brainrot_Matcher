import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

const localOpenCvScript = readFileSync(
  resolve(process.cwd(), "node_modules", "@techstark", "opencv-js", "dist", "opencv.js"),
);
// Pinned YuNet weights from the OpenCV Zoo HF repo; see the fixture's MIT license.
const localYuNetModel = readFileSync(
  resolve(process.cwd(), "e2e", "fixtures", "face_detection_yunet_2023mar.onnx"),
);
const astronautFixture = readFileSync(resolve(process.cwd(), "e2e", "fixtures", "astronaut.png"));
const workerSource = readFileSync(resolve(process.cwd(), "public", "opencv-worker.js"), "utf8");
const e2eWorkerSource = workerSource.replace(
  "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js",
  "/__e2e/opencv.js",
);
if (e2eWorkerSource === workerSource) {
  throw new Error("Could not point the E2E worker at the pinned local OpenCV.js fixture");
}

let yuNetFixtureRequests = 0;

test.beforeEach(async ({ context }) => {
  yuNetFixtureRequests = 0;
  await context.route("**/opencv-worker.js", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: e2eWorkerSource }),
  );
  await context.route("**/__e2e/opencv-worker.js", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: e2eWorkerSource }),
  );
  await context.route("**/__e2e/opencv.js", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: localOpenCvScript }),
  );
  await context.route("**/__e2e/astronaut.png", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: astronautFixture }),
  );
  await context.route("https://cdn.jsdelivr.net/**", (route) => route.abort());
  await context.route("**/models/nanodet", (route) =>
    route.fulfill({ status: 404, contentType: "text/plain", body: "Not needed for smoke test" }),
  );
  await context.route("**/models/yunet", (route) => {
    yuNetFixtureRequests += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/octet-stream",
      body: localYuNetModel,
    });
  });
});

test("refreshed page fits 375px and loads its decorative scanner asset", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const response = await page.goto("/", { waitUntil: "domcontentloaded" });
  expect(response?.ok()).toBeTruthy();
  await page.waitForLoadState("load");

  await expect(page.getByRole("heading", { name: "Find your brainrot double." })).toBeVisible();
  const scanner = page.locator(".brand-scanner");
  await expect(scanner).toBeAttached();
  await expect
    .poll(() => scanner.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
    .toBe(true);

  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);

  const navigation = await page.evaluate(() => {
    const entry = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
    return {
      responseStartMs: Math.round(entry.responseStart),
      domContentLoadedMs: Math.round(entry.domContentLoadedEventEnd),
      loadEventMs: Math.round(entry.loadEventEnd),
      totalMs: Math.round(entry.duration),
    };
  });
  console.log(`[perf] initial page load ${JSON.stringify(navigation)}`);
});

test("uploads an image and runs the on-device match flow", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("characters ready");
  await page.locator("#photo-input").setInputFiles("public/brainrot-scanner.png");

  await expect(page.locator(".scan-status")).toHaveText("Photo ready");
  const analyze = page.getByRole("button", { name: "Analyze match" });
  await expect(analyze).toBeEnabled();
  await analyze.click();

  await expect(page.getByRole("heading", { name: "Closest match" })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".match-hero h3")).not.toBeEmpty();
});

test("camera permission denial shows the photo-upload fallback", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.reject(new DOMException("Permission denied", "NotAllowedError")),
    });
  });

  await page.getByRole("button", { name: "Start camera" }).click();
  await expect(page.locator(".error")).toContainText("Permission denied");
  await expect(page.getByRole("button", { name: "Start camera" })).toBeEnabled();
  await expect(page.locator("#photo-input")).toBeEnabled();
});

test("cancelling a pending camera request stops a stream that resolves late", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    type CameraRequestWindow = Window & {
      resolveCameraRequest?: (stream: MediaStream) => void;
      lateCameraTrackStopped?: boolean;
    };
    const bridge = window as CameraRequestWindow;
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () =>
        new Promise<MediaStream>((resolve) => {
          bridge.resolveCameraRequest = resolve;
        }),
    });
  });

  await page.getByRole("button", { name: "Start camera" }).click();
  const cancel = page.getByRole("button", { name: "Cancel camera request" });
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(page.getByRole("button", { name: "Start camera" })).toBeEnabled();

  await page.evaluate(() => {
    type CameraRequestWindow = Window & {
      resolveCameraRequest?: (stream: MediaStream) => void;
      lateCameraTrackStopped?: boolean;
    };
    const bridge = window as CameraRequestWindow;
    if (!bridge.resolveCameraRequest) {
      throw new Error("Camera request was not left pending");
    }
    bridge.resolveCameraRequest({
      getTracks: () => [{ stop: () => { bridge.lateCameraTrackStopped = true; } }],
    } as unknown as MediaStream);
  });

  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { lateCameraTrackStopped?: boolean }).lateCameraTrackStopped ?? false,
      ),
    )
    .toBe(true);
  await expect(page.locator(".scan-status")).toHaveText("Waiting for a photo");
  await expect(page.locator("#photo-input")).toBeEnabled();
});

test("camera runs real YuNet inference and reports its measured timing", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  await page.getByRole("radio", { name: "Gray" }).check();
  await expect(page.locator(".status strong")).toHaveText("Ready to match", { timeout: 30_000 });
  await page.getByRole("radio", { name: "Faces" }).check();

  await page.getByRole("button", { name: "Start camera" }).click();
  await expect(page.locator(".scan-status")).toContainText("Camera live", { timeout: 15_000 });
  await expect(page.getByRole("status")).not.toContainText(/\bfps\b/i);
  await page.waitForFunction(
    () =>
      performance.getEntriesByName("brainrot-camera-first-frame-e2e", "measure").length > 0 &&
      performance.getEntriesByName("brainrot-camera-warm-inference", "mark").length > 0,
    undefined,
    { timeout: 30_000 },
  );

  const cameraTimings = await page.evaluate(() => {
    const firstFrame = performance.getEntriesByName("brainrot-camera-first-frame-e2e", "measure").at(-1);
    const warmInference = performance.getEntriesByName(
      "brainrot-camera-warm-inference",
      "mark",
    ).at(-1) as PerformanceMark | undefined;
    const detail = warmInference?.detail as
      | { elapsedMs?: number; frameWidth?: number; model?: string }
      | undefined;
    return {
      firstFrameEndToEndMs: firstFrame?.duration ?? null,
      warmInferenceMs: detail?.elapsedMs ?? null,
      frameWidth: detail?.frameWidth ?? null,
      model: detail?.model ?? null,
    };
  });
  expect(cameraTimings.firstFrameEndToEndMs).toBeGreaterThan(0);
  expect(cameraTimings.warmInferenceMs).toBeGreaterThan(0);
  expect(cameraTimings.frameWidth).toBeLessThanOrEqual(480);
  expect(cameraTimings.model).toBe("yunet");
  expect(yuNetFixtureRequests).toBeGreaterThan(0);
  console.log(
    `[perf] first camera frame end-to-end ${cameraTimings.firstFrameEndToEndMs?.toFixed(2)} ms (includes YuNet loading)`,
  );
  console.log(
    `[perf] warm ${cameraTimings.model} worker inference ${cameraTimings.warmInferenceMs?.toFixed(2)} ms (worker elapsedMs)`,
  );

  await page.getByRole("button", { name: "Stop camera" }).click();
});

test("benchmarks YuNet face detection at 640, 480, and 320 pixels", async ({ page }) => {
  test.setTimeout(60_000);
  await page.goto("/");

  const results = await page.evaluate(async () => {
    type FaceDetection = {
      score: number;
      box: { x: number; y: number; w: number; h: number };
    };
    type WorkerResult = {
      id: number;
      type: string;
      detections?: FaceDetection[];
      elapsedMs?: number;
      message?: string;
    };
    const worker = new Worker("/__e2e/opencv-worker.js");
    let id = 1;
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error("OpenCV worker did not become ready")), 30_000);
      worker.onmessage = (event: MessageEvent<WorkerResult>) => {
        if (event.data.type === "ready") {
          window.clearTimeout(timeout);
          resolve();
        } else if (event.data.type === "error") {
          window.clearTimeout(timeout);
          reject(new Error(event.data.message ?? "OpenCV worker failed to initialize"));
        }
      };
      worker.onerror = () => {
        window.clearTimeout(timeout);
        reject(new Error("OpenCV worker failed to load"));
      };
      worker.postMessage({ type: "init" });
    });

    const source = new Image();
    source.src = "/__e2e/astronaut.png";
    await source.decode();
    // Approximate annotated visible face bounds in the 512x512 fixture.
    const groundTruth = { x: 177, y: 61, w: 96, h: 116 };
    const intersectionOverUnion = (
      a: { x: number; y: number; w: number; h: number },
      b: { x: number; y: number; w: number; h: number },
    ) => {
      const x1 = Math.max(a.x, b.x);
      const y1 = Math.max(a.y, b.y);
      const x2 = Math.min(a.x + a.w, b.x + b.w);
      const y2 = Math.min(a.y + a.h, b.y + b.h);
      const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
      const union = a.w * a.h + b.w * b.h - intersection;
      return union > 0 ? intersection / union : 0;
    };

    try {
      const measurements = [];
      for (const width of [640, 480, 320]) {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = width;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) {
          throw new Error("Could not create benchmark canvas");
        }
        context.drawImage(source, 0, 0, width, width);
        const image = context.getImageData(0, 0, width, width);
        const run = () =>
          new Promise<WorkerResult>((resolve, reject) => {
            const requestId = id;
            id += 1;
            const timeout = window.setTimeout(() => reject(new Error(`YuNet timed out at ${width}px`)), 15_000);
            const onMessage = (event: MessageEvent<WorkerResult>) => {
              if (event.data.id !== requestId) {
                return;
              }
              worker.removeEventListener("message", onMessage);
              window.clearTimeout(timeout);
              if (event.data.type === "error") {
                reject(new Error(event.data.message ?? `YuNet failed at ${width}px`));
              } else {
                resolve(event.data);
              }
            };
            worker.addEventListener("message", onMessage);
            const pixels = new Uint8ClampedArray(image.data);
            worker.postMessage(
              { id: requestId, type: "process", pipeline: "faces", width, height: width, buffer: pixels.buffer },
              [pixels.buffer],
            );
          });

        await run();
        const samples = [];
        for (let sample = 0; sample < 5; sample += 1) {
          const result = await run();
          const scale = 512 / width;
          const detections = (result.detections ?? []).map((detection) => {
            const box = {
              x: detection.box.x * scale,
              y: detection.box.y * scale,
              w: detection.box.w * scale,
              h: detection.box.h * scale,
            };
            return { score: detection.score, box, iou: intersectionOverUnion(box, groundTruth) };
          });
          const best = detections.sort((a, b) => b.iou - a.iou)[0];
          samples.push({ elapsedMs: result.elapsedMs ?? 0, best });
        }
        const sortedTimes = samples.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
        const best = samples
          .map((sample) => sample.best)
          .filter((value) => value !== undefined)
          .sort((a, b) => b.iou - a.iou)[0];
        measurements.push({
          width,
          medianInferenceMs: sortedTimes[Math.floor(sortedTimes.length / 2)],
          bestDetection: best ?? null,
          hitSamples: samples.filter((sample) => sample.best && sample.best.iou >= 0.5).length,
        });
      }
      return measurements;
    } finally {
      worker.terminate();
    }
  });

  console.log(`[bench] YuNet single-face fixture, 5 warm samples each: ${JSON.stringify(results)}`);
  expect(results.map((result) => result.width)).toEqual([640, 480, 320]);
  expect(results.every((result) => result.medianInferenceMs > 0)).toBe(true);
  expect(results.every((result) => result.hitSamples === 5)).toBe(true);
});

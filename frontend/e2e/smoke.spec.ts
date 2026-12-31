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
  await context.route("**/__e2e/opencv.js", (route) =>
    route.fulfill({ status: 200, contentType: "application/javascript", body: localOpenCvScript }),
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
    const detail = warmInference?.detail as { elapsedMs?: number; model?: string } | undefined;
    return {
      firstFrameEndToEndMs: firstFrame?.duration ?? null,
      warmInferenceMs: detail?.elapsedMs ?? null,
      model: detail?.model ?? null,
    };
  });
  expect(cameraTimings.firstFrameEndToEndMs).toBeGreaterThan(0);
  expect(cameraTimings.warmInferenceMs).toBeGreaterThan(0);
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

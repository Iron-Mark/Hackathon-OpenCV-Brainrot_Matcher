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
const nasaPortraitFixtures = ["mae-jemison.jpg", "marsha-ivins.jpg", "sally-ride.jpg"].map(
  (file) => ({
    url: `/__e2e/${file}`,
    buffer: readFileSync(resolve(process.cwd(), "e2e", "fixtures", file)),
  }),
);
const cameraStyleFixtures = [
  "fishmonger-market.jpg",
  "candid-portrait-bw.jpg",
  "environmental-portrait.jpg",
  "natural-light-closeup.jpg",
  "glasses-portrait.jpg",
  "elderly-man-met.jpg",
  "franz-abt-profile.jpg",
].map((file) => ({
  url: `/__e2e/${file}`,
  buffer: readFileSync(resolve(process.cwd(), "e2e", "fixtures", file)),
}));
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
  await context.route("**/models/brainrot/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: astronautFixture }),
  );
  for (const fixture of nasaPortraitFixtures) {
    await context.route(`**${fixture.url}`, (route) =>
      route.fulfill({ status: 200, contentType: "image/jpeg", body: fixture.buffer }),
    );
  }
  for (const fixture of cameraStyleFixtures) {
    await context.route(`**${fixture.url}`, (route) =>
      route.fulfill({ status: 200, contentType: "image/jpeg", body: fixture.buffer }),
    );
  }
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
  await expect(page.locator(".error")).toContainText("Allow it in your browser settings");
  await expect(page.getByRole("button", { name: "Start camera" })).toBeEnabled();
  await expect(page.locator("#photo-input")).toBeEnabled();
});

test("sound off disables roster audio playback", async ({ page }) => {
  await page.goto("/");
  await page.locator(".sound-toggle").click();
  await expect(page.locator(".roster-play").first()).toBeDisabled();
});

test("blends a selected roster character into the tracked camera face", async ({ page }) => {
  test.setTimeout(60_000);
  const localModelRequests: string[] = [];
  page.on("request", (request) => {
    if (
      request.url().includes("/models/face_landmarker.task") ||
      request.url().includes("/models/brainrot/") ||
      request.url().includes("/mediapipe/wasm/")
    ) {
      localModelRequests.push(new URL(request.url()).pathname);
    }
  });
  await page.goto("/");
  await page.evaluate(async () => {
    const image = new Image();
    image.src = "/__e2e/natural-light-closeup.jpg";
    await image.decode();
    const source = document.createElement("canvas");
    source.width = 320;
    source.height = 320;
    const context = source.getContext("2d");
    if (!context) {
      throw new Error("Could not create camera fixture");
    }
    context.drawImage(image, 0, 0, source.width, source.height);
    const stream = source.captureStream(30);
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: () => Promise.resolve(stream),
    });
  });

  await page.getByRole("button", { name: "Start camera" }).click();
  await expect(page.locator(".scan-status")).toContainText("Camera live", { timeout: 15_000 });
  expect(
    localModelRequests.filter(
      (path) => path === "/models/face_landmarker.task" || path.startsWith("/mediapipe/wasm/"),
    ),
  ).toEqual([]);
  const preview = page.locator(".stage canvas");
  const previewCoversStage = () => preview.evaluate((canvas: HTMLCanvasElement) => {
    const stage = canvas.parentElement;
    const bounds = canvas.getBoundingClientRect();
    return (
      stage !== null &&
      Math.abs(bounds.width - stage.clientWidth) <= 1 &&
      Math.abs(bounds.height - stage.clientHeight) <= 1
    );
  });
  expect(await previewCoversStage()).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await previewCoversStage()).toBe(true);
  const unmaskedPreview = await preview.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await page.getByRole("button", { name: "Try live filter" }).click();
  await expect(page.getByRole("button", { name: "Turn off live filter" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.locator(".live-mask-status")).toContainText("Tralalero Tralala is tracking your face.", {
    timeout: 30_000,
  });
  const blendCheck = await page.evaluate(async (beforeUrl) => {
    const loadImage = (src: string) =>
      new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = src;
      });
    const [before, after] = await Promise.all([
      loadImage(beforeUrl),
      loadImage(document.querySelector<HTMLCanvasElement>(".stage canvas")!.toDataURL()),
    ]);
    const compare = document.createElement("canvas");
    compare.width = before.width;
    compare.height = before.height;
    const context = compare.getContext("2d", { willReadFrequently: true });
    if (!context) {
      throw new Error("Could not compare camera frames");
    }
    context.drawImage(before, 0, 0);
    const original = context.getImageData(0, 0, compare.width, compare.height).data;
    context.clearRect(0, 0, compare.width, compare.height);
    context.drawImage(after, 0, 0);
    const filtered = context.getImageData(0, 0, compare.width, compare.height).data;
    let changed = 0;
    for (let index = 0; index < original.length; index += 4) {
      if (
        Math.abs(original[index] - filtered[index]) +
          Math.abs(original[index + 1] - filtered[index + 1]) +
          Math.abs(original[index + 2] - filtered[index + 2]) >
        18
      ) {
        changed += 1;
      }
    }
    return {
      changedPixelRatio: changed / (compare.width * compare.height),
      outsideFaceUnchanged:
        original[0] === filtered[0] &&
        original[1] === filtered[1] &&
        original[2] === filtered[2],
    };
  }, unmaskedPreview);
  expect(blendCheck.changedPixelRatio).toBeGreaterThan(0.01);
  expect(blendCheck.changedPixelRatio).toBeLessThan(0.5);
  expect(blendCheck.outsideFaceUnchanged).toBe(true);
  expect(localModelRequests).toContain("/models/face_landmarker.task");
  expect(localModelRequests).toContain("/models/brainrot/tralalero-tralala");
  expect(localModelRequests).toContain("/mediapipe/wasm/vision_wasm_internal.js");
  expect(localModelRequests).toContain("/mediapipe/wasm/vision_wasm_internal.wasm");
  const secondFilter = page.getByRole("button", { name: "Use Tung Tung Tung Sahur filter" });
  await secondFilter.click();
  await expect(secondFilter).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".live-mask-status")).toContainText(
    "Tung Tung Tung Sahur is tracking your face.",
  );
  await page.getByRole("button", { name: "Stop camera" }).click();
  await expect(page.getByRole("button", { name: "Try live filter" })).toBeDisabled();
});

for (const cameraFailure of [
  {
    name: "not found",
    errorName: "NotFoundError",
    message: "No camera was found",
  },
  {
    name: "is busy",
    errorName: "NotReadableError",
    message: "The camera is in use or unavailable",
  },
]) {
  test(`camera ${cameraFailure.name} gives a photo-upload fallback`, async ({ page }) => {
    await page.goto("/");
    await page.evaluate((errorName) => {
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => Promise.reject(new DOMException("", errorName)),
      });
    }, cameraFailure.errorName);

    await page.getByRole("button", { name: "Start camera" }).click();
    await expect(page.locator(".error")).toContainText(cameraFailure.message);
    await expect(page.getByRole("button", { name: "Start camera" })).toBeEnabled();
    await expect(page.locator("#photo-input")).toBeEnabled();
  });
}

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
      | { elapsedMs?: number; frameWidth?: number; frameHeight?: number; model?: string }
      | undefined;
    return {
      firstFrameEndToEndMs: firstFrame?.duration ?? null,
      warmInferenceMs: detail?.elapsedMs ?? null,
      frameWidth: detail?.frameWidth ?? null,
      frameHeight: detail?.frameHeight ?? null,
      model: detail?.model ?? null,
    };
  });
  expect(cameraTimings.firstFrameEndToEndMs).toBeGreaterThan(0);
  expect(cameraTimings.warmInferenceMs).toBeGreaterThan(0);
  expect(cameraTimings.frameWidth).toBeLessThanOrEqual(320);
  expect(cameraTimings.frameHeight).toBeLessThanOrEqual(320);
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

test("benchmarks YuNet across camera-style portraits and input widths", async ({ page }) => {
  test.setTimeout(420_000);
  await page.goto("/");

  const results = await page.evaluate(async () => {
    type BenchmarkCondition = {
      name: string;
      scale: number;
      offsetX: number;
      brightness: number;
      occlusion?: { top: number; height: number };
    };
    type BenchmarkPortrait = {
      name: string;
      url: string;
      face: { x: number; y: number; w: number; h: number };
      conditions: BenchmarkCondition[];
    };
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

    const astronautConditions: BenchmarkCondition[] = [
      { name: "reference", scale: 1, offsetX: 0, brightness: 1 },
      { name: "small", scale: 0.62, offsetX: 0, brightness: 1 },
      { name: "off-center", scale: 1, offsetX: 140, brightness: 1 },
      { name: "low-light", scale: 1, offsetX: 0, brightness: 0.35 },
    ];
    const portraits: BenchmarkPortrait[] = [
      {
        name: "astronaut",
        url: "/__e2e/astronaut.png",
        face: { x: 177, y: 61, w: 96, h: 116 },
        conditions: astronautConditions,
      },
      ...[
        {
          name: "mae-jemison",
          url: "/__e2e/mae-jemison.jpg",
          face: { x: 314, y: 298, w: 300, h: 292 },
        },
        {
          name: "marsha-ivins",
          url: "/__e2e/marsha-ivins.jpg",
          face: { x: 318, y: 196, w: 398, h: 472 },
        },
        {
          name: "sally-ride",
          url: "/__e2e/sally-ride.jpg",
          face: { x: 333, y: 304, w: 350, h: 380 },
        },
      ].map((portrait) => ({
        ...portrait,
        conditions: [
          { name: "reference", scale: 1, offsetX: 0, brightness: 1 },
          { name: "low-light", scale: 1, offsetX: 0, brightness: 0.35 },
        ],
      })),
      ...[
        {
          name: "fishmonger-market",
          url: "/__e2e/fishmonger-market.jpg",
          face: { x: 335, y: 110, w: 285, h: 300 },
        },
        {
          name: "candid-portrait-bw",
          url: "/__e2e/candid-portrait-bw.jpg",
          face: { x: 420, y: 110, w: 340, h: 350 },
        },
        {
          name: "environmental-portrait",
          url: "/__e2e/environmental-portrait.jpg",
          face: { x: 235, y: 248, w: 90, h: 140 },
        },
        {
          name: "natural-light-closeup",
          url: "/__e2e/natural-light-closeup.jpg",
          face: { x: 47, y: 41, w: 274, h: 342 },
        },
        {
          name: "glasses-portrait",
          url: "/__e2e/glasses-portrait.jpg",
          face: { x: 153, y: 105, w: 215, h: 300 },
        },
        {
          name: "elderly-man-met",
          url: "/__e2e/elderly-man-met.jpg",
          face: { x: 153, y: 111, w: 180, h: 226 },
        },
        {
          name: "franz-abt-profile",
          url: "/__e2e/franz-abt-profile.jpg",
          face: { x: 70, y: 42, w: 142, h: 176 },
        },
      ].map((portrait) => ({
        ...portrait,
        conditions:
          portrait.name === "franz-abt-profile"
            ? [
                { name: "camera-photo", scale: 1, offsetX: 0, brightness: 1 },
                { name: "low-light", scale: 1, offsetX: 0, brightness: 0.28 },
                {
                  name: "lower-face-occlusion",
                  scale: 1,
                  offsetX: 0,
                  brightness: 1,
                  occlusion: { top: 0.62, height: 0.32 },
                },
                {
                  name: "low-light-with-occlusion",
                  scale: 1,
                  offsetX: 0,
                  brightness: 0.28,
                  occlusion: { top: 0.62, height: 0.32 },
                },
              ]
            : [{ name: "camera-photo", scale: 1, offsetX: 0, brightness: 1 }],
      })),
    ];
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
      const measurements: Array<{
        portrait: string;
        condition: string;
        width: number;
        medianInferenceMs: number;
        medianIoU: number;
        hitSamples: number;
        misses: number;
        medianUnmatchedDetections: number;
        representativeDetectionBox512: { x: number; y: number; w: number; h: number } | null;
      }> = [];
      for (const portrait of portraits) {
        const source = new Image();
        source.src = portrait.url;
        await source.decode();

        const sourceFixture = document.createElement("canvas");
        sourceFixture.width = 512;
        sourceFixture.height = 512;
        const sourceContext = sourceFixture.getContext("2d", { willReadFrequently: true });
        if (!sourceContext) {
          throw new Error(`Could not create fixture canvas for ${portrait.name}`);
        }
        sourceContext.fillStyle = "#888888";
        sourceContext.fillRect(0, 0, 512, 512);
        const sourceScale = Math.min(512 / source.naturalWidth, 512 / source.naturalHeight);
        const sourceWidth = source.naturalWidth * sourceScale;
        const sourceHeight = source.naturalHeight * sourceScale;
        const sourceX = (512 - sourceWidth) / 2;
        const sourceY = (512 - sourceHeight) / 2;
        sourceContext.drawImage(source, sourceX, sourceY, sourceWidth, sourceHeight);
        const baseFace = {
          x: sourceX + portrait.face.x * sourceScale,
          y: sourceY + portrait.face.y * sourceScale,
          w: portrait.face.w * sourceScale,
          h: portrait.face.h * sourceScale,
        };

        for (const condition of portrait.conditions) {
          const fixture = document.createElement("canvas");
          fixture.width = 512;
          fixture.height = 512;
          const fixtureContext = fixture.getContext("2d", { willReadFrequently: true });
          if (!fixtureContext) {
            throw new Error(`Could not create benchmark fixture for ${portrait.name}`);
          }
          fixtureContext.fillStyle = "#888888";
          fixtureContext.fillRect(0, 0, 512, 512);
          const drawnSize = 512 * condition.scale;
          const drawnX = (512 - drawnSize) / 2 + condition.offsetX;
          const drawnY = (512 - drawnSize) / 2;
          fixtureContext.filter = `brightness(${condition.brightness})`;
          fixtureContext.drawImage(sourceFixture, drawnX, drawnY, drawnSize, drawnSize);
          fixtureContext.filter = "none";
          const face = {
            x: drawnX + baseFace.x * condition.scale,
            y: drawnY + baseFace.y * condition.scale,
            w: baseFace.w * condition.scale,
            h: baseFace.h * condition.scale,
          };
          if (condition.occlusion) {
            fixtureContext.fillStyle = "#676b70";
            fixtureContext.fillRect(
              face.x - face.w * 0.05,
              face.y + face.h * condition.occlusion.top,
              face.w * 1.1,
              face.h * condition.occlusion.height,
            );
          }

          for (const width of [640, 480, 320]) {
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = width;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) {
              throw new Error("Could not create benchmark canvas");
            }
            context.drawImage(fixture, 0, 0, width, width);
            const image = context.getImageData(0, 0, width, width);
            const run = () =>
              new Promise<WorkerResult>((resolve, reject) => {
                const requestId = id;
                id += 1;
                const timeout = window.setTimeout(
                  () =>
                    reject(
                      new Error(
                        `YuNet timed out for ${portrait.name} at ${width}px (${condition.name})`,
                      ),
                    ),
                  15_000,
                );
                const onMessage = (event: MessageEvent<WorkerResult>) => {
                  if (event.data.id !== requestId) {
                    return;
                  }
                  worker.removeEventListener("message", onMessage);
                  window.clearTimeout(timeout);
                  if (event.data.type === "error") {
                    reject(event.data.message ?? `YuNet failed at ${width}px`);
                  } else {
                    resolve(event.data);
                  }
                };
                worker.addEventListener("message", onMessage);
                const pixels = new Uint8ClampedArray(image.data);
                worker.postMessage(
                  {
                    id: requestId,
                    type: "process",
                    pipeline: "faces",
                    width,
                    height: width,
                    buffer: pixels.buffer,
                  },
                  [pixels.buffer],
                );
              });

            await run();
            const samples: Array<{
              elapsedMs: number;
              iou: number;
              unmatchedDetections: number;
              detectionBox: { x: number; y: number; w: number; h: number } | null;
            }> = [];
            for (let sample = 0; sample < 5; sample += 1) {
              const result = await run();
              const scale = 512 / width;
              const scoredDetections = (result.detections ?? []).map((detection) => {
                  const box = {
                    x: detection.box.x * scale,
                    y: detection.box.y * scale,
                    w: detection.box.w * scale,
                    h: detection.box.h * scale,
                  };
                  return { box, iou: intersectionOverUnion(box, face) };
                });
              const scored = scoredDetections.toSorted((a, b) => b.iou - a.iou);
              const best = scored[0];
              const bestIoU = best?.iou ?? 0;
              const matchedDetections = scored.filter((detection) => detection.iou >= 0.5).length;
              samples.push({
                elapsedMs: result.elapsedMs ?? 0,
                iou: bestIoU,
                unmatchedDetections: scored.length - Math.min(1, matchedDetections),
                detectionBox: best?.box ?? null,
              });
            }
            const times = samples.map((sample) => sample.elapsedMs).sort((a, b) => a - b);
            const ious = samples.map((sample) => sample.iou).sort((a, b) => a - b);
            const extras = samples
              .map((sample) => sample.unmatchedDetections)
              .sort((a, b) => a - b);
            const hitSamples = samples.filter((sample) => sample.iou >= 0.5).length;
            measurements.push({
              portrait: portrait.name,
              condition: condition.name,
              width,
              medianInferenceMs: times[Math.floor(times.length / 2)],
              medianIoU: ious[Math.floor(ious.length / 2)],
              hitSamples,
              misses: samples.length - hitSamples,
              medianUnmatchedDetections: extras[Math.floor(extras.length / 2)],
              representativeDetectionBox512: samples[2].detectionBox,
            });
          }
        }
      }
      return measurements;
    } finally {
      worker.terminate();
    }
  });

  console.log(`[bench] YuNet benchmark, 5 warm samples per case: ${JSON.stringify(results)}`);
  expect(results).toHaveLength(60);
  expect(results.every((result) => result.medianInferenceMs > 0)).toBe(true);
  expect(results.every((result) => result.hitSamples + result.misses === 5)).toBe(true);
  expect(results.every((result) => result.medianUnmatchedDetections === 0)).toBe(true);
  expect(
    results
      .filter(
        (result) =>
          result.portrait === "astronaut" ||
          result.portrait === "mae-jemison" ||
          result.portrait === "marsha-ivins" ||
          result.portrait === "sally-ride",
      )
      .every((result) => result.hitSamples === 5),
  ).toBe(true);
  expect(
    results
      .filter(
        (result) =>
          result.portrait === "franz-abt-profile" &&
          result.condition !== "low-light-with-occlusion",
      )
      .every((result) => result.hitSamples === 5),
  ).toBe(true);
  expect(
    results
      .filter(
        (result) =>
          result.portrait === "franz-abt-profile" &&
          result.condition === "low-light-with-occlusion",
      )
      .every((result) => result.hitSamples === 5),
  ).toBe(true);
  expect(
    results
      .filter((result) => result.portrait === "candid-portrait-bw")
      .every((result) => result.hitSamples === 5),
  ).toBe(true);
});

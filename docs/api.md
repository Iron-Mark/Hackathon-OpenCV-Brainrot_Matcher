# API

Base URL: the backend origin (`http://127.0.0.1:8000` locally). Through the frontend, the same paths are available under `/api` when `API_URL` is set.

The Vercel UI does **not** need this API for live vision or Analyze. Faces, objects, and default matching run in the browser (YuNet / NanoDet / local score). This contract is for the optional YOLOX container.

Frontend-only routes live under `/models/*` (never `/api/*`):

| Route | Role |
| --- | --- |
| `GET /models/ticket` | HMAC session ticket for paid AI |
| `POST /models/vision-match` | Optional Gemini rerank (opt-in, rate limited) |
| `POST /models/hybrid` | Optional paid AI brew (rate limited) |
| `GET /models/brainrot/[id]` | Character still |
| `GET /models/chant/[id]` | Italian chant |
| `GET /models/yunet` / `GET /models/nanodet` | Open-weight ONNX |

Bare curl to the AI routes is rejected. Analyze and the free sticker do not call them.

## `GET /health`

Liveness plus OpenCV and model status. This endpoint remains successful while
optional models are absent.

```json
{
  "ok": true,
  "service": "opencv-cloud-backend",
  "opencv": "4.12.0",
  "models": {
    "yunet": { "ready": true, "path": "weights/face_detection_yunet_2023mar.onnx" },
    "yolox": { "ready": false, "path": "weights/object_detection_yolox_2022nov.onnx" }
  }
}
```

## `GET /ready`

Readiness requires `BACKEND_API_TOKEN` to be configured with at least 32
characters. It does **not** require model files to be present: models download
the first time a model-backed request needs them, so a ready service may still
return `503` for a model request if that download fails.

```json
{
  "ready": true,
  "service": "opencv-cloud-backend",
  "model_loading": "lazy",
  "models": {
    "yunet": { "ready": false, "path": "weights/face_detection_yunet_2023mar.onnx" },
    "yolox": { "ready": false, "path": "weights/object_detection_yolox_2022nov.onnx" }
  }
}
```

## `GET /metrics`

Returns process-local counters (reset on restart): completed requests,
currently/max concurrently active HTTP requests, aggregate/max request duration,
status classes, and per-model load attempts, failures, in-flight/max in-flight
loads, and aggregate/max load duration. Request concurrency includes time spent
in the worker threadpool; model-load timing includes waiting for the
per-model download lock. These are diagnostic JSON metrics, not a Prometheus
endpoint.

## `GET /v1/pipelines`

```json
{
  "pipelines": [
    { "id": "faces", "label": "Detect faces", "needs_model": "yunet" },
    { "id": "objects", "label": "Detect objects", "needs_model": "yolox" },
    { "id": "edges", "label": "Canny edges", "needs_model": null },
    { "id": "grayscale", "label": "Grayscale", "needs_model": null },
    { "id": "blur", "label": "Gaussian blur", "needs_model": null }
  ]
}
```

## `POST /v1/process`

`multipart/form-data`

This endpoint fails closed unless `BACKEND_API_TOKEN` contains at least 32
characters. Send it as `Authorization: Bearer <token>`. Never expose this token
in browser JavaScript. Public deployments should also set
`BACKEND_CORS_ORIGINS` to the exact trusted frontend origin(s); `*` is rejected.

| Field | Type | Notes |
| --- | --- | --- |
| `file` | image | PNG, JPEG, WebP, BMP. Max 8 MB compressed, 2,073,600 decoded pixels, and 4096 px per side. |
| `pipeline` | string | One of the ids above. Default `faces`. |

Response:

```json
{
  "pipeline": "faces",
  "width": 1280,
  "height": 720,
  "elapsed_ms": 42.1,
  "model": "yunet",
  "image": "data:image/jpeg;base64,...",
  "detections": [
    {
      "label": "face",
      "score": 0.97,
      "box": { "x": 120, "y": 80, "w": 90, "h": 110 }
    }
  ]
}
```

Errors use `{ "detail": "..." }` with 4xx/5xx. `503` means a required model file is missing — run `python scripts/download_models.py`.

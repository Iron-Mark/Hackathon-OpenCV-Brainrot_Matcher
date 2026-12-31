from __future__ import annotations

import os
import secrets
import struct
import threading
import time
from typing import Annotated

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from app import vision, weights

MAX_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 1920 * 1080
MAX_DIMENSION = 4096
ALLOWED_FORMATS = {"BMP", "JPEG", "PNG", "WEBP"}
PIPELINES = (
    {"id": "faces", "label": "Detect faces", "needs_model": "yunet"},
    {"id": "objects", "label": "Detect objects", "needs_model": "yolox"},
    {"id": "edges", "label": "Canny edges", "needs_model": None},
    {"id": "grayscale", "label": "Grayscale", "needs_model": None},
    {"id": "blur", "label": "Gaussian blur", "needs_model": None},
)

app = FastAPI(title="opencv-cloud", version="0.1.0")

_METRICS_LOCK = threading.Lock()
_REQUEST_METRICS: dict[str, object] = {
    "total": 0,
    "in_flight": 0,
    "max_in_flight": 0,
    "duration_ms_total": 0.0,
    "duration_ms_max": 0.0,
    "status_classes": {},
}
_MODEL_LOAD_METRICS: dict[str, dict[str, float | int]] = {
    name: {
        "attempts": 0,
        "failures": 0,
        "in_flight": 0,
        "max_in_flight": 0,
        "duration_ms_total": 0.0,
        "duration_ms_max": 0.0,
    }
    for name in weights.MODELS
}


def _cors_origins() -> list[str]:
    configured = os.getenv("BACKEND_CORS_ORIGINS", "")
    if not configured.strip():
        return ["http://localhost:3000", "http://127.0.0.1:3000"]
    origins = [item.strip().rstrip("/") for item in configured.split(",") if item.strip()]
    if "*" in origins:
        raise RuntimeError("BACKEND_CORS_ORIGINS must list trusted origins; wildcard CORS is not allowed")
    return origins


app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def track_requests(request: Request, call_next):
    started = time.perf_counter()
    with _METRICS_LOCK:
        _REQUEST_METRICS["in_flight"] += 1
        _REQUEST_METRICS["max_in_flight"] = max(
            _REQUEST_METRICS["max_in_flight"], _REQUEST_METRICS["in_flight"]
        )

    status_code = 500
    try:
        response = await call_next(request)
        status_code = response.status_code
        return response
    finally:
        elapsed_ms = (time.perf_counter() - started) * 1000
        status_class = f"{status_code // 100}xx"
        with _METRICS_LOCK:
            _REQUEST_METRICS["total"] += 1
            _REQUEST_METRICS["in_flight"] -= 1
            _REQUEST_METRICS["duration_ms_total"] += elapsed_ms
            _REQUEST_METRICS["duration_ms_max"] = max(_REQUEST_METRICS["duration_ms_max"], elapsed_ms)
            status_classes = _REQUEST_METRICS["status_classes"]
            status_classes[status_class] = status_classes.get(status_class, 0) + 1


def _record_model_load(name: str, started: float, *, failed: bool) -> None:
    elapsed_ms = (time.perf_counter() - started) * 1000
    with _METRICS_LOCK:
        metric = _MODEL_LOAD_METRICS[name]
        metric["attempts"] += 1
        metric["failures"] += int(failed)
        metric["in_flight"] -= 1
        metric["duration_ms_total"] += elapsed_ms
        metric["duration_ms_max"] = max(metric["duration_ms_max"], elapsed_ms)


def _load_model(name: str) -> None:
    started = time.perf_counter()
    with _METRICS_LOCK:
        metric = _MODEL_LOAD_METRICS[name]
        metric["in_flight"] += 1
        metric["max_in_flight"] = max(metric["max_in_flight"], metric["in_flight"])

    failed = True
    try:
        weights.download_model(name)
        failed = False
    finally:
        _record_model_load(name, started, failed=failed)


def _metrics_snapshot() -> dict:
    with _METRICS_LOCK:
        return {
            "requests": {
                "total": _REQUEST_METRICS["total"],
                "in_flight": _REQUEST_METRICS["in_flight"],
                "max_in_flight": _REQUEST_METRICS["max_in_flight"],
                "duration_ms_total": round(_REQUEST_METRICS["duration_ms_total"], 2),
                "duration_ms_max": round(_REQUEST_METRICS["duration_ms_max"], 2),
                "status_classes": dict(_REQUEST_METRICS["status_classes"]),
            },
            "model_loads": {
                name: {
                    **metric,
                    "duration_ms_total": round(metric["duration_ms_total"], 2),
                    "duration_ms_max": round(metric["duration_ms_max"], 2),
                }
                for name, metric in _MODEL_LOAD_METRICS.items()
            },
        }


def _require_api_token(authorization: str | None) -> None:
    expected = os.getenv("BACKEND_API_TOKEN", "")
    if len(expected) < 32:
        raise HTTPException(503, "Image processing is not configured")
    scheme, _, supplied = (authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not secrets.compare_digest(supplied, expected):
        raise HTTPException(
            401,
            "Valid bearer token required",
            headers={"WWW-Authenticate": "Bearer"},
        )


_JPEG_SOF_MARKERS = frozenset(
    {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
)
_MAX_JPEG_SEGMENTS = 512


def _inspect_jpeg(payload: bytes) -> tuple[str, int, int]:
    pos = 2
    for _ in range(_MAX_JPEG_SEGMENTS):
        if pos >= len(payload) or payload[pos] != 0xFF:
            raise ValueError("Invalid JPEG marker")
        while pos < len(payload) and payload[pos] == 0xFF:
            pos += 1
        if pos >= len(payload):
            raise ValueError("Truncated JPEG marker")
        marker = payload[pos]
        pos += 1
        if marker == 0xD8 or marker == 0x01 or 0xD0 <= marker <= 0xD7:
            continue
        if marker in (0xD9, 0xDA):
            raise ValueError("JPEG missing SOF marker")
        if pos + 2 > len(payload):
            raise ValueError("Truncated JPEG segment")
        seg_len = struct.unpack(">H", payload[pos : pos + 2])[0]
        if seg_len < 2 or pos + seg_len > len(payload):
            raise ValueError("Invalid JPEG segment length")
        if marker in _JPEG_SOF_MARKERS:
            if seg_len < 7:
                raise ValueError("Truncated JPEG SOF segment")
            height, width = struct.unpack(">HH", payload[pos + 3 : pos + 7])
            return "JPEG", width, height
        pos += seg_len
    raise ValueError("JPEG exceeded marker limit")


def _inspect_webp(payload: bytes) -> tuple[str, int, int]:
    chunk = payload[12:16]
    if chunk == b"VP8X" and len(payload) >= 30:
        width = 1 + int.from_bytes(payload[24:27], "little")
        height = 1 + int.from_bytes(payload[27:30], "little")
        return "WEBP", width, height
    if chunk == b"VP8L" and len(payload) >= 25 and payload[20] == 0x2F:
        bits = struct.unpack("<I", payload[21:25])[0]
        return "WEBP", (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8 " and len(payload) >= 30 and payload[23:26] == b"\x9d\x01\x2a":
        raw_w, raw_h = struct.unpack("<HH", payload[26:30])
        return "WEBP", raw_w & 0x3FFF, raw_h & 0x3FFF
    raise ValueError("Invalid WEBP header")


def _inspect_image_header(payload: bytes) -> tuple[str, int, int]:
    """Read image format and pixel dimensions from container headers without decoding."""
    if payload[:8] == b"\x89PNG\r\n\x1a\n":
        if len(payload) < 24 or payload[12:16] != b"IHDR":
            raise ValueError("Invalid PNG header")
        width, height = struct.unpack(">II", payload[16:24])
        return "PNG", width, height

    if payload[:2] == b"BM":
        if len(payload) < 26:
            raise ValueError("Truncated BMP header")
        dib_size = struct.unpack("<I", payload[14:18])[0]
        if dib_size == 12:
            width, height = struct.unpack("<HH", payload[18:22])
            return "BMP", width, height
        if dib_size >= 40:
            raw_w, raw_h = struct.unpack("<ii", payload[18:26])
            if raw_w <= 0 or raw_h == 0:
                raise ValueError("Invalid BMP dimensions")
            return "BMP", raw_w, abs(raw_h)
        raise ValueError("Invalid BMP DIB header")

    if len(payload) >= 16 and payload[:4] == b"RIFF" and payload[8:12] == b"WEBP":
        return _inspect_webp(payload)

    if len(payload) >= 4 and payload[:2] == b"\xff\xd8":
        return _inspect_jpeg(payload)

    if (
        payload[:6] in (b"GIF87a", b"GIF89a")
        or payload[:4] in (b"II*\x00", b"MM\x00*")
        or payload[:4] == b"\x00\x00\x01\x00"
        or (len(payload) >= 12 and payload[4:8] == b"ftyp")
        or b"<svg" in payload[:512].lower()
    ):
        return "UNSUPPORTED", 0, 0

    raise ValueError("Unrecognized image header")


def _image_dimensions(payload: bytes) -> tuple[int, int]:
    try:
        image_format, width, height = _inspect_image_header(payload)
    except (OSError, ValueError, struct.error) as exc:
        raise HTTPException(400, "Could not inspect image") from exc

    if image_format not in ALLOWED_FORMATS:
        raise HTTPException(415, "Unsupported image format")
    if width <= 0 or height <= 0 or width > MAX_DIMENSION or height > MAX_DIMENSION or width * height > MAX_PIXELS:
        raise HTTPException(413, f"Decoded image exceeds {MAX_PIXELS} pixels")
    return width, height


def _process_image(payload: bytes, pipeline: str, model_name: str | None) -> dict:
    expected_width, expected_height = _image_dimensions(payload)
    array = np.frombuffer(payload, dtype=np.uint8)
    image = cv2.imdecode(array, cv2.IMREAD_COLOR)
    if image is None:
        raise HTTPException(400, "Could not decode image")
    height, width = image.shape[:2]
    if width != expected_width or height != expected_height or width * height > MAX_PIXELS:
        raise HTTPException(413, "Decoded image dimensions are unsafe")

    if model_name and not weights.is_ready(model_name):
        try:
            _load_model(model_name)
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(
                503,
                f"Model '{model_name}' is missing. Run backend/scripts/download_models.py ({exc})",
            ) from exc

    started = time.perf_counter()
    if pipeline == "faces":
        result, detections = vision.detect_faces(image, str(weights.model_path("yunet")))
    elif pipeline == "objects":
        result, detections = vision.detect_objects(image, str(weights.model_path("yolox")))
    elif pipeline == "edges":
        result, detections = vision.edges(image)
    elif pipeline == "blur":
        result, detections = vision.blur(image)
    else:
        result, detections = vision.grayscale(image)
    elapsed_ms = (time.perf_counter() - started) * 1000

    return {
        "pipeline": pipeline,
        "width": int(width),
        "height": int(height),
        "elapsed_ms": round(elapsed_ms, 2),
        "model": model_name,
        "image": vision.to_data_url(result),
        "detections": detections,
    }


@app.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "service": "opencv-cloud-backend",
        "opencv": cv2.__version__,
        "models": weights.status(),
    }


@app.get("/ready")
def readiness() -> dict:
    if len(os.getenv("BACKEND_API_TOKEN", "")) < 32:
        raise HTTPException(503, "BACKEND_API_TOKEN must contain at least 32 characters")
    return {
        "ready": True,
        "service": "opencv-cloud-backend",
        "model_loading": "lazy",
        "models": weights.status(),
    }


@app.get("/metrics")
def metrics() -> dict:
    return _metrics_snapshot()


@app.get("/v1/pipelines")
def list_pipelines() -> dict:
    return {"pipelines": list(PIPELINES)}


@app.post("/v1/process")
async def process(
    file: Annotated[UploadFile, File()],
    pipeline: Annotated[str, Form()] = "faces",
    authorization: Annotated[str | None, Header()] = None,
) -> dict:
    _require_api_token(authorization)
    pipeline = pipeline.strip().lower()
    known = {item["id"]: item for item in PIPELINES}
    if pipeline not in known:
        raise HTTPException(400, f"Unknown pipeline '{pipeline}'")

    payload = await file.read(MAX_BYTES + 1)
    if not payload:
        raise HTTPException(400, "Empty file")
    if len(payload) > MAX_BYTES:
        raise HTTPException(413, "Image exceeds 8 MB")

    spec = known[pipeline]
    model_name = spec["needs_model"]
    return await run_in_threadpool(_process_image, payload, pipeline, model_name)

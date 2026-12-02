import asyncio
import os
from contextlib import asynccontextmanager

import cv2
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from paddleocr import PaddleOCR

MAX_IMAGE_BYTES = 10 * 1024 * 1024
MAX_IMAGE_PIXELS = 16_000_000
MAX_IMAGE_SIDE = 8192
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# SOF0–SOF15 排除 DHT(C4)/JPG(C8)/DAC(CC)：其余帧头带真实宽高，供解压前校验
JPEG_FRAME_MARKERS = frozenset({0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF})
MODEL_DET = os.getenv("OCR_DETECTION_MODEL", "PP-OCRv6_small_det")
MODEL_REC = os.getenv("OCR_RECOGNITION_MODEL", "PP-OCRv6_small_rec")
DEVICE = os.getenv("OCR_DEVICE", "cpu")


def as_json(value):
    return value.tolist() if hasattr(value, "tolist") else value


def result_payload(result):
    raw = getattr(result, "json", result)
    raw = raw() if callable(raw) else raw
    if not isinstance(raw, dict):
        raise ValueError("unsupported PaddleOCR result")
    return raw.get("res", raw)


def lines_from_result(result):
    payload = result_payload(result)
    texts = payload.get("rec_texts", [])
    scores = payload.get("rec_scores", [])
    boxes = payload.get("rec_polys", payload.get("dt_polys", []))
    if not (len(texts) == len(scores) == len(boxes)):
        raise ValueError("inconsistent PaddleOCR result")
    return [{"text": str(text), "confidence": float(score), "boundingBox": as_json(box)} for text, score, box in zip(texts, scores, boxes) if str(text).strip()]


def image_dimensions(data):
    # 只读已缓冲字节解析 PNG IHDR / JPEG SOFn 头，避免 cv2.imdecode 解压炸弹
    if data[:8] == PNG_SIGNATURE:
        if len(data) < 24 or data[12:16] != b"IHDR":
            return None
        return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")
    if data[:2] == b"\xff\xd8":
        offset = 2
        while offset + 4 <= len(data):
            if data[offset] != 0xFF:
                return None
            marker = data[offset + 1]
            if marker == 0xFF:  # 标记前允许 0xFF 填充字节
                offset += 1
                continue
            if marker == 0x01 or 0xD0 <= marker <= 0xD7:  # RSTn/TEM 无长度字段
                offset += 2
                continue
            if marker == 0xD9 or marker == 0xDA:  # 帧头必须出现在 SOS 之前
                return None
            length = int.from_bytes(data[offset + 2 : offset + 4], "big")
            if length < 2:
                return None
            if marker in JPEG_FRAME_MARKERS:
                if offset + 9 > len(data):
                    return None
                return int.from_bytes(data[offset + 7 : offset + 9], "big"), int.from_bytes(data[offset + 5 : offset + 7], "big")
            offset += 2 + length
    return None


def ensure_safe_dimensions(data):
    size = image_dimensions(data)
    if size is None:
        raise HTTPException(422, "invalid image content")
    width, height = size
    if width < 1 or height < 1 or width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE or width * height > MAX_IMAGE_PIXELS:
        raise HTTPException(422, "image dimensions exceed limits")


def declared_length_exceeds(request):
    # 仅读 Content-Length 头预判，不消费 body；头缺失或不可解析时交给流式限长
    try:
        return int(request.headers.get("content-length", "")) > MAX_IMAGE_BYTES
    except ValueError:
        return False


async def read_body(request):
    chunks = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_IMAGE_BYTES:
            raise HTTPException(413, "image must be between 1 byte and 10 MiB")
        chunks.append(chunk)
    body = b"".join(chunks)
    if not body:
        raise HTTPException(413, "image must be between 1 byte and 10 MiB")
    return body


def infer(ocr, image):
    return [line for result in ocr.predict(image) for line in lines_from_result(result)]


@asynccontextmanager
async def lifespan(app):
    app.state.inference_semaphore = asyncio.Semaphore(1)
    app.state.ocr = PaddleOCR(
        text_detection_model_name=MODEL_DET,
        text_recognition_model_name=MODEL_REC,
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        device=DEVICE,
    )
    yield


app = FastAPI(title="Junde private PaddleOCR", lifespan=lifespan)


@app.get("/live")
async def live():
    return {"status": "ok"}


@app.get("/ready")
async def ready(request: Request):
    return {"status": "ready", "detectionModel": MODEL_DET, "recognitionModel": MODEL_REC}


@app.post("/v1/ocr")
async def recognize(request: Request):
    content_type = request.headers.get("content-type", "").split(";", 1)[0].lower()
    if content_type not in {"image/jpeg", "image/png", "application/octet-stream"}:
        raise HTTPException(415, "only JPEG and PNG images are accepted")
    if declared_length_exceeds(request):
        raise HTTPException(413, "image must be between 1 byte and 10 MiB")
    body = await read_body(request)
    ensure_safe_dimensions(body)
    encoded = np.frombuffer(body, dtype=np.uint8)
    # 解码与推理都移出事件循环线程，Semaphore(1) 保证同一时刻只有一次推理占用内存
    async with request.app.state.inference_semaphore:
        image = await asyncio.to_thread(cv2.imdecode, encoded, cv2.IMREAD_COLOR)
        if image is None:
            raise HTTPException(422, "invalid image content")
        try:
            lines = await asyncio.to_thread(infer, request.app.state.ocr, image)
            return {"lines": lines}
        except ValueError as error:
            raise HTTPException(502, "invalid OCR result") from error
        except Exception as error:
            raise HTTPException(503, "OCR inference unavailable") from error

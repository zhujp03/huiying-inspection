"""apps/ocr-service/app.py 的离线单元测试：cv2/numpy/paddleocr 用桩替换，
覆盖流式限长、图像头/像素上限校验、探针不被推理阻塞与推理信号量串行化。
运行：python3 tests/ocr-service/test_app.py -v
"""
import asyncio
import importlib.util
import sys
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock

import httpx
from fastapi import HTTPException

APP_PATH = Path(__file__).resolve().parents[2] / "apps" / "ocr-service" / "app.py"


class Cv2Stub(types.ModuleType):
    IMREAD_COLOR = 1

    def __init__(self):
        super().__init__("cv2")
        self.decode_result = object()
        self.decode_calls = []
        self.decode_behavior = None

    def imdecode(self, buffer, flags):
        self.decode_calls.append((buffer, flags))
        if self.decode_behavior is not None:
            return self.decode_behavior(buffer, flags)
        return self.decode_result


cv2_stub = Cv2Stub()
numpy_stub = types.ModuleType("numpy")
numpy_stub.uint8 = "uint8"
numpy_stub.frombuffer = lambda buffer, dtype=None: buffer
paddleocr_stub = types.ModuleType("paddleocr")
paddleocr_stub.PaddleOCR = object
sys.modules["cv2"] = cv2_stub
sys.modules["numpy"] = numpy_stub
sys.modules["paddleocr"] = paddleocr_stub

_spec = importlib.util.spec_from_file_location("ocr_service_app", APP_PATH)
app_module = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(app_module)


def jpeg_segment(marker, payload):
    return bytes([0xFF, marker]) + (len(payload) + 2).to_bytes(2, "big") + payload


def png_bytes(width, height, tail=b""):
    ihdr = width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x02\x00\x00\x00"
    return b"\x89PNG\r\n\x1a\n" + (13).to_bytes(4, "big") + b"IHDR" + ihdr + tail


def jpeg_bytes(width, height, sof=0xC0, pad=b""):
    frame = b"\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03\x01\x11\x00\x02\x11\x01\x03\x11\x01"
    return b"\xff\xd8" + jpeg_segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00") + pad + jpeg_segment(sof, frame) + b"\xff\xd9"


def sample_payload():
    return {"res": {"rec_texts": ["hello"], "rec_scores": [0.97], "rec_polys": [[[0, 0], [8, 0], [8, 4], [0, 4]]]}}


class ResultStub:
    def __init__(self, payload):
        self._payload = payload

    @property
    def json(self):
        return self._payload


class OcrStub:
    def __init__(self):
        self.behavior = lambda image: [ResultStub(sample_payload())]
        self.calls = []

    def predict(self, image):
        self.calls.append(image)
        yield from self.behavior(image)


class StreamRequestStub:
    def __init__(self, chunks, content_length=None):
        self.chunks = chunks
        self.yielded = 0
        self.headers = {"content-type": "application/octet-stream"}
        if content_length is not None:
            self.headers["content-length"] = str(content_length)

    async def stream(self):
        for chunk in self.chunks:
            self.yielded += 1
            yield chunk


def assert_http_error(test, status, call):
    with test.assertRaises(HTTPException) as caught:
        call()
    test.assertEqual(caught.exception.status_code, status)


class ReadBodyTests(unittest.IsolatedAsyncioTestCase):
    async def test_joins_chunks_under_limit(self):
        request = StreamRequestStub([b"ab", b"cde"])
        self.assertEqual(await app_module.read_body(request), b"abcde")
        self.assertEqual(request.yielded, 2)

    async def test_rejects_over_limit_and_stops_reading(self):
        chunk = b"x" * (4 * 1024 * 1024)
        request = StreamRequestStub([chunk, chunk, chunk, chunk, chunk])
        with self.assertRaises(HTTPException) as caught:
            await app_module.read_body(request)
        self.assertEqual(caught.exception.status_code, 413)
        self.assertEqual(request.yielded, 3)

    async def test_rejects_empty_body(self):
        with self.assertRaises(HTTPException) as caught:
            await app_module.read_body(StreamRequestStub([]))
        self.assertEqual(caught.exception.status_code, 413)


class ImageHeaderTests(unittest.TestCase):
    def test_reads_png_ihdr(self):
        self.assertEqual(app_module.image_dimensions(png_bytes(1234, 567)), (1234, 567))

    def test_reads_jpeg_sof(self):
        self.assertEqual(app_module.image_dimensions(jpeg_bytes(800, 600)), (800, 600))

    def test_reads_progressive_jpeg(self):
        self.assertEqual(app_module.image_dimensions(jpeg_bytes(640, 480, sof=0xC2)), (640, 480))

    def test_tolerates_jpeg_fill_bytes(self):
        self.assertEqual(app_module.image_dimensions(jpeg_bytes(320, 200, pad=b"\xff")), (320, 200))

    def test_returns_none_for_unknown_content(self):
        self.assertIsNone(app_module.image_dimensions(b"not an image"))
        self.assertIsNone(app_module.image_dimensions(b""))


class DimensionGuardTests(unittest.TestCase):
    def test_accepts_exact_pixel_limit(self):
        app_module.ensure_safe_dimensions(png_bytes(4000, 4000))

    def test_rejects_pixel_bomb(self):
        assert_http_error(self, 422, lambda: app_module.ensure_safe_dimensions(png_bytes(4000, 4001)))

    def test_accepts_max_side(self):
        app_module.ensure_safe_dimensions(png_bytes(8192, 100))

    def test_rejects_side_over_limit(self):
        assert_http_error(self, 422, lambda: app_module.ensure_safe_dimensions(png_bytes(8193, 100)))

    def test_rejects_unparseable_header(self):
        assert_http_error(self, 422, lambda: app_module.ensure_safe_dimensions(b"garbage"))


class EndpointTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.ocr = OcrStub()
        app_module.app.state.ocr = self.ocr
        app_module.app.state.inference_semaphore = asyncio.Semaphore(1)
        cv2_stub.decode_result = object()
        cv2_stub.decode_calls = []
        cv2_stub.decode_behavior = None
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app_module.app), base_url="http://ocr")

    async def asyncTearDown(self):
        await self.client.aclose()

    async def post_image(self, body, content_type="application/octet-stream"):
        return await self.client.post("/v1/ocr", headers={"content-type": content_type}, content=body)

    async def test_rejects_unsupported_content_type(self):
        response = await self.post_image(png_bytes(10, 10), "text/plain")
        self.assertEqual(response.status_code, 415)

    async def test_rejects_body_over_limit_with_413(self):
        response = await self.post_image(b"x" * (10 * 1024 * 1024 + 1))
        self.assertEqual(response.status_code, 413)
        self.assertEqual(cv2_stub.decode_calls, [])

    async def test_rejects_invalid_content_with_422(self):
        response = await self.post_image(b"\x00" * 64)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(cv2_stub.decode_calls, [])

    async def test_rejects_pixel_bomb_header_with_422(self):
        response = await self.post_image(png_bytes(20000, 20000) + b"\x00" * 64)
        self.assertEqual(response.status_code, 422)
        self.assertEqual(cv2_stub.decode_calls, [])

    async def test_returns_contract_lines(self):
        response = await self.post_image(png_bytes(120, 40))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"lines": [{"text": "hello", "confidence": 0.97, "boundingBox": [[0, 0], [8, 0], [8, 4], [0, 4]]}]})

    async def test_maps_inconsistent_result_to_502(self):
        self.ocr.behavior = lambda image: [ResultStub({"res": {"rec_texts": ["a"], "rec_scores": [], "rec_polys": []}})]
        response = await self.post_image(png_bytes(10, 10))
        self.assertEqual(response.status_code, 502)

    async def test_maps_inference_failure_to_503(self):
        def boom(image):
            raise RuntimeError("boom")

        self.ocr.behavior = boom
        response = await self.post_image(png_bytes(10, 10))
        self.assertEqual(response.status_code, 503)

    async def test_probes_stay_responsive_while_inference_blocks(self):
        entered = threading.Event()
        release = threading.Event()

        def blocking(image):
            entered.set()
            release.wait(5)
            return [ResultStub(sample_payload())]

        self.ocr.behavior = blocking
        task = asyncio.create_task(self.post_image(png_bytes(10, 10)))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
            started = time.perf_counter()
            live = await self.client.get("/live")
            ready = await self.client.get("/ready")
            elapsed = time.perf_counter() - started
            self.assertLess(elapsed, 0.5)
            self.assertFalse(task.done())
        finally:
            release.set()
            response = await task
        self.assertEqual(live.json(), {"status": "ok"})
        self.assertEqual(ready.status_code, 200)
        self.assertEqual(response.status_code, 200)

    async def test_live_probe_responsive_while_decode_blocks(self):
        entered = threading.Event()
        release = threading.Event()

        def blocking(buffer, flags):
            entered.set()
            release.wait(5)
            return object()

        cv2_stub.decode_behavior = blocking
        task = asyncio.create_task(self.post_image(png_bytes(10, 10)))
        try:
            self.assertTrue(await asyncio.to_thread(entered.wait, 2))
            started = time.perf_counter()
            live = await self.client.get("/live")
            elapsed = time.perf_counter() - started
            self.assertLess(elapsed, 0.5)
            self.assertFalse(task.done())
        finally:
            release.set()
            response = await task
        self.assertEqual(live.status_code, 200)
        self.assertEqual(response.status_code, 200)

    async def test_semaphore_serializes_inference(self):
        lock = threading.Lock()
        state = {"active": 0, "peak": 0}

        def slow(image):
            with lock:
                state["active"] += 1
                state["peak"] = max(state["peak"], state["active"])
            time.sleep(0.2)
            with lock:
                state["active"] -= 1
            return [ResultStub(sample_payload())]

        self.ocr.behavior = slow
        responses = await asyncio.gather(self.post_image(png_bytes(10, 10)), self.post_image(png_bytes(11, 11)))
        self.assertEqual([response.status_code for response in responses], [200, 200])
        self.assertEqual(state["peak"], 1)


class DeclaredLengthTests(unittest.IsolatedAsyncioTestCase):
    async def test_rejects_declared_content_length_over_limit_without_reading(self):
        request = StreamRequestStub([b"tiny"], content_length=10 * 1024 * 1024 + 1)
        read_calls = []
        original_read_body = app_module.read_body

        async def counting_read_body(inner_request):
            read_calls.append(inner_request)
            return await original_read_body(inner_request)

        with mock.patch.object(app_module, "read_body", counting_read_body):
            with self.assertRaises(HTTPException) as caught:
                await app_module.recognize(request)
        self.assertEqual(caught.exception.status_code, 413)
        self.assertEqual(read_calls, [])
        self.assertEqual(request.yielded, 0)

    async def test_rejects_stream_over_limit_when_declared_length_is_under_limit(self):
        chunk = b"x" * (4 * 1024 * 1024)
        request = StreamRequestStub([chunk, chunk, chunk], content_length=1024)
        with self.assertRaises(HTTPException) as caught:
            await app_module.recognize(request)
        self.assertEqual(caught.exception.status_code, 413)
        self.assertEqual(request.yielded, 3)


if __name__ == "__main__":
    unittest.main(verbosity=2)

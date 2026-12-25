import http.client
import socket
import struct
import sys
import threading
import types
import unittest
from unittest import mock
from http.server import ThreadingHTTPServer

import server


class RunnerServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.TOKEN = "test-session-token"
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()
        cls.port = cls.httpd.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join()

    def request(self, path, origin=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        headers = {"Connection": "close"}
        if origin:
            headers["Origin"] = origin
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        body = response.read()
        result = response.status, response.getheader("Access-Control-Allow-Origin"), body
        connection.close()
        return result

    def test_health_is_available(self):
        status, _, body = self.request("/health")
        self.assertEqual(status, 200)
        self.assertEqual(body, b'{"ok":true}')

    def test_stream_requires_bearer_token(self):
        status, _, _ = self.request("/stream.mjpg?token=wrong")
        self.assertEqual(status, 401)

    def test_pages_origin_is_explicitly_allowed(self):
        status, origin, _ = self.request("/health", server.PAGES_ORIGIN)
        self.assertEqual(status, 200)
        self.assertEqual(origin, server.PAGES_ORIGIN)

    def test_untrusted_origin_gets_no_cors_grant(self):
        status, origin, _ = self.request("/health", "https://example.invalid")
        self.assertEqual(status, 200)
        self.assertIsNone(origin)

    def test_masked_websocket_frame_is_decoded(self):
        left, right = socket.socketpair()
        try:
            payload = b'{"buttons":[0,12]}'
            mask = b"\x01\x02\x03\x04"
            masked = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
            left.sendall(bytes((0x81, 0x80 | len(payload))) + mask + masked)
            self.assertEqual(server.read_frame(right), payload)
        finally:
            left.close()
            right.close()

    def test_websocket_frame_uses_binary_opcode(self):
        frame = server.websocket_frame(b"audio", 2)
        self.assertEqual(frame[:2], bytes((0x82, 5)))
        self.assertEqual(frame[2:], b"audio")

    def test_gamepad_input_is_injected_as_evdev_events(self):
        class FakeDevice:
            def __init__(self):
                self.events = []

            def write(self, event_type, code, value):
                self.events.append((event_type, code, value))

            def syn(self):
                pass

            def close(self):
                pass

        device = FakeDevice()
        codes = {
            "EV_KEY": 1, "EV_ABS": 3, "ABS_HAT0X": 16, "ABS_HAT0Y": 17,
            "BUS_USB": 3,
        }
        for index, name in enumerate(server.button_codes.values(), start=100):
            codes[name] = index
        evdev = types.ModuleType("evdev")
        evdev.AbsInfo = lambda **kwargs: kwargs
        evdev.UInput = lambda *args, **kwargs: device
        evdev.ecodes = types.SimpleNamespace(**codes)
        previous_gamepad = server.gamepad
        previous_keys = set(server.gamepad_keys)
        with mock.patch.dict(sys.modules, {"evdev": evdev}):
            try:
                server.create_virtual_gamepad()
                server.push_keys([0, 12, 15, 99])
                self.assertIn((1, codes["BTN_SOUTH"], 1), device.events)
                self.assertIn((3, 16, 1), device.events)
                self.assertIn((3, 17, -1), device.events)
                server.push_keys([])
                self.assertIn((1, codes["BTN_SOUTH"], 0), device.events)
                self.assertEqual(server.push_keys.x_axis, 0)
                self.assertEqual(server.push_keys.y_axis, 0)
            finally:
                server.gamepad = previous_gamepad
                server.gamepad_keys = previous_keys
                server.push_keys.x_axis = 0
                server.push_keys.y_axis = 0


if __name__ == "__main__":
    unittest.main()

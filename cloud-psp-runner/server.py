#!/usr/bin/env python3
"""Small, dependency-free MJPEG and WebSocket bridge for a local PPSSPP process."""
import base64
import hashlib
import hmac
import json
import os
import secrets
import socket
import struct
import subprocess
import threading
import queue
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HOST = os.environ.get("PSP_BIND", "127.0.0.1")
PORT = int(os.environ.get("PSP_PORT", "8765"))
TOKEN = os.environ.get("PSP_SESSION_TOKEN", "")
DISPLAY = os.environ.get("DISPLAY", ":99")
FRAME_SIZE = (480, 272)
FRAME_BOUNDARY = b"--frame\r\nContent-Type: image/jpeg\r\n\r\n"
clients = set()
clients_lock = threading.Lock()
client_locks = {}
gamepad = None
gamepad_events = {}
gamepad_keys = {}
gamepad_lock = threading.Lock()
PAGES_ORIGIN = "https://anandjhaji7134-dev.github.io"
button_codes = {
    "0": "BTN_SOUTH", "1": "BTN_EAST", "2": "BTN_WEST", "3": "BTN_NORTH",
    "4": "BTN_TL", "5": "BTN_TR", "6": "BTN_TL2", "7": "BTN_TR2",
    "8": "BTN_SELECT", "9": "BTN_START", "10": "BTN_THUMBL", "11": "BTN_THUMBR",
}


def authorized(value):
    return bool(TOKEN) and hmac.compare_digest(value or "", TOKEN)


def websocket_frame(payload, opcode=1):
    if isinstance(payload, str):
        payload = payload.encode("utf-8")
    length = len(payload)
    if length < 126:
        header = bytes((0x80 | opcode, length))
    elif length < 65536:
        header = bytes((0x80 | opcode, 126)) + struct.pack("!H", length)
    else:
        header = bytes((0x80 | opcode, 127)) + struct.pack("!Q", length)
    return header + payload


def read_frame(sock):
    header = sock.recv(2)
    if len(header) != 2:
        return None
    length = header[1] & 127
    def receive(size):
        result = bytearray()
        while len(result) < size:
            part = sock.recv(size - len(result))
            if not part:
                return None
            result.extend(part)
        return bytes(result)
    if length == 126:
        raw_length = receive(2)
        if raw_length is None:
            return None
        length = struct.unpack("!H", raw_length)[0]
    elif length == 127:
        raw_length = receive(8)
        if raw_length is None:
            return None
        length = struct.unpack("!Q", raw_length)[0]
    if length > 8192:
        return None
    mask = receive(4) if header[1] & 128 else b""
    payload = receive(length)
    if payload is None:
        return None
    if mask:
        payload = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
    return payload


def push_keys(buttons):
    wanted = set(str(button) for button in buttons if str(button) in button_codes or str(button) in ("12", "13", "14", "15"))
    with gamepad_lock:
        if gamepad is None:
            raise RuntimeError("The virtual PSP gamepad has not been initialized.")
        for button in gamepad_keys - wanted:
            if button in button_codes:
                gamepad.write(gamepad_events["EV_KEY"], gamepad_events[button_codes[button]], 0)
        for button in wanted - gamepad_keys:
            if button in button_codes:
                gamepad.write(gamepad_events["EV_KEY"], gamepad_events[button_codes[button]], 1)
        x_axis = int("15" in wanted) - int("14" in wanted)
        y_axis = int("13" in wanted) - int("12" in wanted)
        if x_axis != push_keys.x_axis:
            gamepad.write(gamepad_events["EV_ABS"], gamepad_events["ABS_HAT0X"], x_axis)
            push_keys.x_axis = x_axis
        if y_axis != push_keys.y_axis:
            gamepad.write(gamepad_events["EV_ABS"], gamepad_events["ABS_HAT0Y"], y_axis)
            push_keys.y_axis = y_axis
        gamepad.syn()
        gamepad_keys.clear()
        gamepad_keys.update(wanted)


push_keys.x_axis = 0
push_keys.y_axis = 0


def create_virtual_gamepad():
    global gamepad, gamepad_events, gamepad_keys
    from evdev import AbsInfo, UInput, ecodes

    gamepad_events = {
        "EV_KEY": ecodes.EV_KEY,
        "EV_ABS": ecodes.EV_ABS,
        "ABS_HAT0X": ecodes.ABS_HAT0X,
        "ABS_HAT0Y": ecodes.ABS_HAT0Y,
    }
    gamepad_events.update({name: getattr(ecodes, name) for name in button_codes.values()})
    capabilities = {
        ecodes.EV_KEY: [gamepad_events[name] for name in button_codes.values()],
        ecodes.EV_ABS: [
            (ecodes.ABS_HAT0X, AbsInfo(value=0, min=-1, max=1, fuzz=0, flat=0, resolution=0)),
            (ecodes.ABS_HAT0Y, AbsInfo(value=0, min=-1, max=1, fuzz=0, flat=0, resolution=0)),
        ],
    }
    gamepad = UInput(capabilities, name="MEGA PSP Virtual Gamepad", bustype=ecodes.BUS_USB, vendor=0x045e, product=0x028e)
    gamepad_keys = set()
    return gamepad


def start_capture():
    return subprocess.Popen(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-f", "x11grab", "-framerate", "60",
            "-video_size", "{}x{}".format(*FRAME_SIZE),
            "-i", DISPLAY,
            "-an", "-f", "image2pipe", "-vcodec", "mjpeg",
            "-q:v", "8", "pipe:1",
        ],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0
    )


def audio_capture():
    source = os.environ.get("PSP_AUDIO_SOURCE", "psp.monitor")
    capture = subprocess.Popen(
        [
            "ffmpeg", "-hide_banner", "-loglevel", "error",
            "-f", "pulse", "-i", source,
            "-ac", "2", "-ar", "44100", "-f", "s16le", "pipe:1",
        ],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0
    )
    try:
        while True:
            data = os.read(capture.stdout.fileno(), 4096)
            if not data:
                return
            frame = websocket_frame(data, 2)
            with clients_lock:
                connected = list(clients)
            for client in connected:
                lock = client_locks.get(client)
                if not lock:
                    continue
                try:
                    with lock:
                        client.sendall(frame)
                except OSError:
                    pass
    finally:
        capture.terminate()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def end_headers(self):
        origin = self.headers.get("Origin")
        if origin == PAGES_ORIGIN or origin == PAGES_ORIGIN + "/webclient":
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        super().end_headers()

    def do_OPTIONS(self):
        origin = self.headers.get("Origin")
        if origin != PAGES_ORIGIN:
            self.send_error(403, "Origin not allowed")
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "300")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        query = parse_qs(parsed.query)
        supplied = query.get("token", [""])[0]
        if parsed.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", "11")
            self.end_headers()
            self.wfile.write(b'{"ok":true}')
            return
        if not authorized(supplied):
            self.send_error(401, "Unauthorized")
            return
        if parsed.path == "/session":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            body = json.dumps({"token": TOKEN, "video": "/stream.mjpg", "control": "/ws"}).encode("utf-8")
            self.wfile.write(body)
            return
        if parsed.path == "/stream.mjpg":
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("Connection", "close")
            self.end_headers()
            capture = start_capture()
            frame_queue = queue.Queue(maxsize=1)
            capture_done = threading.Event()
            producer = threading.Thread(
                target=read_latest_frames,
                args=(capture, frame_queue, capture_done),
                daemon=True,
            )
            producer.start()
            try:
                while True:
                    try:
                        jpeg = frame_queue.get(timeout=0.25)
                    except queue.Empty:
                        if capture_done.is_set():
                            break
                        continue
                    self.wfile.write(FRAME_BOUNDARY + b"Content-Length: " + str(len(jpeg)).encode() + b"\r\n\r\n" + jpeg + b"\r\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                capture_done.set()
                capture.terminate()
                producer.join(timeout=1)
            return
        if parsed.path == "/ws":
            self.websocket(supplied)
            return
        self.send_error(404, "Not found")

    def websocket(self, supplied):
        key = self.headers.get("Sec-WebSocket-Key")
        if self.headers.get("Origin") not in (PAGES_ORIGIN, PAGES_ORIGIN + "/webclient"):
            self.send_error(403, "Origin not allowed")
            return
        if not key or self.headers.get("Upgrade", "").lower() != "websocket":
            self.send_error(400, "WebSocket upgrade required")
            return
        accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        self.send_response(101, "Switching Protocols")
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", accept)
        self.end_headers()
        sock = self.connection
        sock.settimeout(15)
        with clients_lock:
            clients.add(sock)
            client_locks[sock] = threading.Lock()
        try:
            while True:
                payload = read_frame(sock)
                if payload is None:
                    break
                try:
                    message = json.loads(payload.decode("utf-8"))
                    push_keys(message.get("buttons", []))
                except (ValueError, TypeError):
                    with client_locks[sock]:
                        sock.sendall(websocket_frame('{"error":"invalid input"}'))
        except (OSError, socket.timeout):
            pass
        finally:
            push_keys([])
            with clients_lock:
                clients.discard(sock)
                client_locks.pop(sock, None)


def main():
    if not TOKEN:
        raise SystemExit("PSP_SESSION_TOKEN is required.")
    create_virtual_gamepad()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print("Cloud PSP bridge listening on {}:{}".format(HOST, PORT), flush=True)
    threading.Thread(target=audio_capture, daemon=True).start()
    try:
        server.serve_forever()
    finally:
        with gamepad_lock:
            gamepad.close()


def read_latest_frames(capture, frame_queue, stopped):
    frame_buffer = bytearray()
    try:
        while not stopped.is_set():
            data = os.read(capture.stdout.fileno(), 4096)
            if not data:
                return
            frame_buffer.extend(data)
            while True:
                start = frame_buffer.find(b"\xff\xd8")
                end = frame_buffer.find(b"\xff\xd9", start + 2)
                if start >= 0 and end >= 0:
                    jpeg = bytes(frame_buffer[start:end + 2])
                    del frame_buffer[:end + 2]
                    if frame_queue.full():
                        try:
                            frame_queue.get_nowait()
                        except queue.Empty:
                            pass
                    frame_queue.put_nowait(jpeg)
                elif start < 0 and len(frame_buffer) > 1:
                    del frame_buffer[:-1]
                    break
                else:
                    break
    finally:
        stopped.set()


if __name__ == "__main__":
    main()

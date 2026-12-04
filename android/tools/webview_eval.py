"""Evaluate JavaScript inside the running app's WebView.

Debug builds run with WebView debugging on, so the reader can be inspected from
the command line over the Chrome DevTools Protocol without adding any code to
the app itself:

    python android/tools/webview_eval.py "window.LVBook.info()"

Expressions are evaluated with awaitPromise, so an async IIFE works too.
"""
import base64
import json
import os
import socket
import struct
import subprocess
import sys
import time
import urllib.request

ADB = os.path.join(os.environ.get("LOCALAPPDATA", ""),
                   "Android", "Sdk", "platform-tools", "adb.exe")
PORT = 9333


def adb(*args):
    return subprocess.run([ADB] + list(args), capture_output=True, text=True)


def pick_device():
    out = adb("devices")
    devices = []
    for line in out.stdout.splitlines()[1:]:
        parts = line.split()
        if len(parts) >= 2 and parts[1] == "device":
            devices.append(parts[0])
    # A plugged-in phone would otherwise win over the test emulator.
    for serial in devices:
        if serial.startswith("emulator-"):
            return serial
    if devices:
        return devices[0]
    raise SystemExit("no authorized device attached")


def devtools_socket(serial):
    pid = adb("-s", serial, "shell", "pidof", "com.latticeveil.novels").stdout.strip()
    out = adb("-s", serial, "shell", "cat", "/proc/net/unix")
    names = [line.split()[-1] for line in out.stdout.splitlines()
             if "webview_devtools_remote" in line]
    if pid:
        for name in names:
            if name.endswith("_" + pid):
                return name.lstrip("@")
    if names:
        return names[0].lstrip("@")
    raise SystemExit("no WebView socket: is the reader running?")


def ws_connect(port, path):
    sock = socket.create_connection(("127.0.0.1", port), timeout=20)
    key = base64.b64encode(os.urandom(16)).decode()
    request = (
        "GET {0} HTTP/1.1\r\nHost: 127.0.0.1:{1}\r\nUpgrade: websocket\r\n"
        "Connection: Upgrade\r\nSec-WebSocket-Key: {2}\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n".format(path, port, key)
    )
    sock.sendall(request.encode())
    buffer = b""
    while b"\r\n\r\n" not in buffer:
        chunk = sock.recv(4096)
        if not chunk:
            raise SystemExit("devtools closed the connection")
        buffer += chunk
    head, rest = buffer.split(b"\r\n\r\n", 1)
    if b"101" not in head.split(b"\r\n")[0]:
        raise SystemExit("handshake failed: " + head.decode("utf-8", "replace"))
    return sock, rest


def send_text(sock, payload):
    mask = os.urandom(4)
    header = bytearray([0x81])
    length = len(payload)
    if length < 126:
        header.append(0x80 | length)
    elif length < 65536:
        header.append(0x80 | 126)
        header += struct.pack(">H", length)
    else:
        header.append(0x80 | 127)
        header += struct.pack(">Q", length)
    header += mask
    sock.sendall(bytes(header) + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))


def recv_text(sock, pending):
    while True:
        while len(pending[0]) < 2:
            pending[0] += sock.recv(65536)
        first, second = pending[0][0], pending[0][1]
        length = second & 0x7F
        offset = 2
        if length == 126:
            while len(pending[0]) < 4:
                pending[0] += sock.recv(65536)
            length = struct.unpack(">H", pending[0][2:4])[0]
            offset = 4
        elif length == 127:
            while len(pending[0]) < 10:
                pending[0] += sock.recv(65536)
            length = struct.unpack(">Q", pending[0][2:10])[0]
            offset = 10
        while len(pending[0]) < offset + length:
            pending[0] += sock.recv(65536)
        opcode = first & 0x0F
        body = pending[0][offset:offset + length]
        pending[0] = pending[0][offset + length:]
        if opcode == 0x8:
            raise SystemExit("devtools closed the socket")
        if opcode in (0x1, 0x2):
            return body


def evaluate(expression, serial):
    name = devtools_socket(serial)
    adb("-s", serial, "forward", "tcp:{0}".format(PORT), "localabstract:" + name)

    target = None
    for _ in range(20):
        try:
            with urllib.request.urlopen("http://127.0.0.1:{0}/json".format(PORT), timeout=3) as response:
                pages = json.load(response)
            for page in pages:
                if "app.reader" in page.get("url", ""):
                    target = page
                    break
            if target:
                break
        except Exception:
            pass
        time.sleep(0.5)
    if not target:
        raise SystemExit("no reader page exposed by the WebView")

    path = target["webSocketDebuggerUrl"].split("127.0.0.1")[-1]
    path = path[path.index("/"):]
    sock, rest = ws_connect(PORT, path)
    pending = [rest]

    payload = json.dumps({
        "id": 1,
        "method": "Runtime.evaluate",
        "params": {
            "expression": expression,
            "returnByValue": True,
            "awaitPromise": True,
            "userGesture": True,
        },
    }).encode()
    send_text(sock, payload)

    while True:
        message = json.loads(recv_text(sock, pending))
        if message.get("id") != 1:
            continue
        result = message.get("result", {})
        if "exceptionDetails" in result:
            details = result["exceptionDetails"]
            raise SystemExit("JS error: " + json.dumps(details.get("exception", details)))
        value = result.get("result", {}).get("value")
        return value


def main():
    args = sys.argv[1:]
    serial = os.environ.get("LV_SERIAL", "")
    if len(args) >= 2 and args[0] == "-s":
        serial = args[1]
        args = args[2:]
    expression = " ".join(args) if args else sys.stdin.read()
    value = evaluate(expression, serial or pick_device())
    print(json.dumps(value, indent=2) if isinstance(value, (dict, list)) else value)


if __name__ == "__main__":
    main()

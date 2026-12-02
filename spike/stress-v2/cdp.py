"""A Chrome DevTools Protocol client on the standard library alone.

The device tools (device/pi/isolate.py, soak.py) use the `websocket` module, which the MeLE's OS and a stock Mac do
not have. These runners use this instead, so they run on the device or from a Mac through `ssh -L 9222:127.0.0.1:9222`.

SF_CDP sets where DevTools listens: 127.0.0.1:9222 by default.
"""
import base64, json, os, socket, struct, urllib.request
from urllib.parse import urlsplit

CDP = os.environ.get("SF_CDP", "127.0.0.1:9222")


class Page:
    """The first page target whose URL contains `match` (any page when empty)."""

    def __init__(self, match="", timeout=30):
        targets = json.load(urllib.request.urlopen(f"http://{CDP}/json", timeout=10))
        page = next(t for t in targets if t["type"] == "page" and match in t["url"])
        u = urlsplit(page["webSocketDebuggerUrl"])
        # DevTools names its own host in the URL; through a tunnel that is the device's, so connect to CDP's.
        host, _, port = CDP.partition(":")
        self.sock = socket.create_connection((host, int(port)), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f"GET {u.path} HTTP/1.1\r\nHost: {CDP}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                           f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(1)
            if not chunk:
                raise ConnectionError("DevTools closed the connection during the handshake")
            head += chunk
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise ConnectionError(head.decode(errors="replace").split("\r\n")[0])
        self.n = 0
        self.events = []

    def _read(self, n):
        buf = b""
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("DevTools closed the connection")
            buf += chunk
        return buf

    def _send(self, text):
        data = text.encode()
        mask = os.urandom(4)
        n = len(data)
        head = struct.pack("!B", 0x81) + (struct.pack("!B", 0x80 | n) if n < 126 else
                                          struct.pack("!BH", 0x80 | 126, n) if n < 65536 else struct.pack("!BQ", 0x80 | 127, n))
        self.sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def _recv(self):
        message = b""
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._read(8))[0]
            payload = self._read(n)
            if b0 & 0x0F == 0x8:
                raise ConnectionError("DevTools closed the WebSocket")
            if b0 & 0x0F in (0x0, 0x1, 0x2):
                message += payload
                if b0 & 0x80:
                    return message.decode()

    def call(self, method, **params):
        self.n += 1
        self._send(json.dumps({"id": self.n, "method": method, "params": params}))
        while True:
            m = json.loads(self._recv())
            if "method" in m:
                self.events.append(m)
            elif m.get("id") == self.n:
                if "error" in m:
                    raise RuntimeError(f"{method}: {m['error'].get('message')}")
                return m.get("result", {})

    def ev(self, expression, wait=False):
        """The value of a page expression; `wait` awaits a promise."""
        r = self.call("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=wait)
        if "exceptionDetails" in r:
            raise RuntimeError(r["exceptionDetails"].get("exception", {}).get("description") or r["exceptionDetails"].get("text"))
        return r.get("result", {}).get("value")

    def drain(self):
        """The events DevTools sent since the last drain (Media.enable's, say), oldest first."""
        out, self.events = self.events, []
        return out

    def close(self):
        self.sock.close()

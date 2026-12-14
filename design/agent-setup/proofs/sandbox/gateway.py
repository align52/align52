#!/usr/bin/env python3
"""Injecting gateway: strips the caller's credential headers, adds the one it alone holds, forwards.

Env: UPSTREAM (http://host:port or https://host), SECRET, MODE (bearer | x-api-key),
     HELPER=1 enables GET /_helper/key (experiment D only).
A CONNECT request is never served: it is logged and refused (records hosts the CLI tries directly).
"""
import http.client, json, os, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

UP = urlsplit(os.environ["UPSTREAM"])
SECRET = os.environ["SECRET"]
MODE = os.environ.get("MODE", "bearer")
HELPER = os.environ.get("HELPER") == "1"
STRIP = {"authorization", "x-api-key", "host", "connection", "proxy-connection", "keep-alive",
         "transfer-encoding", "content-length"}
HOP = {"connection", "keep-alive", "transfer-encoding", "content-length"}


def log(**kw):
    kw["t"] = round(time.time(), 2)
    print(json.dumps(kw), flush=True)


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"  # replies are close-delimited, so streams relay untouched

    def log_message(self, *a):
        pass

    def do_CONNECT(self):
        log(event="connect-refused", target=self.path, ua=self.headers.get("User-Agent"))
        self.send_error(403, "not on the allow-list")

    def forward(self):
        if HELPER and self.command == "GET" and self.path == "/_helper/key":
            log(event="helper-key-served", peer=self.client_address[0])
            data = SECRET.encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n else None
        seen = {k.lower(): v for k, v in self.headers.items() if k.lower() in ("authorization", "x-api-key")}
        headers = {k: v for k, v in self.headers.items() if k.lower() not in STRIP}
        headers["Host"] = UP.netloc
        if MODE == "bearer":
            headers["Authorization"] = "Bearer " + SECRET
        else:
            headers["X-Api-Key"] = SECRET
        if body is not None:
            headers["Content-Length"] = str(len(body))
        cls = http.client.HTTPSConnection if UP.scheme == "https" else http.client.HTTPConnection
        try:
            conn = cls(UP.hostname, UP.port, timeout=60)
            conn.request(self.command, self.path, body=body, headers=headers)
            resp = conn.getresponse()
        except Exception as e:
            log(event="upstream-error", method=self.command, path=self.path, error=repr(e))
            self.send_error(502, "upstream unreachable")
            return
        log(event="forwarded", method=self.command, path=self.path, incoming_credential=seen,
            upstream=UP.netloc, status=resp.status, request_id=resp.getheader("request-id"))
        self.send_response(resp.status, resp.reason)
        for k, v in resp.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        self.end_headers()
        while True:
            chunk = resp.read1(65536)
            if not chunk:
                break
            self.wfile.write(chunk)
            self.wfile.flush()
        conn.close()

    do_GET = do_POST = do_PUT = do_HEAD = do_DELETE = do_PATCH = do_OPTIONS = forward


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(sys.argv[1]) if len(sys.argv) > 1 else 8080), H).serve_forever()

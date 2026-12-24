# SPDX-License-Identifier: MPL-2.0
"""Run ESP-IDF's ESP32-S3 QEMU target and read the actual UART framebuffer."""

import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
from threading import Lock
import time

ROOT = Path(__file__).parent
PORT = 4178
COMMANDS = {"home", "up", "down", "open", "back", "splash", "status", "reboot", "frame"}


class Console:
    def __init__(self, build):
        self.build = build
        self.process = subprocess.Popen(
            ["idf.py", "-B", str(build), "qemu", "--qemu-extra-args=-nic none"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        self.pending = b""
        self.lock = Lock()

    def close(self):
        if self.process.poll() is None:
            os.killpg(self.process.pid, signal.SIGTERM)
            try:
                self.process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                os.killpg(self.process.pid, signal.SIGKILL)
                self.process.wait()

    def until(self, marker, timeout=15):
        deadline = time.monotonic() + timeout
        lines = []
        while True:
            while b"\n" not in self.pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([self.process.stdout], [], [], remaining)[0]:
                    raise TimeoutError(f"UART did not reach {marker!r}. Last lines: {lines[-3:]}")
                data = os.read(self.process.stdout.fileno(), 8192)
                if not data:
                    raise RuntimeError(f"Emulator stopped before {marker!r}: {lines[-5:]}")
                self.pending += data
            raw, self.pending = self.pending.split(b"\n", 1)
            line = raw.rstrip(b"\r").decode("utf-8", errors="replace")
            if not re.fullmatch("[0-9a-f]{60}", line):
                print(line, flush=True)
            if "Guru Meditation" in line or "System degraded." in line:
                raise RuntimeError(line)
            if line == marker:
                return lines
            lines.append(line)

    def send(self, command):
        self.process.stdin.write((command + "\n").encode())
        self.process.stdin.flush()

    def boot(self):
        lines = self.until("System ready.", timeout=300)
        build = hashlib.sha256((self.build / "tasc.elf").read_bytes()).hexdigest()[:8]
        required = {"tasc.", "Target: esp32s3", "Storage: ready", "Home", "Build: " + build}
        missing = required.difference(lines)
        if missing or not any(re.fullmatch(r"Heap free: [1-9]\d* bytes", line) for line in lines):
            raise RuntimeError(f"Invalid boot report. Check heap and missing markers: {missing}")
        self.banner = lines[lines.index("Build: " + build):] + ["System ready."]
        return self.banner

    def snapshot(self, command):
        if command not in COMMANDS:
            raise ValueError("Invalid input")
        with self.lock:
            if command != "frame":
                self.send(command)
            if command == "reboot":
                self.boot()
            self.send("frame")
            log = self.until("FRAME 240 320")
            rows = self.until("END FRAME")
            if len(rows) != 320 or any(not re.fullmatch("[0-9a-f]{60}", row) for row in rows):
                raise ValueError("Invalid 240 x 320 monochrome frame")
            return {"boot": self.banner, "output": log, "pixels": "".join(rows)}


def smoke(console):
    frames = set()
    for command, expected in [
        ("home", "> Status"), ("down", "> About"), ("open", "About"),
        ("back", "Home"), ("up", "> Status"), ("status", "Storage: ready"),
        ("splash", "tasc."), ("home", "Home"),
    ]:
        result = console.snapshot(command)
        if expected not in result["output"]:
            raise RuntimeError(f"Unexpected response to {command}: {result['output']}")
        pixels = result["pixels"]
        if len(set(pixels)) == 1:
            raise RuntimeError("Empty frame")
        frames.add(pixels)
    if len(frames) < 5:
        raise RuntimeError("Expected distinct screens and focus states")
    if "Home" not in console.snapshot("reboot")["boot"]:
        raise RuntimeError("Reboot did not reach Home")
    print("PASS: matching ELF, boot, NVS, heap, serial input, five screen states and reboot")


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, content_type, data):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        assets = {"/": ("index.html", "text/html"), "/screen.js": ("screen.js", "text/javascript"),
                  "/wordmark.svg": (ROOT.parent.parent / "simulator/wordmark.svg", "image/svg+xml"),
                  "/screen.css": ("screen.css", "text/css")}
        if self.path not in assets:
            return self.send_error(404)
        name, mime = assets[self.path]
        self.respond(200, mime + "; charset=utf-8", (ROOT / name).read_bytes())

    def do_POST(self):
        # Limit the private serial console to commands from this local page.
        host = self.headers.get("Host")
        if (host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}")
                or self.headers.get("Origin") != f"http://{host}"
                or self.headers.get("X-Tasc-Console") != "1"):
            return self.send_error(403)
        if not self.path.startswith("/input/") or self.path[7:] not in COMMANDS:
            return self.send_error(400)
        try:
            state = self.server.console.snapshot(self.path[7:])
        except (OSError, ValueError, RuntimeError) as error:
            print(error, flush=True)
            return self.send_error(503, "No valid frame received from QEMU")
        self.respond(200, "application/json", json.dumps(state).encode())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["smoke", "serve"])
    args = parser.parse_args()
    # The long-running screen must never hold the CLI's virtual flash open.
    console = Console(Path("build/screen" if args.mode == "serve" else "build"))

    def stop(*_):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, stop)
    try:
        console.boot()
        if args.mode == "smoke":
            smoke(console)
        else:
            with ThreadingHTTPServer(("0.0.0.0", PORT), Handler) as server:
                server.console = console
                print(f"Tasc firmware screen at http://127.0.0.1:{PORT}", flush=True)
                server.serve_forever()
    finally:
        console.close()


if __name__ == "__main__":
    main()

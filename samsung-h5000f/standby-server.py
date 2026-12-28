#!/usr/bin/env python3
"""
Free My TV — Servidor Local de Standby, Wallpaper e Configurações (H5000F v2.6)
- Upload binário sem perda de qualidade (fotos, GIFs, vídeos MP4/WebM)
- Personalização completa do Wallpaper da Área de Trabalho (fixar mídia ou slideshow, véu claro/escuro, blur, ajuste, intervalo)
- Personalização completa do Relógio (fonte, fundo, cores livres, contorno, brilho/sombra, opacidade, segundos)
- Backup automático das preferências da TV para nunca perder configurações ao fechar ou atualizar
"""
import array
import atexit
import base64
import ctypes
import hashlib
import ipaddress
import json
import mimetypes
import os
import pathlib
import queue
import re
import secrets
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

PORT = int(os.environ.get("FMTV_PORT", "8765"))
ROOT = pathlib.Path(__file__).resolve().parent
PHOTOS_DIR = ROOT / "standby-photos"
INDEX_FILE = PHOTOS_DIR / "index.json"
SECRETS_FILE = PHOTOS_DIR / ".secrets.json"
AUDIO_EXE = ROOT / "tools" / "spotify-audio.exe"
LIBRESPOT_DIR = ROOT / "tools" / "go-librespot"
LIBRESPOT_EXE = LIBRESPOT_DIR / "go-librespot.exe"
LIBRESPOT_DATA = LIBRESPOT_DIR / "data"
LIBRESPOT_PORT = 3678
LIBRESPOT_ZC_PORT = 54025
LIBRESPOT_PA_PORT = 4713
MAX_JSON_BODY = 256 * 1024
MAX_TVPREFS_BYTES = 64 * 1024
SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")

ALLOWED_EXT = {
    ".jpg": ("image/jpeg", "image"),
    ".jpeg": ("image/jpeg", "image"),
    ".png": ("image/png", "image"),
    ".webp": ("image/webp", "image"),
    ".gif": ("image/gif", "gif"),
    ".mp4": ("video/mp4", "video"),
    ".webm": ("video/webm", "video"),
    ".m4v": ("video/mp4", "video"),
}
MIME_TO_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
}
MAX_RAW_UPLOAD = 85 * 1024 * 1024

LOCK = threading.Lock()
POWER_LOCK = threading.Lock()
LAST_POWER_AT = -100.0

def power_off_paired_tv(*, manual=False):
    """KEY_POWER alternates power. Send it only to this paired, awake set."""
    global LAST_POWER_AT
    with POWER_LOCK:
        if time.monotonic() - LAST_POWER_AT < 12:
            return {"ok": False, "message": "Comando recente. Aguarde alguns segundos."}
        with LOCK:
            st = load_state()
            tv_ip = st.get("tvIp") or "192.168.0.13"
            tok = st.get("tvToken") or ""
        if not tok:
            return {"ok": False, "message": "Use Parear TV nas configurações e aceite o aviso na Samsung."}
        if not is_private_lan_ip(tv_ip):
            return {"ok": False, "message": "Confira o endereço local da TV."}
        try:
            with urllib.request.urlopen("http://"+tv_ip+":8001/api/v2/",timeout=2.5) as response:
                device = json.load(response).get("device", {})
            if str(device.get("PowerState", "")).lower() != "on" or device.get("modelName") != "UN32H5000FGXZD":
                return {"ok":False, "message":"A TV já está desligada ou o modelo não corresponde. Nenhum comando enviado."}
        except (OSError, ValueError, TypeError, AttributeError):
            return {"ok": False, "message":"A TV está desligada ou não respondeu. Nenhum comando enviado."}
        if not manual and get_spotify_state(force=True).get("playing"):
            return {"ok": False, "message": "Spotify em reprodução."}
        LAST_POWER_AT = time.monotonic()
        res = samsung_tv_remote(tv_ip, token=tok, key_code="KEY_POWER", timeout=6)
        if res.get("ok") and res.get("token") and res["token"] != tok:
            with LOCK:
                st = load_state()
                st["tvToken"] = res["token"]
                save_state(st)
        return {"ok":bool(res.get("ok"))}
DEFAULT_SETTINGS = {
    "homeMode": "standby",         # standby | picks | both
    "wallpaperPin": "",            # "" = slideshow all | "<photo_id>" = fixed wallpaper
    "wallpaperFit": "cover",       # cover | contain
    "wallpaperVeil": 40,           # 0 | 20 | 40 | 60 | 75 (darkens in dark theme, lightens in light theme)
    "wallpaperBlur": 0,            # 0 | 4 | 10 | 20 px
    "wallpaperIntervalSec": 30,    # 15 | 30 | 60 | 300 | 900
    "mode": "custom",
    "intervalSec": 15,
    "mediaDurationSec": 180,
    "idleMin": 3,
    "ecoMin": 10,
    "powerOffMin": 20,
    "saverBrightness": 100,
    "spotifyTvAudio": True,
    "spotifyDeviceName": "TV Samsung",
    "fitMode": "contain",
    "showClock": True,
    "clockStyle": "glass",
    "clockFont": "modern",
    "clockBold": False,
    "clockSize": "medium",
    "clockPos": "bl",
    "clockColor": "#FFFFFF",
    "clockStroke": 0,
    "clockStrokeColor": "#000000",
    "clockShadow": "soft",
    "clockOpacity": 100,
    "clockSeconds": False,
    "clockDate": True,
    "clockDateSize": "medium",     # small | medium | large | xlarge
    "clockDateWeight": 700,        # 300 | 500 | 600 | 700 | 800
    # Independent Home / Desktop Clock settings (or followStandby=True to mirror Standby clock!)
    "hcFollowStandby": False,
    "hcShow": True,
    "hcStyle": "none",             # none | glass | dark | outline | pill | neon
    "hcFont": "modern",            # modern | thin | serif | mono | bold | round
    "hcBold": False,
    "hcSize": "medium",            # xxs | xs | small | medium | ml | large | xlarge | xxl
    "hcPos": "ml",                 # tl | tc | ml | center | mr | bl | br
    "hcColor": "auto",             # "auto" (follows day/night theme) or "#RRGGBB"
    "hcStroke": 0,                 # 0 | 1 | 2 | 4 | 6
    "hcStrokeColor": "#000000",
    "hcShadow": "soft",            # none | soft | strong | glow
    "hcOpacity": 100,              # 100 | 85 | 70 | 50
    "hcSeconds": False,
    "hcDate": True,
    "hcDateSize": "medium",        # small | medium | large | xlarge
    "hcDateWeight": 700,           # 300 | 500 | 600 | 700 | 800
}

LEGACY_COLORS = {
    "white": "#FFFFFF",
    "warm": "#FFE08A",
    "ice": "#9FD8FF",
    "mint": "#7CF5C8",
}


def normalize_hex(val, fallback):
    if not isinstance(val, str):
        return fallback
    v = val.strip()
    if v.lower() in LEGACY_COLORS:
        return LEGACY_COLORS[v.lower()]
    if re.fullmatch(r"#[0-9a-fA-F]{6}", v):
        return v.upper()
    return fallback


def detect_lan_ip():
    for target in (("192.168.0.13", 8001), ("8.8.8.8", 80)):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(target)
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
        except OSError:
            pass
        finally:
            s.close()
    return "192.168.0.26"


def media_kind_for(mime, filename):
    ext = pathlib.Path(filename or "").suffix.lower()
    if ext in ALLOWED_EXT:
        return ALLOWED_EXT[ext][1]
    if str(mime).startswith("video/"):
        return "video"
    if mime == "image/gif":
        return "gif"
    return "image"


def probe_image_dims(fp):
    """Read exact pixel dimensions (width, height) directly from image headers without modifying the file."""
    try:
        b = fp.read_bytes()
        if len(b) < 24:
            return (0, 0)
        if b[:8] == b"\x89PNG\r\n\x1a\n":
            w, h = struct.unpack(">II", b[16:24])
            return (int(w), int(h))
        if b[:6] in (b"GIF87a", b"GIF89a"):
            w, h = struct.unpack("<HH", b[6:10])
            return (int(w), int(h))
        if b[:2] == b"\xff\xd8":
            i = 2
            while i < len(b) - 9:
                if b[i] != 0xFF:
                    break
                while i < len(b) and b[i] == 0xFF:
                    i += 1
                if i >= len(b):
                    break
                m = b[i]
                i += 1
                if m in (0xD8, 0xD9, 0x01) or (0xD0 <= m <= 0xD7):
                    continue
                if i + 2 > len(b):
                    break
                ln = struct.unpack(">H", b[i:i + 2])[0]
                if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", b[i + 3:i + 7])
                    return (int(w), int(h))
                i += ln
        if b[:4] == b"RIFF" and b[8:12] == b"WEBP":
            chunk = b[12:16]
            if chunk == b"VP8X" and len(b) >= 30:
                w = 1 + int.from_bytes(b[24:27], "little")
                h = 1 + int.from_bytes(b[27:30], "little")
                return (w, h)
            if chunk == b"VP8 " and len(b) >= 30:
                w, h = struct.unpack("<HH", b[26:30])
                return (w & 0x3FFF, h & 0x3FFF)
            if chunk == b"VP8L" and len(b) >= 25:
                bits = struct.unpack("<I", b[21:25])[0]
                return ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
    except Exception:
        pass
    return (0, 0)


def load_state():
    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    state = {
        "version": 1,
        "photos": [],
        "settings": dict(DEFAULT_SETTINGS),
        "tvPrefs": {},
        "tvIp": "192.168.0.13",
        "tvToken": "",
        "triggerStandbyAt": 0,
    }
    if INDEX_FILE.exists():
        try:
            raw = json.loads(INDEX_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                state["version"] = int(raw.get("version", 1))
                state["photos"] = raw.get("photos", []) if isinstance(raw.get("photos"), list) else []
                s = raw.get("settings", {})
                if isinstance(s, dict):
                    merged = dict(DEFAULT_SETTINGS)
                    merged.update(s)
                    merged["clockColor"] = normalize_hex(merged.get("clockColor"), "#FFFFFF")
                    merged["clockStrokeColor"] = normalize_hex(merged.get("clockStrokeColor"), "#000000")
                    hc_col = merged.get("hcColor")
                    merged["hcColor"] = "auto" if hc_col == "auto" else normalize_hex(hc_col, "auto")
                    merged["hcStrokeColor"] = normalize_hex(merged.get("hcStrokeColor"), "#000000")
                    state["settings"] = merged
                if isinstance(raw.get("tvPrefs"), dict):
                    state["tvPrefs"] = raw["tvPrefs"]
                if isinstance(raw.get("tvIp"), str) and raw.get("tvIp").strip():
                    state["tvIp"] = raw["tvIp"].strip()
                if isinstance(raw.get("tvToken"), str):
                    state["tvToken"] = raw["tvToken"].strip()
                state["triggerStandbyAt"] = int(raw.get("triggerStandbyAt", 0))
        except Exception:
            pass

    changed = False
    kept = []
    known_files = set()
    for p in state["photos"]:
        fn = p.get("filename", "")
        fp = PHOTOS_DIR / fn
        if fn and fp.is_file() and fp.parent == PHOTOS_DIR:
            if "kind" not in p:
                p["kind"] = media_kind_for(p.get("mime"), fn)
                changed = True
            kept.append(p)
            known_files.add(fn)
        else:
            changed = True
    state["photos"] = kept

    # Clear wallpaperPin if that photo was deleted
    pin = state["settings"].get("wallpaperPin") or ""
    if pin and not any(p["id"] == pin for p in state["photos"]):
        state["settings"]["wallpaperPin"] = ""
        changed = True

    for fp in sorted(PHOTOS_DIR.iterdir(), key=lambda x: x.stat().st_mtime):
        if not fp.is_file():
            continue
        ext = fp.suffix.lower()
        if ext not in ALLOWED_EXT or fp.name in known_files:
            continue
        pid = re.sub(r"[^a-zA-Z0-9_-]", "", fp.stem)[:24] or uuid.uuid4().hex[:12]
        if any(p["id"] == pid for p in state["photos"]):
            pid = uuid.uuid4().hex[:12]
        mime, kind = ALLOWED_EXT[ext]
        state["photos"].append({
            "id": pid,
            "name": fp.stem[:60],
            "filename": fp.name,
            "mime": mime,
            "kind": kind,
            "size": fp.stat().st_size,
            "addedAt": int(fp.stat().st_mtime * 1000),
        })
        known_files.add(fp.name)
        changed = True

    if changed:
        state["version"] = int(state["version"]) + 1
        save_state(state)
    return state


def save_state(state):
    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = INDEX_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(INDEX_FILE)


def is_private_lan_ip(ip_str):
    try:
        addr = ipaddress.ip_address(str(ip_str or "").strip())
        return bool(addr.is_private or addr.is_loopback)
    except ValueError:
        return False


def load_secrets():
    if SECRETS_FILE.exists():
        try:
            d = json.loads(SECRETS_FILE.read_text(encoding="utf-8"))
            if isinstance(d, dict):
                return d
        except Exception:
            pass
    return {}


def save_secrets(sec):
    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = SECRETS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(sec, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(SECRETS_FILE)


# MARK: - Dedicated Silent PulseAudio TCP Sink + Spotify Connect Speaker (TV-Only Audio, ZERO PC Sound!)
SPOTIFY_LOCK = threading.Lock()
LIBRESPOT_PROC = None
LIBRESPOT_LOG_FH = None
DNSSD_PROC = None
SPEAKER_ENABLED = False
LIBRESPOT_AUTH_MODE = "zeroconf"  # zeroconf | device_auth


class PulseAudioTcpSink:
    """
    Pure-Python PulseAudio Native TCP Server (protocol v15) on 127.0.0.1.
    Receives raw 44.1 kHz stereo float32 PCM directly from go-librespot over localhost TCP
    and streams 16-bit stereo PCM exclusively to the Samsung TV (/api/spotify/audio.wav).
    go-librespot NEVER opens Windows/PC speakers, so ZERO sound ever plays on the PC!
    """

    SAMPLE_RATE = 44100
    CHANNELS = 2
    CHUNK_MS = 40
    # 44100 * 0.040 = 1764 stereo frames -> 1764 * 2 * 4 = 14112 float32 bytes -> 7056 int16 bytes
    REQ_BYTES = 14112
    SILENCE_PCM16 = bytes(7056)

    def __init__(self, port=LIBRESPOT_PA_PORT):
        self.port = port
        self._lock = threading.Lock()
        self._sock = None
        self._running = False
        self._volume = 1.0
        self._subs = set()
        self._active_streams = 0

    def is_active(self):
        with self._lock:
            return self._active_streams > 0

    def _set_stream_active(self, st_dict, active):
        prev = bool(st_dict.get("active"))
        if prev == bool(active):
            return
        st_dict["active"] = bool(active)
        with self._lock:
            self._active_streams = max(0, self._active_streams + (1 if active else -1))

    def ensure_started(self):
        with self._lock:
            if self._running and self._sock is not None:
                return self.port
            s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", self.port))
            except OSError:
                s.bind(("127.0.0.1", 0))
                self.port = s.getsockname()[1]
            s.listen(4)
            self._sock = s
            self._running = True
            threading.Thread(target=self._accept_loop, args=(s,), name="PulseSinkAccept", daemon=True).start()
            return self.port

    def stop(self):
        with self._lock:
            self._running = False
            s = self._sock
            self._sock = None
        if s:
            try:
                s.close()
            except Exception:
                pass
        self.flush_subscribers()

    def subscribe(self):
        q = queue.Queue(maxsize=24)
        with self._lock:
            self._subs.add(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            self._subs.discard(q)

    def flush_subscribers(self):
        with self._lock:
            subs = list(self._subs)
        for q in subs:
            while True:
                try:
                    q.get_nowait()
                except queue.Empty:
                    break

    def _broadcast_float32(self, raw_f32):
        usable = (len(raw_f32) // 4) * 4
        if usable <= 0:
            return
        with self._lock:
            subs = list(self._subs)
            vol = self._volume
        if not subs:
            return
        floats = array.array("f")
        floats.frombytes(raw_f32[:usable])
        gain = vol * 32767.0
        pcm16 = array.array(
            "h",
            (32767 if v >= 32767.0 else (-32768 if v <= -32768.0 else int(v)) for v in (s * gain for s in floats)),
        )
        pcm_bytes = pcm16.tobytes()
        for q in subs:
            if q.full():
                try:
                    q.get_nowait()
                except queue.Empty:
                    pass
            try:
                q.put_nowait(pcm_bytes)
            except queue.Full:
                pass

    def _accept_loop(self, srv_sock):
        while self._running:
            try:
                conn, _addr = srv_sock.accept()
            except OSError:
                break
            try:
                conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass
            threading.Thread(target=self._handle_client, args=(conn,), name="PulseSinkClient", daemon=True).start()

    @staticmethod
    def _recv_exact(conn, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = conn.recv(n - len(buf))
            if not chunk:
                return None
            buf.extend(chunk)
        return bytes(buf)

    def _handle_client(self, conn):
        send_lock = threading.Lock()
        state = {"active": False, "closed": False}

        def send_pkt(channel, payload):
            hdr = struct.pack(">IIQI", len(payload), channel, 0, 0)
            with send_lock:
                conn.sendall(hdr + payload)

        def send_reply(tag, body=b""):
            send_pkt(0xFFFFFFFF, b"L" + struct.pack(">I", 2) + b"L" + struct.pack(">I", tag) + body)

        def send_started(stream_idx=0):
            send_pkt(0xFFFFFFFF, b"L" + struct.pack(">I", 86) + b"L" + struct.pack(">I", 0xFFFFFFFF) + b"L" + struct.pack(">I", stream_idx))

        def send_request(stream_idx=0, nbytes=self.REQ_BYTES):
            send_pkt(
                0xFFFFFFFF,
                b"L" + struct.pack(">I", 61) + b"L" + struct.pack(">I", 0xFFFFFFFF)
                + b"L" + struct.pack(">I", stream_idx) + b"L" + struct.pack(">I", nbytes),
            )

        def pacer():
            step = self.CHUNK_MS / 1000.0
            next_t = time.monotonic() + step
            while not state["closed"] and self._running:
                now = time.monotonic()
                if now < next_t:
                    time.sleep(min(0.02, next_t - now))
                    continue
                if now - next_t > 0.25:
                    next_t = now + step
                else:
                    next_t += step
                if state["active"]:
                    try:
                        send_request(0, self.REQ_BYTES)
                    except OSError:
                        break

        threading.Thread(target=pacer, name="PulseSinkPacer", daemon=True).start()
        try:
            while self._running:
                hdr = self._recv_exact(conn, 20)
                if not hdr:
                    break
                length, ch, _offset, _flags = struct.unpack(">IIQI", hdr)
                data = self._recv_exact(conn, length) if length else b""
                if data is None:
                    break
                if ch != 0xFFFFFFFF:
                    self._broadcast_float32(data)
                    continue
                if len(data) < 10:
                    continue
                op = struct.unpack(">I", data[1:5])[0]
                tag = struct.unpack(">I", data[6:10])[0]

                if op == 8:  # OpAuth -> negotiate v15
                    send_reply(tag, b"L" + struct.pack(">I", 15))
                elif op == 9:  # OpSetClientName
                    send_reply(tag, b"L" + struct.pack(">I", 1))
                elif op == 10:  # OpLookupSink
                    send_reply(tag, b"L" + struct.pack(">I", 0))
                elif op == 20:  # OpGetServerInfo (v15)
                    body = (
                        b"t" + b"pulseaudio\x00"
                        + b"t" + b"15.0\x00"
                        + b"t" + b"fmtv\x00"
                        + b"t" + b"localhost\x00"
                        + b"a" + struct.pack(">BBI", 5, 2, self.SAMPLE_RATE)
                        + b"t" + b"fmtv_tv_speaker\x00"
                        + b"t" + b"fmtv_tv_speaker.monitor\x00"
                        + b"L" + struct.pack(">I", 1)
                        + b"m" + bytes([2, 1, 2])
                    )
                    send_reply(tag, body)
                elif op in (21, 22):  # OpGetSinkInfo / OpGetSinkInfoList (v15)
                    body = (
                        b"L" + struct.pack(">I", 0)
                        + b"t" + b"fmtv_tv_speaker\x00"
                        + b"t" + b"TV Samsung Speaker\x00"
                        + b"a" + struct.pack(">BBI", 5, 2, self.SAMPLE_RATE)
                        + b"m" + bytes([2, 1, 2])
                        + b"L" + struct.pack(">I", 0)
                        + b"v" + bytes([2]) + struct.pack(">II", 0x10000, 0x10000)
                        + b"0"
                        + b"L" + struct.pack(">I", 0)
                        + b"t" + b"fmtv_tv_speaker.monitor\x00"
                        + b"U" + struct.pack(">Q", 20000)
                        + b"t" + b"fmtv\x00"
                        + b"L" + struct.pack(">I", 0)
                        + b"P" + b"N"
                        + b"U" + struct.pack(">Q", 20000)
                        + b"V" + struct.pack(">I", 0x10000)
                        + b"L" + struct.pack(">I", 0)
                        + b"L" + struct.pack(">I", 65537)
                        + b"L" + struct.pack(">I", 0xFFFFFFFF)
                    )
                    send_reply(tag, body)
                elif op == 35:  # OpSubscribe
                    send_reply(tag)
                elif op == 3:  # OpCreatePlaybackStream (v15)
                    self._set_stream_active(state, False)
                    body = (
                        b"L" + struct.pack(">I", 0)
                        + b"L" + struct.pack(">I", 0)
                        + b"L" + struct.pack(">I", self.REQ_BYTES * 2)
                        + b"L" + struct.pack(">I", self.REQ_BYTES * 8)
                        + b"L" + struct.pack(">I", self.REQ_BYTES * 4)
                        + b"L" + struct.pack(">I", 0)
                        + b"L" + struct.pack(">I", self.REQ_BYTES)
                        + b"a" + struct.pack(">BBI", 5, 2, self.SAMPLE_RATE)
                        + b"m" + bytes([2, 1, 2])
                        + b"L" + struct.pack(">I", 0)
                        + b"t" + b"fmtv_tv_speaker\x00"
                        + b"0"
                        + b"U" + struct.pack(">Q", 20000)
                    )
                    send_reply(tag, body)
                elif op == 29:  # OpGetSinkInputInfo (v15)
                    with self._lock:
                        v32 = max(0, min(0x10000, int(round(self._volume * 0x10000))))
                    body = (
                        b"L" + struct.pack(">I", 0)
                        + b"t" + b"Spotify\x00"
                        + b"L" + struct.pack(">I", 0)
                        + b"L" + struct.pack(">I", 1)
                        + b"L" + struct.pack(">I", 0)
                        + b"a" + struct.pack(">BBI", 5, 2, self.SAMPLE_RATE)
                        + b"m" + bytes([2, 1, 2])
                        + b"v" + bytes([2]) + struct.pack(">II", v32, v32)
                        + b"U" + struct.pack(">Q", 20000)
                        + b"U" + struct.pack(">Q", 20000)
                        + b"t" + b"copy\x00"
                        + b"t" + b"fmtv\x00"
                        + b"0"
                        + b"P" + b"N"
                    )
                    send_reply(tag, body)
                elif op == 37:  # OpSetSinkInputVolume
                    if len(data) >= 17 and data[15:16] == b"v":
                        cnt = data[16]
                        if cnt > 0 and len(data) >= 17 + 4 * cnt:
                            vols = [struct.unpack(">I", data[17 + 4 * i : 21 + 4 * i])[0] for i in range(cnt)]
                            avg = sum(vols) / float(cnt)
                            with self._lock:
                                self._volume = max(0.0, min(1.0, avg / 65536.0))
                    send_reply(tag)
                elif op == 41:  # OpCorkPlaybackStream
                    corked = len(data) >= 16 and data[15:16] == b"1"
                    send_reply(tag)
                    if corked:
                        self._set_stream_active(state, False)
                        self.flush_subscribers()
                    else:
                        self._set_stream_active(state, True)
                        send_started(0)
                elif op == 42:  # OpFlushPlaybackStream
                    self._set_stream_active(state, False)
                    self.flush_subscribers()
                    send_reply(tag)
                elif op == 4:  # OpDeletePlaybackStream
                    self._set_stream_active(state, False)
                    self.flush_subscribers()
                    send_reply(tag)
                else:
                    send_reply(tag)
        except OSError:
            pass
        finally:
            state["closed"] = True
            self._set_stream_active(state, False)
            try:
                conn.close()
            except Exception:
                pass


PULSE_SINK = PulseAudioTcpSink(LIBRESPOT_PA_PORT)


def close_tv_native_spotify():
    """Close Samsung's built-in Spotify TV app if running so it never hijacks speaker mode."""
    with LOCK:
        st = load_state()
    tv_ip = st.get("tvIp") or "192.168.0.13"
    if not is_private_lan_ip(tv_ip):
        return
    for app_id in ("3201606009684", "rJeHak5zRg.Spotify"):
        try:
            req = urllib.request.Request(f"http://{tv_ip}:8001/api/v2/applications/{app_id}", method="DELETE")
            with urllib.request.urlopen(req, timeout=1.5):
                pass
        except Exception:
            pass


def _sanitize_speaker_name(name):
    clean = re.sub(r"[^A-Za-z0-9À-ÿ _().-]", "", str(name or "")).strip()[:32]
    return clean or "TV Samsung"


def _write_librespot_config(device_name, auth_mode="zeroconf", pa_port=LIBRESPOT_PA_PORT):
    LIBRESPOT_DATA.mkdir(parents=True, exist_ok=True)
    safe_name = _sanitize_speaker_name(device_name).replace("'", "")
    if auth_mode == "device_auth":
        cred_block = "credentials:\n  type: device_auth\n"
    else:
        cred_block = "credentials:\n  type: zeroconf\n  zeroconf:\n    persist_credentials: true\n"
    cfg = (
        f"device_name: '{safe_name}'\n"
        f"device_type: speaker\n"
        f"audio_backend: pulseaudio\n"
        f"audio_backend_runtime_socket: 'tcp:127.0.0.1:{pa_port}'\n"
        f"bitrate: 320\n"
        f"zeroconf_enabled: true\n"
        f"zeroconf_port: {LIBRESPOT_ZC_PORT}\n"
        f"zeroconf_backend: builtin\n"
        f"{cred_block}"
        f"server:\n"
        f"  enabled: true\n"
        f"  address: 127.0.0.1\n"
        f"  port: {LIBRESPOT_PORT}\n"
        f"  image_size: large\n"
    )
    (LIBRESPOT_DATA / "config.yml").write_text(cfg, encoding="utf-8")


def _stop_dnssd_unlocked():
    global DNSSD_PROC
    proc = DNSSD_PROC
    DNSSD_PROC = None
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def _start_dnssd_unlocked(device_name):
    """Advertise _spotify-connect._tcp via Windows Bonjour (dns-sd.exe) so phones on Wi-Fi immediately discover the speaker."""
    global DNSSD_PROC
    _stop_dnssd_unlocked()
    dnssd = shutil.which("dns-sd.exe") or shutil.which("dns-sd")
    if not dnssd:
        return None
    safe_name = _sanitize_speaker_name(device_name)
    try:
        si = None
        if os.name == "nt":
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = 0
        DNSSD_PROC = subprocess.Popen(
            [dnssd, "-R", safe_name, "_spotify-connect._tcp", "local", str(LIBRESPOT_ZC_PORT), "VERSION=1.0", "CPath=/", "Stack=SP"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            startupinfo=si,
        )
        return DNSSD_PROC
    except Exception:
        DNSSD_PROC = None
        return None


def _kill_stray_librespot():
    if os.name != "nt":
        return
    try:
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 0
        subprocess.run(
            ["taskkill", "/F", "/IM", "go-librespot.exe"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            startupinfo=si,
            timeout=5,
            check=False,
        )
    except Exception:
        pass


def stop_librespot():
    global LIBRESPOT_PROC, LIBRESPOT_LOG_FH
    with SPOTIFY_LOCK:
        _stop_dnssd_unlocked()
        proc = LIBRESPOT_PROC
        LIBRESPOT_PROC = None
        log_fh = LIBRESPOT_LOG_FH
        LIBRESPOT_LOG_FH = None
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    _kill_stray_librespot()
    if log_fh:
        try:
            log_fh.close()
        except Exception:
            pass


def _cleanup_on_exit():
    stop_librespot()
    PULSE_SINK.stop()


atexit.register(_cleanup_on_exit)


def ensure_librespot(force_restart=False, auth_mode=None):
    global LIBRESPOT_PROC, LIBRESPOT_LOG_FH, LIBRESPOT_AUTH_MODE
    if not LIBRESPOT_EXE.is_file():
        return None
    if auth_mode in ("zeroconf", "device_auth"):
        LIBRESPOT_AUTH_MODE = auth_mode
    with LOCK:
        st = load_state()
        dev_name = _sanitize_speaker_name(st["settings"].get("spotifyDeviceName", "TV Samsung"))
    if force_restart:
        stop_librespot()
    with SPOTIFY_LOCK:
        if LIBRESPOT_PROC is not None and LIBRESPOT_PROC.poll() is None:
            if DNSSD_PROC is None or DNSSD_PROC.poll() is not None:
                _start_dnssd_unlocked(dev_name)
            return LIBRESPOT_PROC
        # Clean stale lockfile if previous instance crashed
        lf = LIBRESPOT_DATA / "lockfile"
        try:
            lf.unlink(missing_ok=True)
        except OSError:
            pass
        pa_port = PULSE_SINK.ensure_started()
        _write_librespot_config(dev_name, LIBRESPOT_AUTH_MODE, pa_port=pa_port)
        try:
            si = None
            if os.name == "nt":
                si = subprocess.STARTUPINFO()
                si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                si.wShowWindow = 0
            log_path = LIBRESPOT_DATA / "go-librespot.log"
            LIBRESPOT_LOG_FH = open(log_path, "wb")
            pa_env = os.environ.copy()
            pa_env["PULSE_SERVER"] = f"tcp:127.0.0.1:{pa_port}"
            LIBRESPOT_PROC = subprocess.Popen(
                [str(LIBRESPOT_EXE), "--config_dir", str(LIBRESPOT_DATA)],
                cwd=str(LIBRESPOT_DIR),
                env=pa_env,
                stdout=LIBRESPOT_LOG_FH,
                stderr=subprocess.STDOUT,
                startupinfo=si,
            )
            _start_dnssd_unlocked(dev_name)
            return LIBRESPOT_PROC
        except Exception:
            LIBRESPOT_PROC = None
            return None


def get_librespot_pid():
    if not SPEAKER_ENABLED:
        return 0
    proc = ensure_librespot(force_restart=False)
    if proc and proc.poll() is None:
        return int(proc.pid)
    return 0


def set_speaker_power(on):
    global SPEAKER_ENABLED
    if on:
        SPEAKER_ENABLED = True
        PULSE_SINK.ensure_started()
        threading.Thread(target=close_tv_native_spotify, daemon=True).start()
        proc = ensure_librespot(force_restart=False)
        if not proc:
            return False
        deadline = time.time() + 3.0
        while time.time() < deadline:
            c, _ = _librespot_req("GET", "/", timeout=1)
            if c == 200:
                return True
            time.sleep(0.15)
        return proc.poll() is None
    else:
        SPEAKER_ENABLED = False
        try:
            _librespot_req("POST", "/player/stop", timeout=1)
        except Exception:
            pass
        stop_librespot()
        PULSE_SINK.flush_subscribers()
        return True


def _librespot_req(method, endpoint, body_obj=None, timeout=3):
    url = f"http://127.0.0.1:{LIBRESPOT_PORT}{endpoint}"
    data = json.dumps(body_obj).encode("utf-8") if body_obj is not None else (b"" if method == "POST" else None)
    headers = {"Content-Type": "application/json"} if body_obj is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "ignore")
            return (resp.status, json.loads(raw) if raw.strip() else {})
    except urllib.error.HTTPError as exc:
        return (exc.code, None)
    except Exception:
        return (0, None)


def get_spotify_state(force=False):
    if SPEAKER_ENABLED:
        ensure_librespot(force_restart=False)
    with LOCK:
        st = load_state()
    dev_name = _sanitize_speaker_name(st["settings"].get("spotifyDeviceName", "TV Samsung"))
    tv_audio = bool(st["settings"].get("spotifyTvAudio", True))
    out = {
        "speakerOn": bool(SPEAKER_ENABLED),
        "ready": False,
        "active": False,
        "connected": False,
        "userName": "",
        "deviceName": dev_name,
        "playing": False,
        "paused": False,
        "stopped": True,
        "title": "",
        "artist": "",
        "album": "",
        "coverUrl": "",
        "progressMs": 0,
        "durationMs": 0,
        "pairUrl": "",
        "pairCode": "",
        "mdnsActive": bool(DNSSD_PROC and DNSSD_PROC.poll() is None),
        "zeroconfPort": LIBRESPOT_ZC_PORT,
        "tvAudioEnabled": True,
        "hasAudioExe": True,
        "pcAudioMuted": True,
    }
    if not SPEAKER_ENABLED:
        return out
    c_root, d_root = _librespot_req("GET", "/")
    if c_root == 200:
        out["ready"] = True
    c_st, d_st = _librespot_req("GET", "/status")
    if c_st == 200 and isinstance(d_st, dict):
        out["ready"] = True
        out["active"] = True
        out["connected"] = True
        out["userName"] = d_st.get("username") or ""
        out["deviceName"] = d_st.get("device_name") or dev_name
        out["stopped"] = bool(d_st.get("stopped"))
        out["paused"] = bool(d_st.get("paused"))
        tr = d_st.get("track") or {}
        if isinstance(tr, dict) and tr.get("name"):
            out["title"] = tr.get("name") or ""
            out["artist"] = ", ".join(tr.get("artist_names") or [])
            out["album"] = tr.get("album_name") or ""
            out["coverUrl"] = tr.get("album_cover_url") or ""
            out["progressMs"] = int(tr.get("position") or 0)
            out["durationMs"] = int(tr.get("duration") or 0)
            out["playing"] = (not out["stopped"]) and (not out["paused"])
    elif LIBRESPOT_AUTH_MODE == "device_auth":
        c_au, d_au = _librespot_req("GET", "/auth/code")
        if c_au == 200 and isinstance(d_au, dict):
            out["pairUrl"] = (
                d_au.get("url")
                or d_au.get("verification_uri_complete")
                or d_au.get("verification_uri")
                or d_au.get("verification_url")
                or "https://spotify.com/pair"
            )
            out["pairCode"] = d_au.get("code") or d_au.get("user_code") or ""
    return out


def control_spotify(action):
    if not SPEAKER_ENABLED:
        return False
    ensure_librespot(force_restart=False)
    if action == "toggle":
        c, _ = _librespot_req("POST", "/player/playpause")
        return c == 200
    if action == "next":
        c, _ = _librespot_req("POST", "/player/next", {})
        return c == 200
    if action == "prev":
        c, _ = _librespot_req("POST", "/player/prev", {})
        return c == 200
    if action == "seek_fwd":
        c, _ = _librespot_req("POST", "/player/seek", {"position": 10000, "relative": True})
        return c == 200
    if action == "seek_back":
        c, _ = _librespot_req("POST", "/player/seek", {"position": -10000, "relative": True})
        return c == 200
    if action == "stop":
        c, _ = _librespot_req("POST", "/player/stop")
        return c == 200
    return False


def _ws_recv_exact(sock, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            raise ConnectionError("EOF")
        buf.extend(chunk)
    return bytes(buf)


def _ws_read_frame(sock):
    hdr = _ws_recv_exact(sock, 2)
    opcode = hdr[0] & 0x0F
    masked = (hdr[1] & 0x80) != 0
    ln = hdr[1] & 0x7F
    if ln == 126:
        ln = struct.unpack(">H", _ws_recv_exact(sock, 2))[0]
    elif ln == 127:
        ln = struct.unpack(">Q", _ws_recv_exact(sock, 8))[0]
    mask = _ws_recv_exact(sock, 4) if masked else b""
    payload = _ws_recv_exact(sock, ln) if ln else b""
    if masked:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return opcode, payload


def _ws_send_frame(sock, opcode, payload):
    mask = os.urandom(4)
    ln = len(payload)
    out = bytearray([0x80 | (opcode & 0x0F)])
    if ln < 126:
        out.append(0x80 | ln)
    elif ln < 65536:
        out.append(0x80 | 126)
        out.extend(struct.pack(">H", ln))
    else:
        out.append(0x80 | 127)
        out.extend(struct.pack(">Q", ln))
    out.extend(mask)
    out.extend(bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
    sock.sendall(bytes(out))


def samsung_tv_remote(tv_ip, token="", key_code=None, timeout=22):
    """Stdlib-only RFC 6455 WSS client for Samsung Tizen TV remote control (port 8002)."""
    name_b64 = base64.b64encode(b"Free My TV").decode("ascii")
    path = f"/api/v2/channels/samsung.remote.control?name={name_b64}"
    if token:
        path += f"&token={token}"
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    raw_sock = socket.create_connection((tv_ip, 8002), timeout=6)
    sock = ctx.wrap_socket(raw_sock, server_hostname=tv_ip)
    sock.settimeout(timeout)
    try:
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        req = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {tv_ip}:8002\r\n"
            f"Upgrade: websocket\r\n"
            f"Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {ws_key}\r\n"
            f"Sec-WebSocket-Version: 13\r\n\r\n"
        ).encode("ascii")
        sock.sendall(req)
        resp = b""
        while b"\r\n\r\n" not in resp and len(resp) < 8192:
            chunk = sock.recv(1024)
            if not chunk:
                break
            resp += chunk
        if b"101 " not in resp.split(b"\r\n", 1)[0]:
            return {"ok": False, "error": "WebSocket handshake rejected"}

        new_token = token
        deadline = time.time() + timeout
        connected = False
        while time.time() < deadline:
            sock.settimeout(max(0.5, deadline - time.time()))
            try:
                op, data = _ws_read_frame(sock)
            except socket.timeout:
                break
            if op == 0x9:  # ping -> pong
                _ws_send_frame(sock, 0xA, data)
                continue
            if op == 0x8:  # close
                break
            if op != 0x1:
                continue
            try:
                msg = json.loads(data.decode("utf-8", "ignore"))
            except Exception:
                continue
            ev = msg.get("event", "")
            if ev == "ms.channel.connect":
                tok = (msg.get("data") or {}).get("token")
                if tok:
                    new_token = str(tok)
                connected = True
                break
            if ev == "ms.channel.unauthorized":
                return {"ok": False, "error": "unauthorized"}

        if not connected:
            return {"ok": False, "error": "timeout waiting for TV Allow prompt"}

        if key_code:
            cmd = json.dumps({
                "method": "ms.remote.control",
                "params": {
                    "Cmd": "Click",
                    "DataOfCmd": key_code,
                    "Option": "false",
                    "TypeOfRemote": "SendRemoteKey",
                },
            }).encode("utf-8")
            _ws_send_frame(sock, 0x1, cmd)
            time.sleep(0.45)

        try:
            _ws_send_frame(sock, 0x8, b"")
        except Exception:
            pass
        return {"ok": True, "token": new_token}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    finally:
        try:
            sock.close()
        except Exception:
            pass


MOBILE_HTML = r"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<title>Free My TV · Wallpaper, Standby &amp; Relógio</title>
<style>
  :root {
    --bg: #0b101b;
    --card: #131c2e;
    --card2: #19253c;
    --line: rgba(180,208,255,.14);
    --text: #f3f7ff;
    --muted: #98aac6;
    --accent: #4aa3ff;
    --ok: #3fd69b;
    --gold: #ffc857;
    --danger: #ff5c6c;
  }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body {
    margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    background: radial-gradient(circle at top, #17243d 0%, var(--bg) 55%);
    color: var(--text); min-height: 100vh; padding: 18px 16px 76px;
  }
  .wrap { max-width: 660px; margin: 0 auto; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
  h1 { margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -.01em; }
  .sub { font-size: 13px; color: var(--muted); margin-top: 3px; }
  .pill { font-size: 12px; font-weight: 650; padding: 6px 12px; border-radius: 999px; background: rgba(63,214,155,.16); color: var(--ok); border: 1px solid rgba(63,214,155,.32); white-space: nowrap; }
  .card {
    background: rgba(19,28,46,.9); border: 1px solid var(--line); border-radius: 20px;
    padding: 16px; margin-bottom: 14px; backdrop-filter: blur(10px);
  }
  .card h2 { margin: 0 0 12px; font-size: 15px; font-weight: 650; color: #dbe7ff; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .upload-btn {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    width: 100%; padding: 22px 16px; border-radius: 16px;
    border: 2px dashed rgba(74,163,255,.45); background: rgba(74,163,255,.08);
    color: var(--text); font-size: 16px; font-weight: 650; cursor: pointer; text-align: center;
  }
  .upload-btn small { font-size: 12.5px; font-weight: 450; color: var(--muted); line-height: 1.4; }
  .upload-btn:active { transform: scale(.985); }
  input[type=file] { display: none; }
  .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 12px; }
  button.btn {
    border: 0; border-radius: 14px; padding: 13px 14px; font-size: 14px; font-weight: 650;
    cursor: pointer; color: #fff; background: var(--card2); border: 1px solid var(--line);
  }
  button.btn.ok { background: linear-gradient(135deg, #25b880, #168c63); border-color: transparent; }
  button.btn.danger { background: rgba(255,92,108,.15); color: #ff8a96; border-color: rgba(255,92,108,.3); }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(164px, 1fr)); gap: 10px; }
  .photo {
    position: relative; background: #0c1322; border-radius: 14px; overflow: hidden;
    border: 1px solid var(--line);
  }
  .photo.pinned { border-color: var(--gold); box-shadow: 0 0 0 1px var(--gold); }
  .photo img, .photo video { width: 100%; aspect-ratio: 16/9; object-fit: cover; display: block; background: #090e18; }
  .badge {
    position: absolute; top: 7px; left: 7px; font-size: 10.5px; font-weight: 700;
    padding: 3px 7px; border-radius: 999px; background: rgba(8,14,26,.82); color: #fff;
    border: 1px solid rgba(255,255,255,.22); letter-spacing: .04em;
  }
  .badge.video { background: rgba(45,140,255,.88); border-color: transparent; }
  .badge.gif { background: rgba(164,86,255,.88); border-color: transparent; }
  .badge.wp { top: 7px; left: auto; right: 7px; background: rgba(255,200,87,.95); color: #161207; border-color: transparent; }
  .photo .bar { display: flex; align-items: center; justify-content: space-between; padding: 7px 8px; gap: 4px; }
  .photo .name { font-size: 11.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .mini {
    border: 0; background: rgba(255,255,255,.09); color: #fff; border-radius: 8px;
    width: 28px; height: 28px; font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center;
  }
  .mini.pin.on { background: var(--gold); color: #141006; }
  .mini.del { background: rgba(255,92,108,.18); color: #ff8a96; }
  .empty { text-align: center; padding: 24px 12px; color: var(--muted); font-size: 14px; line-height: 1.5; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 0; border-top: 1px solid rgba(255,255,255,.07); }
  .row:first-of-type { border-top: 0; padding-top: 2px; }
  .row label { font-size: 14px; color: #dbe7ff; }
  select {
    background: var(--card2); color: #fff; border: 1px solid var(--line); border-radius: 10px;
    padding: 8px 10px; font-size: 13.5px; font-weight: 550; max-width: 58%;
  }
  .swatches { display: flex; flex-wrap: wrap; gap: 7px; align-items: center; justify-content: flex-end; max-width: 66%; }
  .sw {
    width: 26px; height: 26px; border-radius: 50%; border: 2px solid rgba(255,255,255,.28);
    cursor: pointer; padding: 0; transition: transform .12s, border-color .12s;
  }
  .sw.on { transform: scale(1.18); border-color: #fff; box-shadow: 0 0 0 2px #4aa3ff; }
  input[type=color] {
    width: 30px; height: 28px; padding: 0; border: 1px solid rgba(255,255,255,.35);
    border-radius: 8px; background: transparent; cursor: pointer;
  }
  .preview {
    position: relative; height: 176px; border-radius: 16px; overflow: hidden; margin-bottom: 12px;
    background: linear-gradient(135deg, #21406f, #112036 52%, #3a2359);
    border: 1px solid var(--line);
  }
  .wp-preview {
    position: relative; height: 158px; border-radius: 16px; overflow: hidden; margin-bottom: 12px;
    background: #0d1424; border: 1px solid var(--line);
  }
  .wp-preview img, .wp-preview video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .wp-preview .wp-veil { position: absolute; inset: 0; }
  .wp-preview .wp-ui { position: absolute; inset: 0; padding: 12px 14px; }
  .wp-preview .wp-clk {
    position: absolute; display: inline-flex; flex-direction: column; line-height: 1;
    padding: 6px 10px; border-radius: 12px; transition: all .18s;
  }
  .wp-preview .wp-clk .t { font-size: 28px; font-weight: 300; paint-order: stroke fill; text-indent: -.04em; }
  .wp-preview .wp-clk .d { font-size: 10px; margin-top: 4px; }
  .wp-preview .wp-shelf { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); display: flex; gap: 7px; background: rgba(255,255,255,.18); padding: 6px 10px; border-radius: 12px; }
  .wp-preview .wp-tile { width: 28px; height: 16px; border-radius: 4px; background: rgba(255,255,255,.78); }
  .pv-clock {
    position: absolute; padding: 10px 16px; border-radius: 16px; line-height: 1; transition: all .18s;
    display: inline-flex; flex-direction: column;
  }
  .pv-clock .t { font-size: 38px; font-weight: 300; paint-order: stroke fill; text-indent: -.04em; }
  .pv-clock .d { font-size: 13px; margin-top: 6px; opacity: .95; }
  .status {
    position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%) translateY(80px);
    background: #10192b; color: #fff; border: 1px solid rgba(74,163,255,.4);
    padding: 11px 18px; border-radius: 999px; font-size: 13.5px; font-weight: 600;
    box-shadow: 0 12px 32px rgba(0,0,0,.5); transition: transform .22s ease; z-index: 20; max-width: 92vw; text-align: center;
  }
  .status.show { transform: translateX(-50%) translateY(0); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Free My TV · Wallpaper &amp; Standby</h1>
      <div class="sub">Fotos HD, GIFs, Vídeos, Wallpaper da área de trabalho e Relógio</div>
    </div>
    <div class="pill" id="countPill">0 itens</div>
  </header>

  <div class="card">
    <label class="upload-btn" for="fileInput">
      <span>＋ Enviar Fotos, GIFs ou Vídeos (MP4)</span>
      <small>100% qualidade original (sem compressão) · No iPhone, toque em <strong>Opções → Tamanho Real</strong> ao escolher · Toque em ★ para fixar como Wallpaper</small>
    </label>
    <input id="fileInput" type="file" accept="image/*,image/gif,video/mp4,video/webm" multiple>
    <div class="actions">
      <button class="btn ok" id="testBtn" type="button">▶ Ativar Standby na TV</button>
      <button class="btn" id="refreshBtn" type="button">↻ Atualizar galeria</button>
      <button class="btn" id="tvOffBtn" type="button" style="border-color:#d05253;color:#ffaca8;min-height:48px">⏻ Desligar TV</button>
    </div>
    <p id="tvOffMessage" role="status" aria-live="polite" style="font-size:14px;line-height:1.5;margin:8px 0 0" hidden></p>
  </div>

  <div class="card">
    <h2><span>Galeria (Standby &amp; Wallpaper)</span><button class="btn danger" id="clearBtn" type="button" style="padding:6px 10px;font-size:12px;display:none">Apagar tudo</button></h2>
    <div id="gallery"></div>
  </div>

  <div class="card">
    <h2>Personalizar Wallpaper da Área de Trabalho</h2>
    <div class="wp-preview" id="wpPreview">
      <div id="wpMedia"></div>
      <div class="wp-veil" id="wpVeil"></div>
      <div class="wp-ui">
        <div class="wp-clk" id="wpClk"><div class="t" id="wpClkTime">18:30</div><div class="d" id="wpClkDate">Domingo, 27 de dezembro</div></div>
        <div class="wp-shelf"><div class="wp-tile"></div><div class="wp-tile"></div><div class="wp-tile"></div><div class="wp-tile"></div></div>
      </div>
    </div>
    <div class="row">
      <label for="selHomeMode">Tela inicial da TV</label>
      <select id="selHomeMode">
        <option value="standby">Wallpaper (Imagens do Standby)</option>
        <option value="picks">Recomendações de filmes e séries</option>
        <option value="both">Filmes e séries + Wallpaper</option>
      </select>
    </div>
    <div class="row">
      <label for="selWpPin">Mídia do Wallpaper</label>
      <select id="selWpPin">
        <option value="">Passar todas (Slideshow)</option>
      </select>
    </div>
    <div class="row">
      <label for="selWpFit">Ajuste do Wallpaper</label>
      <select id="selWpFit">
        <option value="cover">Preencher tela toda</option>
        <option value="contain">Inteira + fundo borrado</option>
      </select>
    </div>
    <div class="row">
      <label for="selWpVeil">Escurecer / Clarear (Tema)</label>
      <select id="selWpVeil">
        <option value="0">0% (Sem filtro)</option>
        <option value="20">20% (Leve)</option>
        <option value="40">40% (Médio — recomendado)</option>
        <option value="60">60% (Forte)</option>
        <option value="75">75% (Bem discreto)</option>
      </select>
    </div>
    <div class="row">
      <label for="selWpBlur">Desfoque (Blur) do Wallpaper</label>
      <select id="selWpBlur">
        <option value="0">Nítido (0 px)</option>
        <option value="4">Suave (4 px)</option>
        <option value="10">Médio (10 px)</option>
        <option value="20">Forte (20 px)</option>
      </select>
    </div>
    <div class="row">
      <label for="selWpInterval">Trocar Wallpaper a cada</label>
      <select id="selWpInterval">
        <option value="15">15 segundos</option>
        <option value="30">30 segundos</option>
        <option value="60">1 minuto</option>
        <option value="300">5 minutos</option>
        <option value="900">15 minutos</option>
      </select>
    </div>
  </div>

  <div class="card">
    <h2><span>Relógio da Área de Trabalho (Home)</span><button class="btn" id="copyStandbyClkBtn" type="button" style="padding:6px 10px;font-size:12px">Copiar do Standby</button></h2>
    <div class="row">
      <label for="selHcFollow">Usar mesmo estilo do Standby</label>
      <select id="selHcFollow">
        <option value="false">Não (personalizar separado)</option>
        <option value="true">Sim (igual ao Standby)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcShow">Mostrar relógio na Home</label>
      <select id="selHcShow">
        <option value="true">Sim</option>
        <option value="false">Não (ocultar)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcPos">Posição na área de trabalho</label>
      <select id="selHcPos">
        <option value="cl">Centro esquerda</option>
        <option value="center">Centro da tela</option>
        <option value="cr">Centro direita</option>
        <option value="ml">Acima do centro (esquerda)</option>
        <option value="mr">Acima do centro (direita)</option>
        <option value="tl">Superior esquerda</option>
        <option value="tc">Superior centro</option>
        <option value="bl">Acima da barra (esquerda)</option>
        <option value="br">Acima da barra (direita)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcStyle">Fundo / Estilo</label>
      <select id="selHcStyle">
        <option value="none">Sem fundo (só letra)</option>
        <option value="glass">Vidro translúcido</option>
        <option value="dark">Fundo escuro sólido</option>
        <option value="outline">Moldura fina transparente</option>
        <option value="pill">Pílula minimalista</option>
        <option value="neon">Cartão com borda neon</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcFont">Fonte</label>
      <select id="selHcFont">
        <option value="modern">Moderna (Inter)</option>
        <option value="thin">Ultra fina (Elegante)</option>
        <option value="serif">Clássica (Serif)</option>
        <option value="mono">Digital (Mono)</option>
        <option value="bold">Impacto (Condensada)</option>
        <option value="round">Arredondada (Suave)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcBold">Fonte em negrito (Bold)</label>
      <select id="selHcBold">
        <option value="false">Não (Normal)</option>
        <option value="true">Sim (Bold)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcSize">Tamanho do horário</label>
      <select id="selHcSize">
        <option value="xxs">Mínimo</option>
        <option value="xs">Muito pequeno</option>
        <option value="small">Pequeno</option>
        <option value="medium">Médio</option>
        <option value="ml">Médio-grande</option>
        <option value="large">Grande</option>
        <option value="xlarge">Gigante</option>
        <option value="xxl">Mega</option>
      </select>
    </div>
    <div class="row">
      <label>Cor da letra (<button type="button" id="hcAutoColBtn" style="background:none;border:0;color:#4aa3ff;font-weight:650;cursor:pointer;padding:0">Auto</button>)</label>
      <div class="swatches" id="hcTextSwatches">
        <input type="color" id="pickHcTextColor" value="#FFFFFF" title="Cor personalizada">
      </div>
    </div>
    <div class="row">
      <label for="selHcStroke">Contorno na letra</label>
      <select id="selHcStroke">
        <option value="0">Sem contorno</option>
        <option value="1">Fino (1 px)</option>
        <option value="2">Médio (2 px)</option>
        <option value="4">Grosso (4 px)</option>
        <option value="6">Extra grosso (6 px)</option>
      </select>
    </div>
    <div class="row">
      <label>Cor do contorno</label>
      <div class="swatches" id="hcStrokeSwatches">
        <input type="color" id="pickHcStrokeColor" value="#000000" title="Cor do contorno">
      </div>
    </div>
    <div class="row">
      <label for="selHcShadow">Sombra / Brilho</label>
      <select id="selHcShadow">
        <option value="none">Nenhuma</option>
        <option value="soft">Sombra suave</option>
        <option value="strong">Sombra forte</option>
        <option value="glow">Brilho neon (Glow)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcOpacity">Transparência</label>
      <select id="selHcOpacity">
        <option value="100">100% (sólido)</option>
        <option value="85">85%</option>
        <option value="70">70%</option>
        <option value="50">50% (discreto)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcSeconds">Mostrar segundos</label>
      <select id="selHcSeconds">
        <option value="false">Não (HH:MM)</option>
        <option value="true">Sim (HH:MM:SS)</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcDate">Mostrar data</label>
      <select id="selHcDate">
        <option value="true">Sim</option>
        <option value="false">Não</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcDateSize">Tamanho da data</label>
      <select id="selHcDateSize">
        <option value="xxs">Mínima</option>
        <option value="xs">Muito pequena</option>
        <option value="small">Pequena</option>
        <option value="medium">Média</option>
        <option value="ml">Média-grande</option>
        <option value="large">Grande</option>
        <option value="xlarge">Extra grande</option>
        <option value="xxl">Mega</option>
      </select>
    </div>
    <div class="row">
      <label for="selHcDateWeight">Espessura da data</label>
      <select id="selHcDateWeight">
        <option value="300">Fina</option>
        <option value="500">Normal</option>
        <option value="600">Média</option>
        <option value="700">Grossa (Negrito)</option>
        <option value="800">Extra grossa</option>
      </select>
    </div>
  </div>

  <div class="card">
    <h2>Personalizar Relógio do Standby</h2>
    <div class="preview" id="clockPreview">
      <div class="pv-clock" id="pvClock">
        <div class="t" id="pvTime">18:30</div>
        <div class="d" id="pvDate">Domingo, 27 de dezembro</div>
      </div>
    </div>
    <div class="row">
      <label for="selClock">Mostrar relógio</label>
      <select id="selClock">
        <option value="true">Sim</option>
        <option value="false">Não (ocultar)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockStyle">Fundo / Estilo</label>
      <select id="selClockStyle">
        <option value="glass">Vidro translúcido</option>
        <option value="dark">Fundo escuro sólido</option>
        <option value="none">Sem fundo (só letra)</option>
        <option value="outline">Moldura fina transparente</option>
        <option value="pill">Pílula minimalista</option>
        <option value="neon">Cartão com borda neon</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockFont">Fonte</label>
      <select id="selClockFont">
        <option value="modern">Moderna (Inter)</option>
        <option value="thin">Ultra fina (Elegante)</option>
        <option value="serif">Clássica (Serif)</option>
        <option value="mono">Digital (Mono)</option>
        <option value="bold">Impacto (Condensada)</option>
        <option value="round">Arredondada (Suave)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockBold">Fonte em negrito (Bold)</label>
      <select id="selClockBold">
        <option value="false">Não (Normal)</option>
        <option value="true">Sim (Bold)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockSize">Tamanho do horário</label>
      <select id="selClockSize">
        <option value="xxs">Mínimo</option>
        <option value="xs">Muito pequeno</option>
        <option value="small">Pequeno</option>
        <option value="medium">Médio</option>
        <option value="ml">Médio-grande</option>
        <option value="large">Grande</option>
        <option value="xlarge">Gigante</option>
        <option value="xxl">Mega</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockPos">Posição na tela</label>
      <select id="selClockPos">
        <option value="bl">Inferior esquerdo</option>
        <option value="br">Inferior direito</option>
        <option value="cl">Centro esquerdo</option>
        <option value="center">Centro</option>
        <option value="cr">Centro direito</option>
        <option value="tl">Superior esquerdo</option>
        <option value="tr">Superior direito</option>
      </select>
    </div>
    <div class="row">
      <label>Cor da letra</label>
      <div class="swatches" id="textSwatches">
        <input type="color" id="pickTextColor" value="#FFFFFF" title="Cor personalizada">
      </div>
    </div>
    <div class="row">
      <label for="selClockStroke">Contorno na letra</label>
      <select id="selClockStroke">
        <option value="0">Sem contorno</option>
        <option value="1">Fino (1 px)</option>
        <option value="2">Médio (2 px)</option>
        <option value="4">Grosso (4 px)</option>
        <option value="6">Extra grosso (6 px)</option>
      </select>
    </div>
    <div class="row">
      <label>Cor do contorno</label>
      <div class="swatches" id="strokeSwatches">
        <input type="color" id="pickStrokeColor" value="#000000" title="Cor do contorno personalizada">
      </div>
    </div>
    <div class="row">
      <label for="selClockShadow">Sombra / Brilho</label>
      <select id="selClockShadow">
        <option value="none">Nenhuma</option>
        <option value="soft">Sombra suave</option>
        <option value="strong">Sombra forte</option>
        <option value="glow">Brilho neon (Glow)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockOpacity">Transparência</label>
      <select id="selClockOpacity">
        <option value="100">100% (sólido)</option>
        <option value="85">85%</option>
        <option value="70">70%</option>
        <option value="50">50% (discreto)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockSeconds">Mostrar segundos</label>
      <select id="selClockSeconds">
        <option value="false">Não (HH:MM)</option>
        <option value="true">Sim (HH:MM:SS)</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockDate">Mostrar data</label>
      <select id="selClockDate">
        <option value="true">Sim</option>
        <option value="false">Não</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockDateSize">Tamanho da data</label>
      <select id="selClockDateSize">
        <option value="xxs">Mínima</option>
        <option value="xs">Muito pequena</option>
        <option value="small">Pequena</option>
        <option value="medium">Média</option>
        <option value="ml">Média-grande</option>
        <option value="large">Grande</option>
        <option value="xlarge">Extra grande</option>
        <option value="xxl">Mega</option>
      </select>
    </div>
    <div class="row">
      <label for="selClockDateWeight">Espessura da data</label>
      <select id="selClockDateWeight">
        <option value="300">Fina</option>
        <option value="500">Normal</option>
        <option value="600">Média</option>
        <option value="700">Grossa (Negrito)</option>
        <option value="800">Extra grossa</option>
      </select>
    </div>
  </div>

  <div class="card">
    <h2>Standby, Vídeo/GIF e Economia de Energia</h2>
    <div class="row">
      <label for="selMode">Conteúdo do Standby</label>
      <select id="selMode">
        <option value="custom">Minhas fotos / vídeos / GIFs</option>
        <option value="picks">Filmes e séries</option>
        <option value="clock">Apenas relógio</option>
      </select>
    </div>
    <div class="row">
      <label for="selFit">Ajuste no Standby</label>
      <select id="selFit">
        <option value="contain">Inteira + fundo borrado (máx. nitidez)</option>
        <option value="cover">Preencher tela toda (recorta bordas)</option>
      </select>
    </div>
    <div class="row">
      <label for="selIdle">Entrar em Standby após</label>
      <select id="selIdle">
        <option value="1">1 minuto</option>
        <option value="2">2 minutos</option>
        <option value="3">3 minutos</option>
        <option value="5">5 minutos</option>
        <option value="10">10 minutos</option>
        <option value="0">Desligado</option>
      </select>
    </div>
    <div class="row">
      <label for="selInterval">Trocar de foto no Standby a cada</label>
      <select id="selInterval">
        <option value="8">8 segundos</option>
        <option value="15">15 segundos</option>
        <option value="30">30 segundos</option>
        <option value="60">1 minuto</option>
      </select>
    </div>
    <div class="row">
      <label for="selMediaDur">Duração de Vídeo / GIF</label>
      <select id="selMediaDur">
        <option value="30">30 segundos</option>
        <option value="60">1 minuto</option>
        <option value="180">3 minutos</option>
        <option value="300">5 minutos</option>
        <option value="0">Contínuo (sem trocar)</option>
      </select>
    </div>
    <div class="row">
      <label for="selEco">Economia de energia após</label>
      <select id="selEco">
        <option value="5">5 minutos sem uso</option>
        <option value="10">10 minutos sem uso</option>
        <option value="15">15 minutos sem uso</option>
        <option value="30">30 minutos sem uso</option>
        <option value="0">Desligado</option>
      </select>
    </div>
    <div class="row">
      <label for="selPowerOff">Desligar TV automaticamente após</label>
      <select id="selPowerOff">
        <option value="15">15 minutos sem uso</option>
        <option value="20">20 minutos sem uso (padrão)</option>
        <option value="30">30 minutos sem uso</option>
        <option value="60">1 hora sem uso</option>
        <option value="120">2 horas sem uso</option>
        <option value="0">Desligado</option>
      </select>
    </div>
    <div class="row">
      <label for="selSaverBright">Brilho no Standby (← → no controle)</label>
      <select id="selSaverBright">
        <option value="100">Papel de parede 100% (Normal)</option>
        <option value="90">Papel de parede 90%</option>
        <option value="80">Papel de parede 80%</option>
        <option value="70">Papel de parede 70%</option>
        <option value="60">Papel de parede 60%</option>
        <option value="50">Papel de parede 50%</option>
        <option value="40">Papel de parede 40%</option>
        <option value="30">Papel de parede 30%</option>
        <option value="20">Papel de parede 20%</option>
        <option value="10">Papel de parede 10% (Relógio 100%)</option>
        <option value="0">Fundo 10% · Relógio 90%</option>
        <option value="-10">Fundo 10% · Relógio 80%</option>
        <option value="-20">Fundo 10% · Relógio 70%</option>
        <option value="-30">Fundo 10% · Relógio 60%</option>
        <option value="-40">Fundo 10% · Relógio 50%</option>
        <option value="-50">Fundo 10% · Relógio 40%</option>
        <option value="-60">Fundo 10% · Relógio 30%</option>
        <option value="-70">Fundo 10% · Relógio 20%</option>
        <option value="-80">Fundo 10% · Relógio 10% (Mínimo)</option>
      </select>
    </div>
    <div class="row">
        <label>Controle remoto e desligamento</label>
      <button class="btn" id="pairTvBtn" type="button" style="padding:8px 12px;font-size:13px">Parear TV (1×)</button>
    </div>
    <div class="sub" style="margin-top:8px">Dica no Standby: use <strong>← →</strong> no controle para brilho e <strong>↑ ↓</strong> para trocar de imagem/vídeo.</div>
  </div>

  <div class="card">
    <h2><span>Spotify · Caixa de Som da TV (Botão 0)</span><span class="pill" id="spotPill" style="font-size:11px">Verificando…</span></h2>
    <div id="spotNowBox" style="display:flex;align-items:center;gap:12px;padding:12px;border-radius:14px;background:rgba(29,185,84,.08);border:1px solid rgba(29,185,84,.28);margin-bottom:12px">
      <img id="spotCover" src="" alt="" style="width:58px;height:58px;border-radius:10px;object-fit:cover;background:#162338;display:none">
      <div id="spotIconFallback" style="width:58px;height:58px;border-radius:10px;background:#1DB954;color:#08160d;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;flex:0 0 58px">♪</div>
      <div style="flex:1;min-width:0">
        <div id="spotTitle" style="font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Aguardando música…</div>
        <div id="spotProgressTxt" style="font-size:12px;color:var(--muted);margin-top:3px">Abra o Spotify no celular → Dispositivos → selecione "TV Samsung"</div>
      </div>
    </div>
    <div class="actions" style="margin-bottom:10px">
      <button class="btn ok" id="spotPowerBtn" type="button">🔊 Ligar caixinha</button>
    </div>
    <div style="display:flex;gap:6px;margin-bottom:12px">
      <button class="btn" id="spotPrevBtn" type="button" style="flex:1;padding:10px 6px">⏮</button>
      <button class="btn" id="spotBack10Btn" type="button" style="flex:1;padding:10px 6px">-10s</button>
      <button class="btn ok" id="spotPlayBtn" type="button" style="flex:1.2;padding:10px 6px">▶</button>
      <button class="btn" id="spotFwd10Btn" type="button" style="flex:1;padding:10px 6px">+10s</button>
      <button class="btn" id="spotNextBtn" type="button" style="flex:1;padding:10px 6px">⏭</button>
    </div>
    <div class="row">
      <label for="inpSpotName">Nome da caixa no Spotify</label>
      <div style="display:flex;gap:6px;width:58%">
        <input id="inpSpotName" type="text" value="TV Samsung" maxlength="32" style="flex:1;min-width:0;background:var(--card2);color:#fff;border:1px solid var(--line);border-radius:10px;padding:7px 10px;font-size:13px">
        <button class="btn" id="saveSpotNameBtn" type="button" style="padding:7px 10px;font-size:12px">Salvar</button>
      </div>
    </div>
    <div class="row">
      <label for="selSpotAudio">Saída de áudio da caixinha</label>
      <select id="selSpotAudio" disabled>
        <option value="true" selected>Somente na TV (PC mudo)</option>
      </select>
    </div>
    <div id="spotPairBox" style="display:none;margin-top:10px;padding:12px;border-radius:12px;background:rgba(74,163,255,.12);border:1px solid rgba(74,163,255,.35)">
      <div style="font-size:13px;margin-bottom:6px">Acesse <a id="spotPairLink" href="https://spotify.com/pair" target="_blank" style="color:#9FD8FF;font-weight:700">spotify.com/pair</a> e digite o código:</div>
      <div id="spotPairCode" style="font-size:24px;font-weight:800;letter-spacing:.14em;color:#fff">----</div>
    </div>
    <div class="actions" style="margin-top:10px">
      <button class="btn ok" id="spotPairBtn" type="button">🔗 Vincular conta (spotify.com/pair)</button>
      <button class="btn danger" id="spotLogoutBtn" type="button">Desconectar conta</button>
    </div>
    <div class="sub" style="margin-top:8px">Funciona como uma caixa de som exclusiva da TV (<strong>Spotify Connect</strong>): o som sai <strong>somente na TV</strong> (nunca no PC) e não abre o app do Spotify.</div>
  </div>
</div>
<div class="status" id="status"></div>

<script>
const $ = id => document.getElementById(id);
const TEXT_COLORS = ['#FFFFFF','#111318','#FFE08A','#9FD8FF','#7CF5C8','#FF85C8','#C6A4FF','#FF6B6B','#FFA95E','#52F2FF'];
const STROKE_COLORS = ['#000000','#FFFFFF','#2B95FF','#FF3B9A','#F5B942','#9B5CFF','#28E69A','#E63946'];

let manifest = { photos: [], settings: {} };
let toastTimer = 0;

function notify(msg) {
  const s = $('status');
  s.textContent = msg;
  s.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => s.classList.remove('show'), 3500);
}

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function api(path, opts) {
  const o = Object.assign({}, opts || {});
  o.headers = Object.assign({ 'X-FMTV-Client': '1' }, o.headers || {});
  const res = await fetch(path, o);
  if (!res.ok) throw new Error('Erro HTTP ' + res.status);
  return res.json();
}

function buildSwatches(containerId, pickerId, colors) {
  const box = $(containerId);
  const picker = $(pickerId);
  colors.forEach(hex => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw';
    b.style.background = hex;
    b.dataset.hex = hex;
    b.onclick = () => {
      picker.value = hex;
      markSwatches(containerId, hex);
      saveSettings();
    };
    box.insertBefore(b, picker);
  });
  picker.oninput = () => { markSwatches(containerId, picker.value.toUpperCase()); updateClockPreview(); };
  picker.onchange = () => { markSwatches(containerId, picker.value.toUpperCase()); saveSettings(); };
}

function markSwatches(containerId, hex) {
  const up = (hex || '').toUpperCase();
  $(containerId).querySelectorAll('.sw').forEach(b => b.classList.toggle('on', b.dataset.hex === up));
}

buildSwatches('textSwatches', 'pickTextColor', TEXT_COLORS);
buildSwatches('strokeSwatches', 'pickStrokeColor', STROKE_COLORS);
let hcColorIsAuto = true;
function buildHcSwatches(containerId, pickerId, colors, isText) {
  const box = $(containerId);
  const picker = $(pickerId);
  colors.forEach(hex => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw';
    b.style.background = hex;
    b.dataset.hex = hex;
    b.onclick = () => {
      if (isText) hcColorIsAuto = false;
      picker.value = hex;
      markSwatches(containerId, hex);
      saveSettings();
    };
    box.insertBefore(b, picker);
  });
  picker.oninput = () => { if (isText) hcColorIsAuto = false; markSwatches(containerId, picker.value.toUpperCase()); updateWallpaperPreview(); };
  picker.onchange = () => { if (isText) hcColorIsAuto = false; markSwatches(containerId, picker.value.toUpperCase()); saveSettings(); };
}
buildHcSwatches('hcTextSwatches', 'pickHcTextColor', TEXT_COLORS, true);
buildHcSwatches('hcStrokeSwatches', 'pickHcStrokeColor', STROKE_COLORS, false);
$('hcAutoColBtn').onclick = () => { hcColorIsAuto = true; markSwatches('hcTextSwatches', ''); saveSettings(); notify('Cor da Home: Automática (Tema)'); };
$('copyStandbyClkBtn').onclick = () => {
  $('selHcFollow').value = 'false';
  $('selHcStyle').value = $('selClockStyle').value;
  $('selHcFont').value = $('selClockFont').value;
  $('selHcBold').value = $('selClockBold').value;
  $('selHcSize').value = $('selClockSize').value;
  hcColorIsAuto = false;
  $('pickHcTextColor').value = $('pickTextColor').value;
  markSwatches('hcTextSwatches', $('pickHcTextColor').value.toUpperCase());
  $('selHcStroke').value = $('selClockStroke').value;
  $('pickHcStrokeColor').value = $('pickStrokeColor').value;
  markSwatches('hcStrokeSwatches', $('pickHcStrokeColor').value.toUpperCase());
  $('selHcShadow').value = $('selClockShadow').value;
  $('selHcOpacity').value = $('selClockOpacity').value;
  $('selHcSeconds').value = $('selClockSeconds').value;
  $('selHcDate').value = $('selClockDate').value;
  $('selHcDateSize').value = $('selClockDateSize').value;
  $('selHcDateWeight').value = $('selClockDateWeight').value;
  saveSettings();
  notify('Estilo do Standby copiado para o relógio da Home!');
};

function updateWallpaperPreview() {
  const photos = manifest.photos || [];
  const pin = $('selWpPin').value;
  const fit = $('selWpFit').value;
  const veil = Number($('selWpVeil').value || 40) / 100;
  const blur = Number($('selWpBlur').value || 0);
  const item = (pin ? photos.find(p => p.id === pin) : photos[0]) || null;
  const box = $('wpMedia');
  if (!item) {
    box.innerHTML = '';
  } else if (item.kind === 'video') {
    box.innerHTML = `<video src="${item.url}" muted loop autoplay playsinline style="object-fit:${fit};filter:blur(${blur * 0.5}px)"></video>`;
  } else {
    box.innerHTML = `<img src="${item.url}" style="object-fit:${fit};filter:blur(${blur * 0.5}px)">`;
  }
  $('wpVeil').style.background = `rgba(7,9,15,${veil})`;

  // Live preview of Home Clock inside the Wallpaper preview box
  const clk = $('wpClk'), tEl = $('wpClkTime'), dEl = $('wpClkDate');
  const follow = $('selHcFollow').value === 'true';
  const show = $('selHcShow').value === 'true';
  clk.style.display = show ? 'inline-flex' : 'none';
  if (!show) return;
  const style = follow ? $('selClockStyle').value : $('selHcStyle').value;
  const font = follow ? $('selClockFont').value : $('selHcFont').value;
  const isBold = (follow ? $('selClockBold').value : $('selHcBold').value) === 'true';
  const size = follow ? $('selClockSize').value : $('selHcSize').value;
  const pos = $('selHcPos').value;
  const color = follow ? ($('pickTextColor').value || '#FFFFFF') : (hcColorIsAuto ? '#FFFFFF' : ($('pickHcTextColor').value || '#FFFFFF'));
  const stroke = Number(follow ? $('selClockStroke').value : $('selHcStroke').value || 0);
  const strokeCol = follow ? ($('pickStrokeColor').value || '#000000') : ($('pickHcStrokeColor').value || '#000000');
  const shadow = follow ? $('selClockShadow').value : $('selHcShadow').value;
  const opacity = Number(follow ? $('selClockOpacity').value : $('selHcOpacity').value || 100) / 100;
  const showSec = (follow ? $('selClockSeconds').value : $('selHcSeconds').value) === 'true';
  const showDate = (follow ? $('selClockDate').value : $('selHcDate').value) === 'true';
  const dateSize = follow ? $('selClockDateSize').value : $('selHcDateSize').value;
  const dateWeight = follow ? $('selClockDateWeight').value : $('selHcDateWeight').value;

  const fonts = { modern:'-apple-system, Inter, sans-serif', thin:'-apple-system, Inter, sans-serif', serif:'Georgia, serif', mono:'"Courier New", monospace', bold:'"Arial Narrow", Impact, sans-serif', round:'"Trebuchet MS", sans-serif' };
  const baseWeights = { modern:'300', thin:'200', serif:'400', mono:'400', bold:'400', round:'400' };
  const sizes = { xxs:'14px', xs:'17px', small:'21px', medium:'27px', ml:'32px', large:'37px', xlarge:'43px', xxl:'50px' };
  const dSizes = { xxs:'7px', xs:'8.5px', small:'10px', medium:'11.5px', ml:'13px', large:'15px', xlarge:'17.5px', xxl:'20px' };
  clk.style.fontFamily = fonts[font] || fonts.modern;
  clk.style.color = color;
  clk.style.opacity = String(opacity);
  tEl.textContent = showSec ? '18:30:45' : '18:30';
  tEl.style.fontSize = sizes[size] || '28px';
  tEl.style.fontWeight = isBold ? (font === 'bold' ? '800' : '700') : (baseWeights[font] || '400');
  tEl.style.color = color;
  const pvStroke = stroke ? Math.max(1, Math.round(stroke * 0.55)) : 0;
  tEl.style.webkitTextStroke = pvStroke ? `${pvStroke}px ${strokeCol}` : '0 transparent';
  dEl.style.display = showDate ? 'block' : 'none';
  dEl.style.fontSize = dSizes[dateSize] || '11px';
  dEl.style.fontWeight = String(dateWeight || 700);
  dEl.style.color = color;
  dEl.style.webkitTextStroke = '0 transparent';
  const dOut = stroke > 0 ? [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]].map(([dx,dy])=>`${dx}px ${dy}px 0 ${strokeCol}`).join(', ') : '';
  const sh = shadow === 'soft' ? '0 2px 10px rgba(0,0,0,.78)' : shadow === 'strong' ? '0 3px 14px rgba(0,0,0,.96)' : shadow === 'glow' ? `0 0 12px ${color}, 0 0 22px ${stroke>0?strokeCol:color}` : 'none';
  tEl.style.textShadow = sh;
  dEl.style.textShadow = dOut ? (sh !== 'none' ? `${dOut}, ${sh}` : dOut) : sh;
  clk.style.borderRadius = style === 'pill' ? '999px' : '12px';
  clk.style.padding = style === 'none' ? '0' : style === 'pill' ? '6px 14px' : '6px 10px';
  clk.style.background = style === 'dark' ? 'rgba(8,10,16,.84)' : (style === 'glass' || style === 'pill') ? 'rgba(255,255,255,.16)' : style === 'neon' ? 'rgba(8,12,24,.58)' : 'transparent';
  clk.style.border = style === 'outline' ? '1.5px solid rgba(255,255,255,.72)' : style === 'neon' ? `1.5px solid ${stroke>0?strokeCol:color}` : (style === 'glass' || style === 'pill') ? '1px solid rgba(255,255,255,.26)' : 'none';
  clk.style.left = clk.style.right = clk.style.top = clk.style.bottom = 'auto';
  clk.style.transform = 'none';
  clk.style.alignItems = 'flex-start';
  clk.style.textAlign = 'left';
  if (pos === 'tl') { clk.style.left = '12px'; clk.style.top = '10px'; }
  else if (pos === 'tc') { clk.style.left = '50%'; clk.style.top = '10px'; clk.style.transform = 'translateX(-50%)'; clk.style.alignItems = 'center'; clk.style.textAlign = 'center'; }
  else if (pos === 'ml') { clk.style.left = '12px'; clk.style.top = '32%'; clk.style.transform = 'translateY(-50%)'; }
  else if (pos === 'mr') { clk.style.right = '12px'; clk.style.top = '32%'; clk.style.transform = 'translateY(-50%)'; clk.style.alignItems = 'flex-end'; clk.style.textAlign = 'right'; }
  else if (pos === 'cl') { clk.style.left = '12px'; clk.style.top = '50%'; clk.style.transform = 'translateY(-50%)'; }
  else if (pos === 'center') { clk.style.left = '50%'; clk.style.top = '50%'; clk.style.transform = 'translate(-50%,-50%)'; clk.style.alignItems = 'center'; clk.style.textAlign = 'center'; }
  else if (pos === 'cr') { clk.style.right = '12px'; clk.style.top = '50%'; clk.style.transform = 'translateY(-50%)'; clk.style.alignItems = 'flex-end'; clk.style.textAlign = 'right'; }
  else if (pos === 'bl') { clk.style.left = '12px'; clk.style.bottom = '42px'; }
  else if (pos === 'br') { clk.style.right = '12px'; clk.style.bottom = '42px'; clk.style.alignItems = 'flex-end'; clk.style.textAlign = 'right'; }
  else { clk.style.left = '12px'; clk.style.top = '50%'; clk.style.transform = 'translateY(-50%)'; }
}

function updateClockPreview() {
  const box = $('pvClock');
  const show = $('selClock').value === 'true';
  box.style.display = show ? 'block' : 'none';
  if (!show) return;
  const style = $('selClockStyle').value;
  const font = $('selClockFont').value;
  const isBold = $('selClockBold').value === 'true';
  const size = $('selClockSize').value;
  const pos = $('selClockPos').value;
  const color = $('pickTextColor').value || '#FFFFFF';
  const stroke = Number($('selClockStroke').value || 0);
  const strokeCol = $('pickStrokeColor').value || '#000000';
  const shadow = $('selClockShadow').value;
  const opacity = Number($('selClockOpacity').value || 100) / 100;
  const showSec = $('selClockSeconds').value === 'true';
  const showDate = $('selClockDate').value === 'true';
  const dateSize = $('selClockDateSize').value || 'medium';
  const dateWeight = $('selClockDateWeight').value || '700';

  const fonts = {
    modern: '-apple-system, Inter, sans-serif',
    thin: '-apple-system, Inter, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", Consolas, monospace',
    bold: '"Arial Narrow", Impact, sans-serif',
    round: '"Trebuchet MS", "Arial Rounded MT Bold", sans-serif'
  };
  const baseWeights = { modern: '300', thin: '200', serif: '400', mono: '400', bold: '400', round: '400' };
  const sizes = { xxs: '16px', xs: '20px', small: '24px', medium: '32px', ml: '39px', large: '46px', xlarge: '54px', xxl: '64px' };
  const dSizes = { xxs: '8px', xs: '10px', small: '12px', medium: '14px', ml: '17px', large: '20px', xlarge: '23px', xxl: '27px' };

  box.style.color = color;
  box.style.fontFamily = fonts[font] || fonts.modern;
  box.style.opacity = String(opacity);
  const tEl = $('pvTime'), dEl = $('pvDate');
  tEl.textContent = showSec ? '18:30:45' : '18:30';
  tEl.style.fontSize = sizes[size] || '34px';
  tEl.style.fontWeight = isBold ? (font === 'bold' ? '800' : '700') : (baseWeights[font] || '400');
  dEl.style.display = showDate ? 'block' : 'none';
  dEl.style.fontSize = dSizes[dateSize] || '14px';
  dEl.style.fontWeight = String(dateWeight);

  const pvStroke = stroke ? Math.max(1, Math.round(stroke * 0.65)) : 0;
  tEl.style.webkitTextStroke = pvStroke ? `${pvStroke}px ${strokeCol}` : '0 transparent';
  // Outer shadow outline for small date text so inner letter color is NEVER swallowed by black stroke!
  dEl.style.webkitTextStroke = '0 transparent';
  const dOut = stroke > 0
    ? (function(r, c){
        const p = [];
        for (const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]]) p.push(`${dx*r}px ${dy*r}px 0 ${c}`);
        return p.join(', ');
      })(stroke >= 4 ? 1.5 : 1, strokeCol)
    : '';

  let sh = 'none';
  if (shadow === 'soft') sh = '0 3px 12px rgba(0,0,0,.78)';
  else if (shadow === 'strong') sh = '0 5px 18px rgba(0,0,0,.96), 0 2px 4px rgba(0,0,0,.96)';
  else if (shadow === 'glow') sh = `0 0 14px ${color}, 0 0 28px ${stroke > 0 ? strokeCol : color}`;
  tEl.style.textShadow = sh;
  dEl.style.textShadow = dOut ? (sh !== 'none' ? `${dOut}, ${sh}` : dOut) : sh;

  box.style.borderRadius = style === 'pill' ? '999px' : '16px';
  box.style.padding = style === 'none' ? '0' : style === 'pill' ? '10px 22px' : '10px 16px';
  box.style.background = style === 'dark' ? 'rgba(8,10,16,.86)' : (style === 'glass' || style === 'pill') ? 'rgba(255,255,255,.16)' : style === 'neon' ? 'rgba(8,12,24,.58)' : 'transparent';
  box.style.border = style === 'outline' ? '1.5px solid rgba(255,255,255,.72)' : style === 'neon' ? `2px solid ${stroke > 0 ? strokeCol : color}` : (style === 'glass' || style === 'pill') ? '1px solid rgba(255,255,255,.28)' : 'none';
  box.style.boxShadow = style === 'neon' ? `0 0 18px ${stroke > 0 ? strokeCol : color}` : 'none';

  box.style.left = box.style.right = box.style.top = box.style.bottom = 'auto';
  box.style.transform = 'none';
  box.style.textAlign = 'left';
  box.style.alignItems = 'flex-start';
  dEl.style.paddingLeft = dEl.style.paddingRight = '0';
  if (pos === 'bl') { box.style.left = '14px'; box.style.bottom = '14px'; dEl.style.paddingLeft = '2px'; }
  else if (pos === 'br') { box.style.right = '14px'; box.style.bottom = '14px'; box.style.textAlign = 'right'; box.style.alignItems = 'flex-end'; dEl.style.paddingRight = '2px'; }
  else if (pos === 'cl') { box.style.left = '14px'; box.style.top = '50%'; box.style.transform = 'translateY(-50%)'; dEl.style.paddingLeft = '2px'; }
  else if (pos === 'cr') { box.style.right = '14px'; box.style.top = '50%'; box.style.transform = 'translateY(-50%)'; box.style.textAlign = 'right'; box.style.alignItems = 'flex-end'; dEl.style.paddingRight = '2px'; }
  else if (pos === 'tl') { box.style.left = '14px'; box.style.top = '14px'; dEl.style.paddingLeft = '2px'; }
  else if (pos === 'tr') { box.style.right = '14px'; box.style.top = '14px'; box.style.textAlign = 'right'; box.style.alignItems = 'flex-end'; dEl.style.paddingRight = '2px'; }
  else { box.style.left = '50%'; box.style.top = '50%'; box.style.transform = 'translate(-50%,-50%)'; box.style.textAlign = 'center'; box.style.alignItems = 'center'; }
}

function render() {
  const photos = manifest.photos || [];
  const st = manifest.settings || {};
  $('countPill').textContent = photos.length + (photos.length === 1 ? ' item' : ' itens');
  $('clearBtn').style.display = photos.length ? '' : 'none';

  // Populate wallpaper pin dropdown
  const pinSel = $('selWpPin');
  pinSel.innerHTML = '<option value="">Passar todas (Slideshow)</option>';
  photos.forEach((p, i) => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `Fixar: ${i + 1}. ${p.name}`;
    pinSel.appendChild(opt);
  });

  $('selHomeMode').value = st.homeMode || 'standby';
  pinSel.value = st.wallpaperPin || '';
  $('selWpFit').value = st.wallpaperFit || 'cover';
  $('selWpVeil').value = String(st.wallpaperVeil !== undefined ? st.wallpaperVeil : 40);
  $('selWpBlur').value = String(st.wallpaperBlur !== undefined ? st.wallpaperBlur : 0);
  $('selWpInterval').value = String(st.wallpaperIntervalSec || 30);

  $('selMode').value = st.mode || 'custom';
  $('selFit').value = st.fitMode || 'contain';
  $('selIdle').value = String(st.idleMin !== undefined ? st.idleMin : 3);
  $('selInterval').value = String(st.intervalSec || 15);
  $('selMediaDur').value = String(st.mediaDurationSec !== undefined ? st.mediaDurationSec : 180);
  $('selEco').value = String(st.ecoMin !== undefined ? st.ecoMin : 10);
  $('selPowerOff').value = String(st.powerOffMin !== undefined ? st.powerOffMin : 20);
  $('selSaverBright').value = String(st.saverBrightness !== undefined ? st.saverBrightness : 100);
  $('selSpotAudio').value = 'true';
  const pBtn = $('pairTvBtn');
  if (pBtn) {
    pBtn.textContent = manifest.tvPaired ? '✓ TV Pareada (Reparear)' : 'Parear TV (1×)';
    pBtn.className = manifest.tvPaired ? 'btn ok' : 'btn';
  }
  $('selClock').value = String(st.showClock !== false);
  $('selClockStyle').value = st.clockStyle || 'glass';
  $('selClockFont').value = st.clockFont || 'modern';
  $('selClockBold').value = String(st.clockBold === true);
  $('selClockSize').value = st.clockSize || 'medium';
  $('selClockPos').value = st.clockPos || 'bl';
  const col = (st.clockColor || '#FFFFFF').toUpperCase();
  const sCol = (st.clockStrokeColor || '#000000').toUpperCase();
  $('pickTextColor').value = /^#[0-9A-F]{6}$/.test(col) ? col : '#FFFFFF';
  $('pickStrokeColor').value = /^#[0-9A-F]{6}$/.test(sCol) ? sCol : '#000000';
  markSwatches('textSwatches', $('pickTextColor').value);
  markSwatches('strokeSwatches', $('pickStrokeColor').value);
  $('selClockStroke').value = String(st.clockStroke || 0);
  $('selClockShadow').value = st.clockShadow || 'soft';
  $('selClockOpacity').value = String(st.clockOpacity || 100);
  $('selClockSeconds').value = String(st.clockSeconds === true);
  $('selClockDate').value = String(st.clockDate !== false);
  $('selClockDateSize').value = st.clockDateSize || 'medium';
  $('selClockDateWeight').value = String(st.clockDateWeight || 700);

  $('selHcFollow').value = String(st.hcFollowStandby === true);
  $('selHcShow').value = String(st.hcShow !== false);
  $('selHcPos').value = st.hcPos || 'ml';
  $('selHcStyle').value = st.hcStyle || 'none';
  $('selHcFont').value = st.hcFont || 'modern';
  $('selHcBold').value = String(st.hcBold === true);
  $('selHcSize').value = st.hcSize || 'medium';
  const hcCol = (st.hcColor || 'auto');
  hcColorIsAuto = hcCol === 'auto';
  $('pickHcTextColor').value = /^#[0-9A-Fa-f]{6}$/.test(hcCol) ? hcCol.toUpperCase() : '#FFFFFF';
  markSwatches('hcTextSwatches', hcColorIsAuto ? '' : $('pickHcTextColor').value);
  $('selHcStroke').value = String(st.hcStroke || 0);
  const hcSCol = (st.hcStrokeColor || '#000000').toUpperCase();
  $('pickHcStrokeColor').value = /^#[0-9A-F]{6}$/.test(hcSCol) ? hcSCol : '#000000';
  markSwatches('hcStrokeSwatches', $('pickHcStrokeColor').value);
  $('selHcShadow').value = st.hcShadow || 'soft';
  $('selHcOpacity').value = String(st.hcOpacity || 100);
  $('selHcSeconds').value = String(st.hcSeconds === true);
  $('selHcDate').value = String(st.hcDate !== false);
  $('selHcDateSize').value = st.hcDateSize || 'medium';
  $('selHcDateWeight').value = String(st.hcDateWeight || 700);

  updateWallpaperPreview();
  updateClockPreview();

  const g = $('gallery');
  if (!photos.length) {
    g.innerHTML = '<div class="empty">Nenhuma mídia enviada ainda.<br>Envie <strong>fotos em qualidade original, GIFs animados ou vídeos MP4</strong> acima!</div>';
    return;
  }
  g.innerHTML = '<div class="grid"></div>';
  const grid = g.firstChild;
  const pinnedId = st.wallpaperPin || '';
  photos.forEach((p, idx) => {
    const isPinned = pinnedId === p.id;
    const el = document.createElement('div');
    el.className = 'photo' + (isPinned ? ' pinned' : '');
    const isVid = p.kind === 'video';
    const isGif = p.kind === 'gif';
    const safeUrl = escHtml(p.url);
    const safeName = escHtml(p.name);
    const safeId = escHtml(p.id);
    const mediaHtml = isVid
      ? `<video src="${safeUrl}" muted playsinline loop autoplay></video><span class="badge video">VÍDEO</span>`
      : `<img src="${safeUrl}" loading="lazy" alt="">${isGif ? '<span class="badge gif">GIF</span>' : ''}`;
    const dimsTxt = (p.width && p.height) ? `${p.width}×${p.height}` : '';
    const sizeTxt = p.size ? (p.size >= 1048576 ? (p.size / 1048576).toFixed(1) + ' MB' : Math.round(p.size / 1024) + ' KB') : '';
    const lowRes = !isVid && p.width && p.width < 1280;
    const resBadge = dimsTxt
      ? `<span class="badge" style="top:auto;bottom:44px;left:7px;background:${lowRes ? 'rgba(217,119,6,.92)' : 'rgba(12,18,32,.82)'};border-color:${lowRes ? 'transparent' : 'rgba(255,255,255,.2)'}">${lowRes ? '⚠ ' : ''}${dimsTxt}${sizeTxt ? ' · ' + sizeTxt : ''}</span>`
      : (sizeTxt ? `<span class="badge" style="top:auto;bottom:44px;left:7px;background:rgba(12,18,32,.82)">${sizeTxt}</span>` : '');
    el.innerHTML = `
      ${mediaHtml}
      ${isPinned ? '<span class="badge wp">★ WALLPAPER</span>' : ''}
      ${resBadge}
      <div class="bar">
        <span class="name" title="${safeName}">${idx + 1}. ${safeName}</span>
        <button class="mini pin ${isPinned ? 'on' : ''}" data-pin="${safeId}" title="Fixar como Wallpaper da área de trabalho">★</button>
        ${idx > 0 ? `<button class="mini" data-move="${idx - 1}" title="Mover antes">←</button>` : ''}
        ${idx < photos.length - 1 ? `<button class="mini" data-move="${idx + 1}" title="Mover depois">→</button>` : ''}
        <button class="mini del" data-del="${safeId}" title="Remover">✕</button>
      </div>`;
    el.querySelector('[data-pin]').onclick = async () => {
      $('selWpPin').value = isPinned ? '' : p.id;
      await saveSettings();
      await load();
      notify(isPinned ? 'Wallpaper voltou para slideshow de todas' : 'Fixado como Wallpaper da área de trabalho!');
    };
    el.querySelectorAll('[data-move]').forEach(btn => {
      btn.onclick = async () => {
        const to = Number(btn.getAttribute('data-move'));
        const ids = photos.map(x => x.id);
        const [moved] = ids.splice(idx, 1);
        ids.splice(to, 0, moved);
        await api('/api/reorder', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ ids }) });
        await load();
        notify('Ordem atualizada na TV');
      };
    });
    el.querySelector('[data-del]').onclick = async () => {
      await api('/api/delete', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({ id: p.id }) });
      await load();
      notify('Item removido');
    };
    grid.appendChild(el);
  });
}

async function load() {
  manifest = await api('/api/manifest');
  render();
}

function convertFallbackToJpeg(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler ' + file.name));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato não suportado: ' + file.name));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0);
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Erro ao converter')), 'image/jpeg', 0.98);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function uploadOne(file) {
  const directTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'];
  let blob = file;
  let mime = (file.type || '').toLowerCase();
  if (!directTypes.includes(mime)) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'jpg' || ext === 'jpeg') mime = 'image/jpeg';
    else if (ext === 'png') mime = 'image/png';
    else if (ext === 'webp') mime = 'image/webp';
    else if (ext === 'gif') mime = 'image/gif';
    else if (ext === 'mp4' || ext === 'm4v') mime = 'video/mp4';
    else if (ext === 'webm') mime = 'video/webm';
    else {
      blob = await convertFallbackToJpeg(file);
      mime = 'image/jpeg';
    }
  }
  const cleanName = encodeURIComponent(file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Midia');
  const res = await fetch('/api/upload-raw?name=' + cleanName, {
    method: 'POST',
    headers: { 'Content-Type': mime, 'X-FMTV-Client': '1' },
    body: blob
  });
  if (!res.ok) throw new Error('Falha no upload (HTTP ' + res.status + ')');
  return res.json();
}

$('fileInput').onchange = async (e) => {
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  if (!files.length) return;
  let ok = 0;
  for (let i = 0; i < files.length; i++) {
    notify(`Enviando original ${i + 1} de ${files.length}…`);
    try {
      await uploadOne(files[i]);
      ok++;
    } catch (err) {
      notify(err.message);
    }
  }
  await load();
  notify(ok === 1 ? '1 item enviado em qualidade original!' : `${ok} itens enviados em qualidade original!`);
};

async function saveSettings() {
  updateWallpaperPreview();
  updateClockPreview();
  const payload = {
    homeMode: $('selHomeMode').value,
    wallpaperPin: $('selWpPin').value,
    wallpaperFit: $('selWpFit').value,
    wallpaperVeil: Number($('selWpVeil').value),
    wallpaperBlur: Number($('selWpBlur').value),
    wallpaperIntervalSec: Number($('selWpInterval').value),
    mode: $('selMode').value,
    fitMode: $('selFit').value,
    idleMin: Number($('selIdle').value),
    intervalSec: Number($('selInterval').value),
    mediaDurationSec: Number($('selMediaDur').value),
    ecoMin: Number($('selEco').value),
    powerOffMin: Number($('selPowerOff').value),
    saverBrightness: Number($('selSaverBright').value),
    spotifyTvAudio: true,
    showClock: $('selClock').value === 'true',
    clockStyle: $('selClockStyle').value,
    clockFont: $('selClockFont').value,
    clockBold: $('selClockBold').value === 'true',
    clockSize: $('selClockSize').value,
    clockPos: $('selClockPos').value,
    clockColor: $('pickTextColor').value.toUpperCase(),
    clockStroke: Number($('selClockStroke').value),
    clockStrokeColor: $('pickStrokeColor').value.toUpperCase(),
    clockShadow: $('selClockShadow').value,
    clockOpacity: Number($('selClockOpacity').value),
    clockSeconds: $('selClockSeconds').value === 'true',
    clockDate: $('selClockDate').value === 'true',
    clockDateSize: $('selClockDateSize').value,
    clockDateWeight: Number($('selClockDateWeight').value),
    hcFollowStandby: $('selHcFollow').value === 'true',
    hcShow: $('selHcShow').value === 'true',
    hcPos: $('selHcPos').value,
    hcStyle: $('selHcStyle').value,
    hcFont: $('selHcFont').value,
    hcBold: $('selHcBold').value === 'true',
    hcSize: $('selHcSize').value,
    hcColor: hcColorIsAuto ? 'auto' : $('pickHcTextColor').value.toUpperCase(),
    hcStroke: Number($('selHcStroke').value),
    hcStrokeColor: $('pickHcStrokeColor').value.toUpperCase(),
    hcShadow: $('selHcShadow').value,
    hcOpacity: Number($('selHcOpacity').value),
    hcSeconds: $('selHcSeconds').value === 'true',
    hcDate: $('selHcDate').value === 'true',
    hcDateSize: $('selHcDateSize').value,
    hcDateWeight: Number($('selHcDateWeight').value)
  };
  await api('/api/settings', { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload) });
  notify('Salvo! A TV atualiza e guarda automaticamente.');
}
[
  'selHomeMode', 'selWpPin', 'selWpFit', 'selWpVeil', 'selWpBlur', 'selWpInterval',
  'selMode', 'selFit', 'selIdle', 'selInterval', 'selMediaDur', 'selEco', 'selPowerOff', 'selSaverBright', 'selSpotAudio',
  'selClock', 'selClockStyle', 'selClockFont', 'selClockBold', 'selClockSize', 'selClockPos',
  'selClockStroke', 'selClockShadow', 'selClockOpacity', 'selClockSeconds', 'selClockDate',
  'selClockDateSize', 'selClockDateWeight',
  'selHcFollow', 'selHcShow', 'selHcPos', 'selHcStyle', 'selHcFont', 'selHcBold', 'selHcSize',
  'selHcStroke', 'selHcShadow', 'selHcOpacity', 'selHcSeconds', 'selHcDate',
  'selHcDateSize', 'selHcDateWeight'
].forEach(id => $(id).onchange = saveSettings);

  const tvOffButton = $('tvOffBtn');
  const tvOffMessage = $('tvOffMessage');
  let powerWaiting = false;
  tvOffButton.onclick = async () => {
    if (powerWaiting) return;
    if (!window.confirm('Desligar a TV Samsung da sala agora?\nIsso interrompe a reprodução. O computador continuará ligado.')) return;
    powerWaiting = true;
    tvOffButton.disabled = true;
    tvOffMessage.hidden = false;
    tvOffMessage.textContent = 'Verificando se a TV está ligada…';
    try {
      const reply = await api('/api/tv-power-off', {method:'POST', headers:{'X-FMTV-Manual':'confirmed'}});
      tvOffMessage.textContent = reply.ok ? 'Comando enviado à TV Samsung.' :
        (reply.message || 'Não foi possível enviar o comando. Verifique a conexão e o pareamento.');
    } catch (_) {
      tvOffMessage.textContent = 'O PC não confirmou o comando. Confira a TV antes de tentar outra vez.';
    } finally {
      setTimeout(() => {powerWaiting = false; tvOffButton.disabled = false;}, 12000);
    }
  };
$('testBtn').onclick = async () => {
  await api('/api/trigger-standby', { method: 'POST' });
  notify('Comando enviado! A TV entrará em Standby em instantes.');
};

$('pairTvBtn').onclick = async () => {
  notify('Olhe para a TV e clique em "Permitir" no aviso da Samsung…');
  try {
    const res = await api('/api/tv-pair', { method: 'POST' });
    if (res && res.ok) {
      await load();
        notify('TV pareada! Você já pode usar Desligar TV.');
    } else {
      notify('Não foi possível parear: ' + (res && res.error ? res.error : 'tente novamente'));
    }
  } catch (e) {
    notify('Falha ao parear com a TV.');
  }
};

$('refreshBtn').onclick = async () => { await load(); notify('Galeria atualizada'); };

$('clearBtn').onclick = async () => {
  if (!confirm('Remover todas as mídias enviadas?')) return;
  await api('/api/clear', { method: 'POST' });
  await load();
  notify('Galeria limpa');
};

function fmtMs(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  const m = Math.floor(s / 60), r = s % 60;
  return m + ':' + (r < 10 ? '0' : '') + r;
}
let lastSpeakerOn = false;
async function refreshSpotifyUI() {
  try {
    const sp = await api('/api/spotify/state');
    lastSpeakerOn = !!sp.speakerOn;
    const pill = $('spotPill');
    const pbtn = $('spotPowerBtn');
    if (!sp.speakerOn) {
      pill.textContent = '○ Caixinha desligada';
      pbtn.textContent = '🔊 Ligar caixinha';
      pbtn.className = 'btn ok';
    } else if (sp.connected) {
      pill.textContent = sp.userName ? ('● ' + sp.userName) : '● Caixinha ligada';
      pbtn.textContent = '🔇 Desligar caixinha';
      pbtn.className = 'btn danger';
    } else if (sp.ready) {
      pill.textContent = '● Caixinha ligada';
      pbtn.textContent = '🔇 Desligar caixinha';
      pbtn.className = 'btn danger';
    } else {
      pill.textContent = '○ Iniciando…';
      pbtn.textContent = '🔇 Desligar caixinha';
      pbtn.className = 'btn danger';
    }
    if (document.activeElement !== $('inpSpotName') && sp.deviceName) $('inpSpotName').value = sp.deviceName;
    $('spotTitle').textContent = !sp.speakerOn
      ? 'Caixinha desligada (aperte 0 na TV para ligar)'
      : (sp.title || ('Caixinha "' + (sp.deviceName || 'TV Samsung') + '" ligada'));
    $('spotProgressTxt').textContent = !sp.speakerOn
      ? 'Aperte 0 no controle da TV ou clique em Ligar caixinha acima'
      : (sp.durationMs > 0
        ? (fmtMs(sp.progressMs) + ' / ' + fmtMs(sp.durationMs) + (sp.artist ? ' · ' + sp.artist : ''))
        : ('Abra o Spotify no celular → Dispositivos → selecione "' + (sp.deviceName || 'TV Samsung') + '"'));
    $('spotPlayBtn').textContent = sp.playing ? '⏸' : '▶';
    if (sp.coverUrl) {
      $('spotCover').src = sp.coverUrl;
      $('spotCover').style.display = 'block';
      $('spotIconFallback').style.display = 'none';
    } else {
      $('spotCover').style.display = 'none';
      $('spotIconFallback').style.display = 'flex';
    }
    if (sp.pairCode) {
      $('spotPairBox').style.display = 'block';
      $('spotPairCode').textContent = sp.pairCode;
      $('spotPairLink').href = sp.pairUrl || 'https://spotify.com/pair';
    } else {
      $('spotPairBox').style.display = 'none';
    }
  } catch (e) {}
}
async function spotCmd(action) {
  await api('/api/spotify/control', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({action}) });
  setTimeout(refreshSpotifyUI, 350);
}
$('spotPowerBtn').onclick = async () => {
  const next = !lastSpeakerOn;
  notify(next ? 'Ligando caixinha…' : 'Desligando caixinha…');
  await api('/api/spotify/speaker-power', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({on: next}) });
  notify(next ? 'Caixinha ligada!' : 'Caixinha desligada!');
  setTimeout(refreshSpotifyUI, 400);
};
$('spotPrevBtn').onclick = () => spotCmd('prev');
$('spotBack10Btn').onclick = () => spotCmd('seek_back');
$('spotPlayBtn').onclick = () => spotCmd('toggle');
$('spotFwd10Btn').onclick = () => spotCmd('seek_fwd');
$('spotNextBtn').onclick = () => spotCmd('next');
$('saveSpotNameBtn').onclick = async () => {
  const name = ($('inpSpotName').value || '').trim() || 'TV Samsung';
  await api('/api/spotify/speaker-config', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({deviceName: name}) });
  notify('Caixa renomeada para "' + name + '"!');
  setTimeout(refreshSpotifyUI, 1200);
};
$('spotPairBtn').onclick = async () => {
  notify('Gerando código em spotify.com/pair…');
  await api('/api/spotify/speaker-config', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({authMode: 'device_auth'}) });
  setTimeout(refreshSpotifyUI, 1500);
};
$('spotLogoutBtn').onclick = async () => {
  await api('/api/spotify/logout', { method: 'POST' });
  notify('Conta desconectada — caixa voltou ao modo Zeroconf.');
  setTimeout(refreshSpotifyUI, 1200);
};

load().then(refreshSpotifyUI).catch(() => notify('Não foi possível carregar a galeria.'));
setInterval(refreshSpotifyUI, 2500);
</script>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stdout.write("[%s] %s - %s\n" % (time.strftime("%H:%M:%S"), self.address_string(), fmt % args))
        sys.stdout.flush()

    def _allowed_origin(self):
        origin = (self.headers.get("Origin") or "").strip()
        if not origin:
            return ""
        if origin == "null" or origin.startswith("file://"):
            return origin
        ip = detect_lan_ip()
        allowed = {
            f"http://{ip}:{PORT}",
            f"http://127.0.0.1:{PORT}",
            f"http://localhost:{PORT}",
        }
        return origin if origin in allowed else ""

    def _cors(self):
        ao = self._allowed_origin()
        if ao:
            self.send_header("Access-Control-Allow-Origin", ao)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Range, X-FMTV-Client")
        self.send_header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        self.send_header("Referrer-Policy", "no-referrer")

    def _check_lan(self):
        if not is_private_lan_ip(self.client_address[0]):
            self._send_json(403, {"error": "LAN access only"})
            return False
        return True

    def _check_csrf(self):
        if not self._check_lan():
            return False
        origin = (self.headers.get("Origin") or "").strip()
        if origin and not self._allowed_origin():
            self._send_json(403, {"error": "forbidden origin"})
            return False
        if self.headers.get("X-FMTV-Client") != "1":
            self._send_json(403, {"error": "missing client header"})
            return False
        return True

    def _send_bytes(self, code, data, ctype, extra=None):
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        if extra:
            for k, v in extra.items():
                self.send_header(k, v)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def _send_json(self, code, obj):
        self._send_bytes(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"),
                         "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def _read_json(self, max_bytes=MAX_JSON_BODY):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > max_bytes:
            return None
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        if not self._check_lan():
            return
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not self._check_lan():
            return
        parsed = urlparse(self.path)
        path = parsed.path
        if path in ("/", "/index.html"):
            self._send_bytes(200, MOBILE_HTML.encode("utf-8"), "text/html; charset=utf-8", {"Cache-Control": "no-store"})
            return

        if path == "/api/spotify/state":
            self._send_json(200, get_spotify_state(force=False))
            return

        if path == "/api/spotify/audio.wav":
            if not SPEAKER_ENABLED:
                self._send_json(503, {"error": "speaker off"})
                return
            PULSE_SINK.ensure_started()
            ensure_librespot(force_restart=False)
            self.send_response(200)
            self._cors()
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            # 44-byte streaming WAV header: 44100 Hz, 16-bit signed PCM, 2 channels (stereo)
            wav_hdr = (
                b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + b"WAVE"
                + b"fmt " + struct.pack("<IHHIIHH", 16, 1, 2, 44100, 44100 * 4, 4, 16)
                + b"data" + struct.pack("<I", 0xFFFFFFFF)
            )
            sub_q = PULSE_SINK.subscribe()
            try:
                self.wfile.write(wav_hdr)
                self.wfile.flush()
                while SPEAKER_ENABLED:
                    wait_s = 0.20 if PULSE_SINK.is_active() else 0.04
                    try:
                        chunk = sub_q.get(timeout=wait_s)
                    except queue.Empty:
                        chunk = PULSE_SINK.SILENCE_PCM16
                    self.wfile.write(chunk)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass
            finally:
                PULSE_SINK.unsubscribe(sub_q)
            self.close_connection = True
            return

        if path == "/api/health":
            with LOCK:
                st = load_state()
            self._send_json(200, {"ok": True, "ip": detect_lan_ip(), "port": PORT, "count": len(st["photos"])})
            return

        if path == "/api/manifest":
            with LOCK:
                st = load_state()
                photos = []
                dirty_dims = False
                for p in st["photos"]:
                    kind = p.get("kind") or media_kind_for(p.get("mime"), p.get("filename"))
                    w = int(p.get("width") or 0)
                    h = int(p.get("height") or 0)
                    if kind in ("image", "gif") and (w == 0 or h == 0):
                        fp = PHOTOS_DIR / p["filename"]
                        if fp.is_file():
                            w, h = probe_image_dims(fp)
                            if w and h:
                                p["width"], p["height"] = w, h
                                dirty_dims = True
                    photos.append({
                        "id": p["id"],
                        "name": p["name"],
                        "mime": p["mime"],
                        "kind": kind,
                        "size": p["size"],
                        "width": w,
                        "height": h,
                        "addedAt": p["addedAt"],
                        "url": "/api/photo/" + p["id"],
                    })
                if dirty_dims:
                    save_state(st)
                payload = {
                    "version": st["version"],
                    "serverIp": detect_lan_ip(),
                    "port": PORT,
                    "tvPaired": bool(st.get("tvToken")),
                    "photos": photos,
                    "settings": st["settings"],
                    "tvPrefs": st.get("tvPrefs", {}),
                    "triggerStandbyAt": st["triggerStandbyAt"],
                }
            self._send_json(200, payload)
            return

        if path.startswith("/api/photo/"):
            pid = path[len("/api/photo/"):].strip("/")
            if not SAFE_ID_RE.fullmatch(pid):
                self._send_json(400, {"error": "invalid id"})
                return
            with LOCK:
                st = load_state()
                match = next((p for p in st["photos"] if p["id"] == pid), None)
            if not match:
                self._send_json(404, {"error": "not found"})
                return
            fp = (PHOTOS_DIR / match["filename"]).resolve()
            if not fp.is_file() or fp.parent != PHOTOS_DIR.resolve():
                self._send_json(404, {"error": "file missing"})
                return
            total = fp.stat().st_size
            ctype = match.get("mime") or mimetypes.guess_type(fp.name)[0] or "application/octet-stream"
            rng = self.headers.get("Range")
            if rng and rng.startswith("bytes="):
                m = re.match(r"bytes=(\d*)-(\d*)", rng)
                if m:
                    start = int(m.group(1)) if m.group(1) else 0
                    end = int(m.group(2)) if m.group(2) else total - 1
                    end = min(end, total - 1)
                    if start <= end < total:
                        length = end - start + 1
                        with fp.open("rb") as f:
                            f.seek(start)
                            chunk = f.read(length)
                        self._send_bytes(206, chunk, ctype, {
                            "Accept-Ranges": "bytes",
                            "Content-Range": f"bytes {start}-{end}/{total}",
                            "Cache-Control": "public, max-age=31536000",
                        })
                        return
            data = fp.read_bytes()
            self._send_bytes(200, data, ctype, {
                "Accept-Ranges": "bytes",
                "Cache-Control": "public, max-age=31536000",
            })
            return

        self._send_json(404, {"error": "not found"})

    def do_POST(self):
        if not self._check_csrf():
            return
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/spotify/speaker-power":
            body = self._read_json() or {}
            on = bool(body.get("on"))
            ok = set_speaker_power(on)
            self._send_json(200, {"ok": ok, "speakerOn": bool(SPEAKER_ENABLED)})
            return

        if path == "/api/spotify/speaker-config":
            body = self._read_json() or {}
            if "deviceName" in body:
                with LOCK:
                    st = load_state()
                    st["settings"]["spotifyDeviceName"] = _sanitize_speaker_name(body.get("deviceName"))
                    st["version"] += 1
                    save_state(st)
            mode = body.get("authMode") if body.get("authMode") in ("zeroconf", "device_auth") else None
            if mode == "device_auth":
                set_speaker_power(True)
                ensure_librespot(force_restart=True, auth_mode=mode)
            elif SPEAKER_ENABLED:
                ensure_librespot(force_restart=True, auth_mode=mode)
            self._send_json(200, {"ok": True, "speakerOn": bool(SPEAKER_ENABLED)})
            return

        if path == "/api/spotify/logout":
            stop_librespot()
            try:
                (LIBRESPOT_DATA / "state.json").unlink(missing_ok=True)
            except OSError:
                pass
            if SPEAKER_ENABLED:
                ensure_librespot(force_restart=True, auth_mode="zeroconf")
            self._send_json(200, {"ok": True, "speakerOn": bool(SPEAKER_ENABLED)})
            return

        if path == "/api/spotify/control":
            body = self._read_json() or {}
            action = str(body.get("action") or "")
            if action not in ("toggle", "next", "prev", "seek_fwd", "seek_back", "stop"):
                self._send_json(400, {"error": "invalid action"})
                return
            self._send_json(200, {"ok": control_spotify(action)})
            return

        if path == "/api/upload-raw":
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if ctype not in MIME_TO_EXT:
                self._send_json(400, {"error": "unsupported content type: " + ctype})
                return
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length <= 0 or length > MAX_RAW_UPLOAD:
                self._send_json(413, {"error": "invalid or too large file"})
                return
            raw = self.rfile.read(length)
            ext = MIME_TO_EXT[ctype]
            pid = uuid.uuid4().hex[:12]
            fname = pid + ext
            qname = ""
            for kv in parsed.query.split("&"):
                if kv.startswith("name="):
                    qname = unquote(kv[5:])
            name = re.sub(r"[\r\n\t]+", " ", qname).strip()[:60] or "Midia"
            kind = media_kind_for(ctype, fname)
            with LOCK:
                st = load_state()
                (PHOTOS_DIR / fname).write_bytes(raw)
                st["photos"].append({
                    "id": pid,
                    "name": name,
                    "filename": fname,
                    "mime": ctype,
                    "kind": kind,
                    "size": len(raw),
                    "addedAt": int(time.time() * 1000),
                })
                st["version"] += 1
                save_state(st)
            self._send_json(200, {"ok": True, "id": pid, "kind": kind, "size": len(raw), "version": st["version"]})
            return

        if path == "/api/upload":
            try:
                body = self._read_json()
            except Exception as e:
                self._send_json(400, {"error": str(e)})
                return
            if not isinstance(body, dict) or not body.get("dataUrl"):
                self._send_json(400, {"error": "dataUrl required"})
                return
            m = re.match(r"^data:(image/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$", body["dataUrl"].strip())
            if not m:
                self._send_json(400, {"error": "invalid image dataUrl"})
                return
            mime, b64 = m.group(1), m.group(2)
            raw = base64.b64decode(b64)
            ext = MIME_TO_EXT[mime]
            pid = uuid.uuid4().hex[:12]
            fname = pid + ext
            name = re.sub(r"[\r\n\t]+", " ", str(body.get("name") or "Foto")).strip()[:60] or "Foto"
            kind = media_kind_for(mime, fname)
            with LOCK:
                st = load_state()
                (PHOTOS_DIR / fname).write_bytes(raw)
                st["photos"].append({
                    "id": pid,
                    "name": name,
                    "filename": fname,
                    "mime": mime,
                    "kind": kind,
                    "size": len(raw),
                    "addedAt": int(time.time() * 1000),
                })
                st["version"] += 1
                save_state(st)
            self._send_json(200, {"ok": True, "id": pid, "kind": kind, "version": st["version"]})
            return

        if path == "/api/delete":
            body = self._read_json() or {}
            pid = str(body.get("id") or "")
            with LOCK:
                st = load_state()
                kept = []
                removed = False
                for p in st["photos"]:
                    if p["id"] == pid:
                        removed = True
                        try:
                            (PHOTOS_DIR / p["filename"]).unlink(missing_ok=True)
                        except OSError:
                            pass
                    else:
                        kept.append(p)
                if removed:
                    st["photos"] = kept
                    if st["settings"].get("wallpaperPin") == pid:
                        st["settings"]["wallpaperPin"] = ""
                    st["version"] += 1
                    save_state(st)
            self._send_json(200, {"ok": True, "removed": removed, "version": st["version"]})
            return

        if path == "/api/clear":
            with LOCK:
                st = load_state()
                for p in st["photos"]:
                    try:
                        (PHOTOS_DIR / p["filename"]).unlink(missing_ok=True)
                    except OSError:
                        pass
                st["photos"] = []
                st["settings"]["wallpaperPin"] = ""
                st["version"] += 1
                save_state(st)
            self._send_json(200, {"ok": True, "version": st["version"]})
            return

        if path == "/api/reorder":
            body = self._read_json() or {}
            ids = body.get("ids")
            if not isinstance(ids, list):
                self._send_json(400, {"error": "ids list required"})
                return
            with LOCK:
                st = load_state()
                by_id = {p["id"]: p for p in st["photos"]}
                reordered = [by_id[i] for i in ids if i in by_id]
                for p in st["photos"]:
                    if p["id"] not in set(ids):
                        reordered.append(p)
                st["photos"] = reordered
                st["version"] += 1
                save_state(st)
            self._send_json(200, {"ok": True, "version": st["version"]})
            return

        if path == "/api/tvprefs":
            body = self._read_json(max_bytes=MAX_TVPREFS_BYTES) or {}
            if isinstance(body, dict):
                with LOCK:
                    st = load_state()
                    st["tvPrefs"] = body
                    save_state(st)
            self._send_json(200, {"ok": True})
            return

        if path == "/api/settings":
            body = self._read_json() or {}
            with LOCK:
                st = load_state()
                s = st["settings"]
                if body.get("homeMode") in ("standby", "picks", "both"):
                    s["homeMode"] = body["homeMode"]
                if isinstance(body.get("wallpaperPin"), str):
                    pin = body["wallpaperPin"].strip()
                    s["wallpaperPin"] = pin if (pin == "" or any(p["id"] == pin for p in st["photos"])) else ""
                if body.get("wallpaperFit") in ("cover", "contain"):
                    s["wallpaperFit"] = body["wallpaperFit"]
                if isinstance(body.get("wallpaperVeil"), (int, float)) and 0 <= body["wallpaperVeil"] <= 90:
                    s["wallpaperVeil"] = int(body["wallpaperVeil"])
                if isinstance(body.get("wallpaperBlur"), (int, float)) and 0 <= body["wallpaperBlur"] <= 40:
                    s["wallpaperBlur"] = int(body["wallpaperBlur"])
                if isinstance(body.get("wallpaperIntervalSec"), (int, float)) and 5 <= body["wallpaperIntervalSec"] <= 3600:
                    s["wallpaperIntervalSec"] = int(body["wallpaperIntervalSec"])
                if body.get("mode") in ("custom", "picks", "clock"):
                    s["mode"] = body["mode"]
                if body.get("fitMode") in ("contain", "cover"):
                    s["fitMode"] = body["fitMode"]
                if isinstance(body.get("intervalSec"), (int, float)) and 4 <= body["intervalSec"] <= 300:
                    s["intervalSec"] = int(body["intervalSec"])
                if isinstance(body.get("mediaDurationSec"), (int, float)) and 0 <= body["mediaDurationSec"] <= 3600:
                    s["mediaDurationSec"] = int(body["mediaDurationSec"])
                if isinstance(body.get("idleMin"), (int, float)) and 0 <= body["idleMin"] <= 60:
                    s["idleMin"] = int(body["idleMin"])
                if isinstance(body.get("ecoMin"), (int, float)) and 0 <= body["ecoMin"] <= 120:
                    s["ecoMin"] = int(body["ecoMin"])
                if isinstance(body.get("powerOffMin"), (int, float)) and 0 <= body["powerOffMin"] <= 240:
                    s["powerOffMin"] = int(body["powerOffMin"])
                if isinstance(body.get("saverBrightness"), (int, float)) and -80 <= body["saverBrightness"] <= 100:
                    s["saverBrightness"] = int(body["saverBrightness"])
                if isinstance(body.get("spotifyTvAudio"), bool):
                    s["spotifyTvAudio"] = True
                if isinstance(body.get("showClock"), bool):
                    s["showClock"] = body["showClock"]
                if body.get("clockStyle") in ("glass", "dark", "none", "outline", "pill", "neon"):
                    s["clockStyle"] = body["clockStyle"]
                if body.get("clockFont") in ("modern", "serif", "mono", "bold", "thin", "round"):
                    s["clockFont"] = body["clockFont"]
                if isinstance(body.get("clockBold"), bool):
                    s["clockBold"] = body["clockBold"]
                if body.get("clockSize") in ("xxs", "xs", "small", "medium", "ml", "large", "xlarge", "xxl"):
                    s["clockSize"] = body["clockSize"]
                if body.get("clockPos") in ("bl", "br", "cl", "cr", "tl", "tr", "center"):
                    s["clockPos"] = body["clockPos"]
                if "clockColor" in body:
                    s["clockColor"] = normalize_hex(body.get("clockColor"), s["clockColor"])
                if isinstance(body.get("clockStroke"), (int, float)) and 0 <= body["clockStroke"] <= 10:
                    s["clockStroke"] = int(body["clockStroke"])
                if "clockStrokeColor" in body:
                    s["clockStrokeColor"] = normalize_hex(body.get("clockStrokeColor"), s["clockStrokeColor"])
                if body.get("clockShadow") in ("none", "soft", "strong", "glow"):
                    s["clockShadow"] = body["clockShadow"]
                if isinstance(body.get("clockOpacity"), (int, float)) and 20 <= body["clockOpacity"] <= 100:
                    s["clockOpacity"] = int(body["clockOpacity"])
                if isinstance(body.get("clockSeconds"), bool):
                    s["clockSeconds"] = body["clockSeconds"]
                if isinstance(body.get("clockDate"), bool):
                    s["clockDate"] = body["clockDate"]
                if body.get("clockDateSize") in ("xxs", "xs", "small", "medium", "ml", "large", "xlarge", "xxl"):
                    s["clockDateSize"] = body["clockDateSize"]
                if isinstance(body.get("clockDateWeight"), (int, float)) and body["clockDateWeight"] in (300, 500, 600, 700, 800):
                    s["clockDateWeight"] = int(body["clockDateWeight"])
                if isinstance(body.get("hcFollowStandby"), bool):
                    s["hcFollowStandby"] = body["hcFollowStandby"]
                if isinstance(body.get("hcShow"), bool):
                    s["hcShow"] = body["hcShow"]
                if body.get("hcStyle") in ("none", "glass", "dark", "outline", "pill", "neon"):
                    s["hcStyle"] = body["hcStyle"]
                if body.get("hcFont") in ("modern", "serif", "mono", "bold", "thin", "round"):
                    s["hcFont"] = body["hcFont"]
                if isinstance(body.get("hcBold"), bool):
                    s["hcBold"] = body["hcBold"]
                if body.get("hcSize") in ("xxs", "xs", "small", "medium", "ml", "large", "xlarge", "xxl"):
                    s["hcSize"] = body["hcSize"]
                if body.get("hcPos") in ("tl", "tc", "ml", "mr", "cl", "center", "cr", "bl", "br"):
                    s["hcPos"] = body["hcPos"]
                if "hcColor" in body:
                    hc_c = body.get("hcColor")
                    s["hcColor"] = "auto" if hc_c == "auto" else normalize_hex(hc_c, s["hcColor"])
                if isinstance(body.get("hcStroke"), (int, float)) and 0 <= body["hcStroke"] <= 10:
                    s["hcStroke"] = int(body["hcStroke"])
                if "hcStrokeColor" in body:
                    s["hcStrokeColor"] = normalize_hex(body.get("hcStrokeColor"), s["hcStrokeColor"])
                if body.get("hcShadow") in ("none", "soft", "strong", "glow"):
                    s["hcShadow"] = body["hcShadow"]
                if isinstance(body.get("hcOpacity"), (int, float)) and 20 <= body["hcOpacity"] <= 100:
                    s["hcOpacity"] = int(body["hcOpacity"])
                if isinstance(body.get("hcSeconds"), bool):
                    s["hcSeconds"] = body["hcSeconds"]
                if isinstance(body.get("hcDate"), bool):
                    s["hcDate"] = body["hcDate"]
                if body.get("hcDateSize") in ("xxs", "xs", "small", "medium", "ml", "large", "xlarge", "xxl"):
                    s["hcDateSize"] = body["hcDateSize"]
                if isinstance(body.get("hcDateWeight"), (int, float)) and body["hcDateWeight"] in (300, 500, 600, 700, 800):
                    s["hcDateWeight"] = int(body["hcDateWeight"])
                if isinstance(body.get("tvPrefs"), dict):
                    st["tvPrefs"] = body["tvPrefs"]
                st["version"] += 1
                save_state(st)
            self._send_json(200, {"ok": True, "settings": st["settings"], "version": st["version"]})
            return

        if path == "/api/trigger-standby":
            with LOCK:
                st = load_state()
                st["triggerStandbyAt"] = int(time.time() * 1000)
                save_state(st)
            self._send_json(200, {"ok": True, "triggerStandbyAt": st["triggerStandbyAt"]})
            return

        if path == "/api/tv-pair":
            with LOCK:
                st = load_state()
                tv_ip = st.get("tvIp") or "192.168.0.13"
                tok = st.get("tvToken") or ""
            if not is_private_lan_ip(tv_ip):
                self._send_json(400, {"ok": False, "error": "invalid TV IP"})
                return
            res = samsung_tv_remote(tv_ip, token=tok, key_code=None, timeout=25)
            if res.get("ok") and res.get("token"):
                with LOCK:
                    st = load_state()
                    st["tvToken"] = res["token"]
                    st["version"] += 1
                    save_state(st)
            self._send_json(200, {"ok": bool(res.get("ok")), "paired": bool(res.get("token")), "error": res.get("error", "")})
            return

        if path == "/api/tv-power-off":
            manual = self.headers.get("X-FMTV-Manual") == "confirmed"
            if manual:
                origin = self.headers.get("Origin", "")
                if not origin.startswith("http://") or origin != self._allowed_origin():
                    self._send_json(403, {"ok": False})
                    return
            self._send_json(200, power_off_paired_tv(manual=manual))
            return

        self._send_json(404, {"error": "not found"})


def main():
    PHOTOS_DIR.mkdir(parents=True, exist_ok=True)
    load_state()
    _kill_stray_librespot()
    ip = detect_lan_ip()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Free My TV Standby Server v3.3.7 rodando em http://{ip}:{PORT}/ (Caixinha TV-only via PulseAudio TCP, botao 0)", flush=True)
    print(f"Pasta de midia: {PHOTOS_DIR}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_librespot()
        PULSE_SINK.stop()
        server.server_close()


if __name__ == "__main__":
    main()

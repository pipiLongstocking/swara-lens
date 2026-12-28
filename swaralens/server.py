"""Local web server: serves the player, the song library and analysis jobs.

Listens on 127.0.0.1 only. Uploaded songs are analysed in a separate process so
the heavy models are loaded only while needed and a failure cannot take the
server down.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

from flask import Flask, abort, jsonify, redirect, request, send_from_directory

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
DEMO = ROOT / "demo"
AUDIO_EXT = {".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".aiff", ".aif", ".mp4"}
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
MEDIA_FILES = {"analysis.json", "vocals.flac", "backing.flac", "meta.json", "user.json"}
# the names the app answers to: this computer, and the local name it can be given
HOST_NAMES = {"localhost", "127.0.0.1", "[::1]", "swaralens.xyz", "www.swaralens.xyz"}
# names that only lead to the app. Browsers allow audio worklets and the microphone
# only on a secure page, and plain http counts as secure only for localhost, so
# these names forward to it.
SHORTCUTS = {"swaralens.xyz", "www.swaralens.xyz"}
LOOPBACK = {"127.0.0.1", "::1", "::ffff:127.0.0.1"}


def _local_request(remote: str | None, host: str) -> bool:
    """True for a request from this computer, addressed to one of the app's names.

    The address check keeps other machines out when the app listens on every
    interface (needed for port 80 on macOS). The name check stops a web page from
    another site reaching the app by pointing its own name at 127.0.0.1.
    """
    if remote not in LOOPBACK and not (remote or "").startswith("127."):
        return False
    name = host.lower()
    name = name.rsplit(":", 1)[0] if not name.endswith("]") else name
    return name in HOST_NAMES or name.endswith(".localhost")


class Jobs:
    """Analysis jobs, one at a time (two would fight over memory)."""

    def __init__(self, library: Path):
        self.library = library
        self.lock = threading.Lock()
        self.state: dict[str, dict] = {}
        self.queue: list[tuple[str, Path, str]] = []
        self.worker: threading.Thread | None = None

    def submit(self, sid: str, src: Path, title: str) -> None:
        with self.lock:
            self.state[sid] = {"id": sid, "title": title, "status": "queued",
                               "stage": "Waiting", "progress": 0.0, "started": time.time()}
            self.queue.append((sid, src, title))
            if self.worker is None or not self.worker.is_alive():
                self.worker = threading.Thread(target=self._run, daemon=True)
                self.worker.start()

    def _run(self) -> None:
        while True:
            with self.lock:
                if not self.queue:
                    return
                sid, src, title = self.queue.pop(0)
                self.state[sid]["status"] = "running"
            self._analyse(sid, src, title)

    def _analyse(self, sid: str, src: Path, title: str) -> None:
        cmd = [sys.executable, "-m", "swaralens", "analyze", str(src), "--json",
               "--id", sid, "--title", title, "--library", str(self.library)]
        st = self.state[sid]
        try:
            proc = subprocess.Popen(cmd, cwd=str(ROOT), stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True)
            st["pid"] = proc.pid
            assert proc.stdout is not None
            for line in proc.stdout:
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if "stage" in msg:
                    st["stage"], st["progress"] = msg["stage"], msg["progress"]
                elif "error" in msg:
                    st["error"] = msg["error"]
            err = proc.stderr.read() if proc.stderr else ""
            code = proc.wait()
            if code == 0 and (self.library / sid / "analysis.json").exists():
                st.update(status="done", progress=1.0, stage="Done")
            else:
                st.update(status="error",
                          error=st.get("error") or (err.strip().splitlines() or ["failed"])[-1])
        except Exception as exc:
            st.update(status="error", error=str(exc))
        finally:
            try:
                src.unlink(missing_ok=True)
            except OSError:
                pass

    def active(self) -> list[dict]:
        with self.lock:
            return [dict(s) for s in self.state.values() if s["status"] != "done"]

    def remove(self, sid: str) -> str:
        """Take a job off the list. Returns 'removed', 'running' or 'gone'.

        A song still waiting leaves the queue and its upload is deleted; a
        failed one is forgotten. One that is being analysed is left alone.
        """
        with self.lock:
            st = self.state.get(sid)
            if st is None:
                return "gone"
            if st["status"] == "running":
                return "running"
            waiting = [job for job in self.queue if job[0] == sid]
            self.queue = [job for job in self.queue if job[0] != sid]
            del self.state[sid]
        for _, src, _ in waiting:
            try:
                src.unlink(missing_ok=True)
            except OSError:
                pass
        return "removed"


def _slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:48].strip("-") or "song"


def create_app(library: Path) -> Flask:
    library.mkdir(parents=True, exist_ok=True)
    uploads = library / ".uploads"
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 400 * 1024 * 1024
    jobs = Jobs(library)

    def song_dir(sid: str) -> Path:
        if not ID_RE.match(sid):
            abort(404)
        if sid == "demo":
            return DEMO
        d = library / sid
        if not d.is_dir():
            abort(404)
        return d

    upgrade_lock = threading.Lock()
    current: set[str] = set()

    def ensure_current(d: Path) -> None:
        """Bring a song analysed by an older version up to date (takes a second)."""
        if str(d) in current or d == DEMO:
            return
        with upgrade_lock:
            if str(d) in current:
                return
            try:
                from .pipeline import upgrade
                upgrade(d)
            except Exception as exc:  # the old analysis still opens
                print(f"  could not update {d.name}: {type(exc).__name__}: {exc}", flush=True)
            current.add(str(d))

    def upgrade_all() -> None:
        for d in sorted(library.iterdir()):
            if d.is_dir() and not d.name.startswith(".") and (d / "analysis.json").exists():
                ensure_current(d)

    threading.Thread(target=upgrade_all, daemon=True).start()

    def read_meta(d: Path) -> dict | None:
        try:
            meta = json.loads((d / "meta.json").read_text())
        except (OSError, ValueError):
            return None
        user = d / "user.json"
        if user.exists():
            try:
                title = json.loads(user.read_text()).get("title")
                if title:
                    meta["title"] = title
            except ValueError:
                pass
        return meta

    @app.before_request
    def only_this_computer():
        if not _local_request(request.remote_addr, request.host):
            return "Swara Lens answers only this computer.", 403
        name, _, port = request.host.lower().partition(":")
        if name in SHORTCUTS:
            target = "http://localhost" + (f":{port}" if port and port != "80" else "")
            return redirect(target + request.full_path.rstrip("?"), 302)

    @app.after_request
    def headers(resp):
        # the player is edited in place; never serve a stale script
        if request.path.startswith("/api") or request.path.endswith((".js", ".css", ".html", "/")):
            resp.headers["Cache-Control"] = "no-store"
        return resp

    @app.get("/")
    def index():
        return send_from_directory(WEB, "index.html")

    @app.get("/<path:path>")
    def static_files(path: str):
        return send_from_directory(WEB, path)

    @app.get("/api/songs")
    def songs():
        out = []
        for d in sorted(library.iterdir()):
            if d.is_dir() and not d.name.startswith(".") and (d / "analysis.json").exists():
                meta = read_meta(d)
                if meta:
                    out.append(meta)
        out.sort(key=lambda m: -m.get("created", 0))
        demo = read_meta(DEMO) if (DEMO / "analysis.json").exists() else None
        if demo:
            demo["demo"] = True
            out.append(demo)
        return jsonify({"songs": out, "jobs": jobs.active()})

    @app.post("/api/songs")
    def upload():
        f = request.files.get("file")
        if f is None or not f.filename:
            return jsonify({"error": "No file received."}), 400
        name = Path(f.filename).name
        ext = Path(name).suffix.lower()
        if ext not in AUDIO_EXT:
            return jsonify({"error": f"{ext or 'That file type'} is not supported. "
                                     "Use mp3, wav, flac or m4a."}), 400
        uploads.mkdir(parents=True, exist_ok=True)
        sid = f"{_slug(Path(name).stem)}-{int(time.time()) % 1000000:06d}"
        tmp = uploads / f"{sid}{ext}"
        f.save(tmp)
        from .audio_io import tag_title

        title = tag_title(tmp) or re.sub(r"\s+", " ", Path(name).stem.replace("_", " ")).strip()
        jobs.submit(sid, tmp, title)
        return jsonify({"id": sid})

    @app.delete("/api/jobs/<sid>")
    def remove_job(sid: str):
        """Take a waiting song out of the queue, or clear a failed one."""
        if jobs.remove(sid) == "running":
            return jsonify({"error": "This song is already being analysed."}), 409
        return jsonify({"ok": True})

    @app.get("/media/<sid>/<name>")
    def media(sid: str, name: str):
        if name not in MEDIA_FILES:
            abort(404)
        d = song_dir(sid)
        if name == "user.json" and not (d / name).exists():
            return jsonify({})
        if name == "analysis.json":
            ensure_current(d)
        return send_from_directory(d, name, max_age=0)

    @app.put("/api/songs/<sid>/user")
    def save_user(sid: str):
        d = song_dir(sid)
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "expected a JSON object"}), 400
        if sid == "demo":
            return jsonify({"ok": True, "saved": False})
        (d / "user.json").write_text(json.dumps(data, indent=1))
        return jsonify({"ok": True, "saved": True})

    @app.delete("/api/songs/<sid>")
    def delete_song(sid: str):
        if sid == "demo":
            return jsonify({"error": "The demo can't be removed."}), 400
        shutil.rmtree(song_dir(sid))
        return jsonify({"ok": True})

    return app


def serve(port: int = 8642, open_browser: bool = True, library: Path | None = None) -> None:
    import socket

    from werkzeug.serving import make_server

    app = create_app(library or ROOT / "library")
    server = None
    # a port below 1024 (80, so the address needs no port) is asked for exactly
    candidates = [port] if port < 1024 else range(port, port + 20)
    for candidate in candidates:
        # macOS lets a normal user take a port below 1024 only on every interface;
        # requests from other machines are then refused by only_this_computer
        for host in ("127.0.0.1", "0.0.0.0") if candidate < 1024 else ("127.0.0.1",):
            try:
                server = make_server(host, candidate, app, threaded=True)
                port = candidate
                break
            except (OSError, SystemExit, socket.error):
                continue
        if server is not None:
            break
    if server is None:
        raise SystemExit(f"Port {port} is taken or not allowed." if port < 1024
                         else f"No free port between {port} and {port + 19}.")
    url = "http://localhost" + ("" if port == 80 else f":{port}")
    print(f"\n  Swara Lens is running at {url}\n  Press Ctrl+C to stop.\n", flush=True)
    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  Stopped.")

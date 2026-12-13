"""ReelFetch — a local YouTube video/audio downloader with an iOS-style UI."""

from __future__ import annotations

import json
import os
import shutil
import threading
import time
import traceback
import uuid
import webbrowser
from pathlib import Path
from typing import Any

import yt_dlp
from flask import Flask, jsonify, request, send_file, send_from_directory

BASE_DIR = Path(__file__).resolve().parent
DOWNLOAD_DIR = BASE_DIR / "downloads"
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
HISTORY_FILE = DOWNLOAD_DIR / "history.json"

MAX_CONCURRENT = 2
VALID_FORMATS = {"mp4", "mp3", "both"}
VALID_QUALITY = {
    "mp4": {"best", "1080p", "720p"},
    "mp3": {"320", "128"},
    "both": {"best", "1080p", "720p"},
}

app = Flask(__name__, static_folder="static")
app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024

jobs: dict[str, dict[str, Any]] = {}
jobs_lock = threading.Lock()
slots = threading.Semaphore(MAX_CONCURRENT)
_last_save: dict[str, float] = {}


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #
def serialize(job: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in job.items() if not k.startswith("_")}


def save_history() -> None:
    with jobs_lock:
        data = [serialize(j) for j in jobs.values()]
    payload = json.dumps(data, indent=2, ensure_ascii=False)
    last_error: Exception | None = None
    for attempt in range(8):
        tmp = HISTORY_FILE.with_name(
            f".history.{os.getpid()}.{threading.get_ident()}.{attempt}.tmp"
        )
        try:
            tmp.write_text(payload, encoding="utf-8")
            os.replace(tmp, HISTORY_FILE)
            return
        except PermissionError as exc:
            last_error = exc
            time.sleep(0.05 * (attempt + 1))
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
        except OSError as exc:
            last_error = exc
            time.sleep(0.05 * (attempt + 1))
    if last_error is not None:
        print(f"warning: could not save history: {last_error}")


def maybe_save(job: dict[str, Any], force: bool = False) -> None:
    now = time.time()
    if force or now - _last_save.get(job["id"], 0) > 3:
        _last_save[job["id"]] = now
        save_history()


def set_job(job: dict[str, Any], **fields: Any) -> None:
    job.update(fields)
    job["updated_at"] = time.time()
    maybe_save(job)


def fmt_size(num: float | int | None) -> str:
    if not num:
        return "0 MB"
    value = float(num)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1024 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} GB"


def fmt_speed(bytes_per_sec: float | None) -> str:
    if not bytes_per_sec:
        return ""
    return fmt_size(bytes_per_sec) + "/s"


def fmt_eta(seconds: float | None) -> str:
    if seconds is None or seconds < 0:
        return ""
    seconds = int(seconds)
    minutes, secs = divmod(seconds, 60)
    if minutes >= 60:
        hours, minutes = divmod(minutes, 60)
        return f"{hours}:{minutes:02d}:{secs:02d}"
    return f"{minutes}:{secs:02d}"


def fmt_duration(seconds: float | int | None) -> str:
    if not seconds:
        return "—"
    seconds = int(seconds)
    minutes, secs = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def clean_error(exc: Exception) -> str:
    msg = str(exc).strip()
    for marker in ("ERROR: ", "error: "):
        if marker in msg:
            msg = msg.split(marker)[-1]
    msg = msg.replace("\n", " ").strip()
    return msg[:500] or "Something went wrong."


def pick_file(directory: Path, suffix: str) -> Path | None:
    suffix = suffix.lower()
    for p in sorted(directory.iterdir(), key=lambda x: x.stat().st_size, reverse=True):
        if p.is_file() and p.suffix.lower() == suffix and p.stat().st_size > 0:
            return p
    return None


def cleanup_temp(directory: Path) -> None:
    for p in directory.iterdir():
        if p.name.endswith((".part", ".ytdl", ".temp")) or ".part" in p.name:
            try:
                p.unlink()
            except OSError:
                pass


def get_info(url: str) -> dict[str, Any]:
    opts = {
        "quiet": True,
        "no_warnings": True,
        "skip_download": True,
        "noplaylist": True,
    }
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
    if info and info.get("_type") == "playlist":
        entries = info.get("entries") or []
        info = entries[0] if entries else {}
    return info or {}


def apply_metadata(job: dict[str, Any], info: dict[str, Any]) -> None:
    job["title"] = info.get("title") or job.get("title") or "Video"
    job["uploader"] = info.get("uploader") or info.get("channel") or ""
    job["duration"] = info.get("duration")
    job["thumbnail"] = info.get("thumbnail") or ""


def video_selector(quality: str) -> str:
    height = {"1080p": 1080, "720p": 720}.get(quality)
    base = "bv*[ext=mp4]"
    if height:
        base += f"[height<={height}]"
    return f"{base}+ba[ext=m4a]/b[ext=mp4]/b"


def build_opts(job: dict[str, Any], directory: Path, audio: bool) -> dict[str, Any]:
    opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "progress_hooks": [make_hook(job)],
        "retries": 3,
        "fragment_retries": 3,
        "file_access_retries": 3,
        "continuedl": True,
        "outtmpl": str(directory / "%(title)s [%(id)s].%(ext)s"),
        "merge_output_format": "mp4",
        "no_browser": True,
    }
    if audio:
        opts["format"] = "ba/b"
        opts["postprocessors"] = [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "0" if job["quality"] == "320" else "5",
            }
        ]
    else:
        opts["format"] = video_selector(job["quality"])
    return opts


def make_hook(job: dict[str, Any]) -> Any:
    cap = {"both": 88, "mp3": 92}.get(job["mode"], 95)

    def hook(d: dict[str, Any]) -> None:
        if job["_cancel"].is_set():
            raise RuntimeError("cancelled")
        status = d.get("status")
        if status == "downloading":
            total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            done = d.get("downloaded_bytes") or 0
            if total:
                raw = min(done / total, 1.0)
                set_job(
                    job,
                    progress=int(raw * cap),
                    speed=fmt_speed(d.get("speed")),
                    eta=fmt_eta(d.get("eta")),
                )
            else:
                set_job(job, speed=fmt_speed(d.get("speed")), eta=fmt_eta(d.get("eta")))
        elif status == "finished":
            set_job(job, progress=int(cap * 0.97))

    return hook


def collect_files(job: dict[str, Any], directory: Path, suffixes: set[str]) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    for i, p in enumerate(sorted(directory.iterdir(), key=lambda x: x.name)):
        if p.is_file() and p.suffix.lower() in suffixes and p.stat().st_size > 0:
            files.append(
                {
                    "name": p.name,
                    "size": p.stat().st_size,
                    "kind": p.suffix.lstrip(".").lower(),
                    "url": f"/api/jobs/{job['id']}/file/{i}",
                }
            )
    return files


def extract_mp3(video: Path, destination: Path, bitrate: str) -> None:
    cmd = [
        "ffmpeg",
        "-y",
        "-loglevel",
        "error",
        "-i",
        str(video),
        "-vn",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        str(destination),
    ]
    result = shutil.which("ffmpeg")
    if not result:
        raise RuntimeError("ffmpeg was not found on this computer.")
    completed = subprocess_run(cmd)
    if completed.returncode != 0:
        raise RuntimeError("Audio conversion failed.")


def subprocess_run(cmd: list[str]):
    import subprocess

    return subprocess.run(cmd, capture_output=True, text=True)


# --------------------------------------------------------------------------- #
# worker
# --------------------------------------------------------------------------- #
class Cancelled(Exception):
    pass


def run_job(job: dict[str, Any]) -> None:
    jid = job["id"]
    job_dir = DOWNLOAD_DIR / jid
    job_dir.mkdir(parents=True, exist_ok=True)
    job["_dir"] = job_dir
    job["_cancel"] = threading.Event()

    try:
        with slots:
            if job["_cancel"].is_set():
                raise Cancelled()
            set_job(job, status="resolving", stage="Checking the link…", progress=0, speed="", eta="")
            info = get_info(job["url"])
            apply_metadata(job, info)
            if job["_cancel"].is_set():
                raise Cancelled()

            if job["mode"] == "mp3":
                set_job(job, status="downloading", stage="Getting the audio…", progress=2)
                with yt_dlp.YoutubeDL(build_opts(job, job_dir, audio=True)) as ydl:
                    ydl.download([job["url"]])
                cleanup_temp(job_dir)
                mp3 = pick_file(job_dir, ".mp3")
                if not mp3:
                    raise RuntimeError("No audio file was produced.")
                files = collect_files(job, job_dir, {".mp3"})
                set_job(job, status="done", stage="Ready", progress=100, speed="", eta="", files=files)

            elif job["mode"] == "both":
                set_job(job, status="downloading", stage="Downloading video…", progress=2)
                with yt_dlp.YoutubeDL(build_opts(job, job_dir, audio=False)) as ydl:
                    ydl.download([job["url"]])
                cleanup_temp(job_dir)
                video = pick_file(job_dir, ".mp4")
                if not video:
                    raise RuntimeError("No video file was produced.")
                set_job(job, status="processing", stage="Creating MP3…", progress=90)
                mp3 = job_dir / f"{video.stem}.mp3"
                extract_mp3(video, mp3, "320k")
                cleanup_temp(job_dir)
                files = collect_files(job, job_dir, {".mp4", ".mp3"})
                set_job(job, status="done", stage="Ready", progress=100, speed="", eta="", files=files)

            else:  # mp4
                set_job(job, status="downloading", stage="Downloading video…", progress=2)
                with yt_dlp.YoutubeDL(build_opts(job, job_dir, audio=False)) as ydl:
                    ydl.download([job["url"]])
                cleanup_temp(job_dir)
                video = pick_file(job_dir, ".mp4") or pick_file(job_dir, ".webm")
                if not video:
                    raise RuntimeError("No video file was produced.")
                files = collect_files(job, job_dir, {video.suffix.lower()})
                set_job(job, status="done", stage="Ready", progress=100, speed="", eta="", files=files)

    except Cancelled:
        job["_cancel"].set()
        set_job(job, status="cancelled", stage="Cancelled", progress=job.get("progress", 0),
                speed="", eta="", error="Download cancelled.")
    except Exception as exc:  # noqa: BLE001
        if job["_cancel"].is_set():
            set_job(job, status="cancelled", stage="Cancelled", speed="", eta="",
                    error="Download cancelled.")
        else:
            traceback.print_exc()
            set_job(job, status="error", stage="Failed", speed="", eta="",
                    error=clean_error(exc))
    finally:
        save_history()


# --------------------------------------------------------------------------- #
# routes
# --------------------------------------------------------------------------- #
@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


def start_job(url: str, mode: str, quality: str) -> tuple[Any, int]:
    job: dict[str, Any] = {
        "id": uuid.uuid4().hex[:12],
        "url": url,
        "mode": mode,
        "quality": quality,
        "status": "queued",
        "stage": "Starting…",
        "progress": 0,
        "speed": "",
        "eta": "",
        "title": "",
        "uploader": "",
        "duration": None,
        "thumbnail": "",
        "files": [],
        "error": "",
        "created_at": time.time(),
        "updated_at": time.time(),
        "finished_at": None,
    }
    with jobs_lock:
        jobs[job["id"]] = job
    threading.Thread(target=run_job, args=(job,), daemon=True).start()
    save_history()
    return jsonify(job=serialize(job)), 202


@app.post("/api/download")
def api_download():
    data = request.get_json(silent=True) or {}
    url = str(data.get("url") or "").strip()
    mode = str(data.get("mode") or "mp4")
    quality = str(data.get("quality") or "best")

    if not url.startswith(("http://", "https://")):
        return jsonify(error="Enter a valid http(s) link."), 400
    if len(url) > 2000:
        return jsonify(error="That link is too long."), 400
    if mode not in VALID_FORMATS:
        return jsonify(error="Unknown format."), 400
    if quality not in VALID_QUALITY[mode]:
        quality = "best" if mode != "mp3" else "320"

    return start_job(url, mode, quality)


@app.get("/api/jobs")
def api_jobs():
    with jobs_lock:
        items = sorted(jobs.values(), key=lambda j: j["created_at"], reverse=True)
    return jsonify(jobs=[serialize(j) for j in items[:100]])


@app.get("/api/jobs/<jid>")
def api_job(jid: str):
    job = jobs.get(jid)
    if not job:
        return jsonify(error="Not found."), 404
    return jsonify(job=serialize(job))


@app.post("/api/jobs/<jid>/retry")
def api_retry(jid: str):
    old = jobs.get(jid)
    if not old:
        return jsonify(error="Not found."), 404
    if old["status"] in {"downloading", "processing", "resolving", "queued"}:
        return jsonify(error="Wait for the current download to finish."), 409
    return start_job(old["url"], old["mode"], old["quality"])


@app.delete("/api/jobs/<jid>")
def api_delete(jid: str):
    job = jobs.get(jid)
    if not job:
        return jsonify(error="Not found."), 404
    cancel = job.get("_cancel")
    if cancel:
        cancel.set()
    job_dir = DOWNLOAD_DIR / jid
    if job_dir.exists():
        shutil.rmtree(job_dir, ignore_errors=True)
    with jobs_lock:
        jobs.pop(jid, None)
    save_history()
    return jsonify(ok=True)


@app.get("/api/jobs/<jid>/file/<int:index>")
def api_file(jid: str, index: int):
    job = jobs.get(jid)
    if not job:
        return jsonify(error="Not found."), 404
    files = job.get("files") or []
    if index < 0 or index >= len(files):
        return jsonify(error="Not found."), 404
    path = DOWNLOAD_DIR / jid / files[index]["name"]
    if not path.exists():
        return jsonify(error="File is no longer available."), 404
    inline = request.args.get("inline") == "1"
    return send_file(
        path,
        as_attachment=not inline,
        download_name=files[index]["name"],
        conditional=True,
    )


@app.post("/api/clear")
def api_clear():
    with jobs_lock:
        job_ids = list(jobs.keys())
    for jid in job_ids:
        job = jobs.get(jid)
        if job and job.get("_cancel"):
            job["_cancel"].set()
        shutil.rmtree(DOWNLOAD_DIR / jid, ignore_errors=True)
    with jobs_lock:
        jobs.clear()
    save_history()
    return jsonify(ok=True)


@app.get("/api/system")
def api_system():
    ffmpeg = shutil.which("ffmpeg")
    ffmpeg_version = ""
    if ffmpeg:
        try:
            import subprocess

            out = subprocess.run([ffmpeg, "-version"], capture_output=True, text=True, timeout=5)
            ffmpeg_version = out.stdout.splitlines()[0] if out.stdout else ""
        except Exception:  # noqa: BLE001
            pass
    return jsonify(
        yt_dlp_version=yt_dlp.version.__version__,
        ffmpeg_version=ffmpeg_version,
        ffmpeg_path=ffmpeg or "",
        downloads_path=str(DOWNLOAD_DIR),
        max_concurrent=MAX_CONCURRENT,
    )


# --------------------------------------------------------------------------- #
# startup
# --------------------------------------------------------------------------- #
def load_history() -> None:
    if not HISTORY_FILE.exists():
        return
    try:
        data = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return
    if not isinstance(data, list):
        return
    for item in data:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        jid = item["id"]
        job_dir = DOWNLOAD_DIR / jid
        valid_files = []
        for f in item.get("files") or []:
            if (job_dir / f["name"]).exists():
                valid_files.append(f)
        status = item.get("status")
        if status == "done" and valid_files:
            item["files"] = valid_files
        elif status == "done":
            item["status"] = "error"
            item["error"] = "Previous download is no longer on disk."
            item["files"] = []
        elif status in {"queued", "resolving", "downloading", "processing"}:
            item["status"] = "error"
            item["error"] = "Previous download was interrupted."
            item["files"] = []
        item["_dir"] = job_dir
        item["_cancel"] = threading.Event()
        jobs[jid] = item
    save_history()


def main() -> None:
    load_history()
    port = 8765
    for candidate in range(8765, 8776):
        try:
            test = __import__("socket").socket()
            test.bind(("127.0.0.1", candidate))
            test.close()
            port = candidate
            break
        except OSError:
            continue

    print(f"\n  ReelFetch is running at  http://127.0.0.1:{port}\n  Press Ctrl+C to stop.\n")

    def open_browser() -> None:
        time.sleep(1.2)
        try:
            webbrowser.open(f"http://127.0.0.1:{port}")
        except Exception:  # noqa: BLE001
            pass

    threading.Thread(target=open_browser, daemon=True).start()
    app.run(host="127.0.0.1", port=port, threaded=True, debug=False)


if __name__ == "__main__":
    main()

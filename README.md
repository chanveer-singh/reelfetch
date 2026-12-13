# ReelFetch

An iOS-style YouTube downloader that runs locally on your computer. Paste a link,
pick **Video (MP4)**, **Audio (MP3)**, or **Both**, and download. Nothing is uploaded
to a server — the app is a local Flask + yt-dlp service bound to `127.0.0.1`.

![ReelFetch](docs/screenshot.png)

## What it does

- **MP4 video** — best available, 1080p, or 720p
- **MP3 audio** — 320 kbps or 128 kbps
- **Both** — downloads the MP4 once and extracts the MP3 from it (no second download)
- Live progress bar with speed and ETA, plus cancel and retry
- Library of past downloads with inline playback for video
- Light / dark / system appearance, iOS-style layout, status bar, tab bar, and sheets
- Resumable downloads and automatic retries (yt-dlp retries + fragment retries)
- Two concurrent downloads max, so YouTube connections stay polite and stable

## Requirements

- Python 3.10+
- [ffmpeg](https://ffmpeg.org/) (needed for MP3 conversion and merging)
- Internet access for YouTube

Install ffmpeg:

- **Windows:** `winget install Gyan.FFmpeg` or download a build from https://www.gyan.dev/ffmpeg/builds/
- **macOS:** `brew install ffmpeg`
- **Linux:** `sudo apt install ffmpeg`

## Run it

Windows — double-click `run.bat` (it creates the virtual environment on first run):

```
run.bat
```

macOS / Linux:

```
./start.sh
```

Or manually:

```bash
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Then open **http://127.0.0.1:8765** (the app opens it automatically). If the port is
busy, ReelFetch picks the next free port and prints it.

Downloaded files and history are stored in `downloads/` next to `app.py`.

## How it works

- `app.py` — Flask API, yt-dlp worker threads, progress hooks, file serving
- `static/index.html`, `static/css/app.css`, `static/js/app.js` — the iOS-style front end
- yt-dlp resolves the video and downloads the best matching formats
- MP3 jobs use yt-dlp's `FFmpegExtractAudio` post-processor
- "Both" downloads the MP4, then runs ffmpeg to copy the audio track into a 320 kbps MP3
- Jobs are persisted in `downloads/history.json`; finished files are kept until you clear history

## Privacy

Everything runs on your machine. The app listens on `127.0.0.1` only and does not
send your links or downloads to any third party.

## Please download responsibly

Only download videos you own or have permission to download, and obey YouTube's
Terms of Service and the copyright laws where you are.
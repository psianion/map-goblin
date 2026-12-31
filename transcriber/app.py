"""Speech to text for the bot's voice transcripts: one Ogg file in, timed text out.

GET  /health      {"ready": bool, "model": bool}
POST /transcribe  the Ogg file as the body -> {"duration": s, "segments": [{"start", "end", "text"}]}

Reached only from inside the compose network, so it has no sign-in and publishes no port.
"""

import gc
import io
import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import av
import ctranslate2
import numpy as np
from faster_whisper import WhisperModel

PORT = 8790
MODELS = Path("/models")
MODEL = MODELS / "apex-ct2"
SOURCE = "Oriserve/Whisper-Hindi2Hinglish-Apex"
REVISION = "f3214eed20b4e4d4144e739982d911f87b9cb223"
RATE = 16_000
# Less speech than this is a cough or a key press, and the model would invent words for it.
MIN_SPEECH_S = 0.3
# The model leaves the graphics card this long after the last file.
IDLE_S = 60

DEVICE, PRECISION = ("cuda", "float16") if ctranslate2.get_cuda_device_count() else ("cpu", "int8")

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", stream=sys.stdout)
log = logging.getLogger("transcriber")


class Speech:
    """The model, loaded by the first file and dropped again when nobody needs it."""

    def __init__(self):
        self.lock = threading.Lock()  # one file at a time: there is one card
        self.model = None
        self.used = 0.0
        threading.Thread(target=self.unload_when_idle, daemon=True).start()

    def transcribe(self, samples):
        with self.lock:
            if self.model is None:
                log.info("loading the model on %s (%s)", DEVICE, PRECISION)
                self.model = WhisperModel(str(MODEL), device=DEVICE, compute_type=PRECISION)
            try:
                found, info = self.model.transcribe(
                    samples,
                    language="en",  # what this model writes Roman-letter Hindi under
                    task="transcribe",
                    vad_filter=True,
                    condition_on_previous_text=False,
                )
                if info.duration_after_vad < MIN_SPEECH_S:
                    return []
                return [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in found]
            finally:
                self.used = time.monotonic()

    def unload_when_idle(self):
        while True:
            time.sleep(5)
            with self.lock:
                if self.model is not None and time.monotonic() - self.used > IDLE_S:
                    self.model = None
                    gc.collect()
                    log.info("idle, model unloaded")


def decode(ogg):
    """16 kHz mono float samples. Decoded here rather than by faster-whisper, whose own reader
    does not work with this version of PyAV."""
    resampler = av.AudioResampler(format="flt", layout="mono", rate=RATE)
    parts = []
    with av.open(io.BytesIO(ogg)) as sound:
        for frame in sound.decode(audio=0):
            parts += resampler.resample(frame)
    parts += resampler.resample(None)
    if not parts:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate([part.to_ndarray() for part in parts], axis=1)[0]


def prepare_model():
    """First start only: download the public model and convert it to the format the service runs.
    In a process of its own, so PyTorch's memory is given back when it is done."""
    if MODEL.exists():
        return
    log.info("no model yet: downloading %s and converting it. This happens once and takes a few minutes", SOURCE)
    download, partial = MODELS / ".download", MODELS / ".apex-ct2.partial"
    done = subprocess.run(
        ["ct2-transformers-converter", "--model", SOURCE, "--revision", REVISION, "--output_dir", str(partial)]
        + ["--copy_files", "tokenizer.json", "preprocessor_config.json", "--quantization", "float16", "--force"],
        env={**os.environ, "HF_HOME": str(download)},
    )
    if done.returncode:
        log.error("the model could not be prepared; starting over in a minute")
        time.sleep(60)
        os._exit(1)  # the container restarts, and a finished download is not fetched again
    partial.rename(MODEL)
    shutil.rmtree(download, ignore_errors=True)
    log.info("model ready")


speech = Speech()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/health":
            return self.reply(404, {"error": "not found"})
        present = MODEL.exists()
        self.reply(200, {"ready": present, "model": present})

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        if self.path != "/transcribe":
            return self.reply(404, {"error": "not found"})
        if not MODEL.exists():
            return self.reply(503, {"error": "the model is not ready yet"})
        try:
            samples = decode(body)
        except (av.error.FFmpegError, IndexError) as error:
            log.warning("unreadable file: %s", error)
            return self.reply(422, {"error": "not a sound file"})
        started = time.monotonic()
        try:
            segments = speech.transcribe(samples) if samples.size else []
        except Exception:
            log.exception("transcription failed")
            return self.reply(500, {"error": "transcription failed"})
        duration = round(samples.size / RATE, 2)
        log.info("%.1f s of sound, %d segments, took %.1f s", duration, len(segments), time.monotonic() - started)
        self.reply(200, {"duration": duration, "segments": segments})

    def reply(self, status, body):
        data = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass  # one line per file above says more than one per request


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    threading.Thread(target=prepare_model, daemon=True).start()
    log.info("listening, transcribing on %s", DEVICE)
    ThreadingHTTPServer(("", PORT), Handler).serve_forever()

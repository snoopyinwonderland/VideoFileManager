"""Small, on-demand audio envelopes. Never decode an entire recording into RAM."""
import hashlib
import math
from pathlib import Path
import numpy as np
import engine as E
import durable_storage

RATE = 8000
MAX_SECONDS = 120


def envelope(samples, seconds, bins):
    # Fixed time bins retain silence and audio delay rather than stretching audio to fit.
    samples = np.nan_to_num(np.asarray(samples, dtype=np.float32), nan=0, posinf=0, neginf=0)
    edges = np.linspace(0, round(seconds * RATE), bins + 1).astype(int)
    values = []
    for a, b in zip(edges[:-1], edges[1:]):
        part = samples[a:min(b, len(samples))]
        rms = float(np.sqrt(np.mean(part.astype(np.float64) ** 2))) if len(part) else 0
        # A fixed -60..0 dB scale; no per-window normalization of quiet material.
        values.append(round(max(0, min(1, (20 * math.log10(max(rms, 1e-6)) + 60) / 60)), 4))
    return values


def waveform(path, start, seconds, bins=1200):
    if not all(math.isfinite(v) for v in (start, seconds)) or start < 0 or not .05 <= seconds <= MAX_SECONDS:
        raise ValueError('소리 막대는 한 번에 최대 120초까지 읽습니다. 타임라인을 확대하세요.')
    if not isinstance(bins, int) or not 20 <= bins <= 2400:
        raise ValueError('소리 막대의 해상도를 확인하세요.')
    stat = Path(path).stat()
    identity = f'wave-v1|{Path(path).resolve()}|{stat.st_size}|{stat.st_mtime_ns}|{start:.6f}|{seconds:.6f}|{bins}'
    cache = E.DATA / 'cache' / ('wave-' + hashlib.sha256(identity.encode()).hexdigest()[:32] + '.json')
    if cache.exists():
        return durable_storage.read_json(cache)
    # Respect the same single media worker as analysis and export, including races.
    if not E.ACTIVE.acquire(blocking=False):
        raise ValueError('탐색·저장 작업 중에는 새 소리 막대 읽기를 쉽니다. 작업 후 다시 눌러 주세요.')
    try:
        info = E.metadata(path)
        if start >= info['duration'] or start + seconds > info['duration'] + .05:
            raise ValueError('소리 막대 범위가 원본 영상 길이를 벗어났습니다.')
        seconds = min(seconds, info['duration'] - start)
        if info.get('has_audio'):
            raw = E.command(['-ss', start, '-i', path, '-t', seconds, '-map', '0:a:0', '-vn',
                             '-ac', '1', '-ar', RATE, '-af', 'aresample=async=1:first_pts=0',
                             '-f', 'f32le', 'pipe:1'], timeout=60)
            values = envelope(np.frombuffer(raw, dtype=np.float32), seconds, bins)
        else:
            values = [0] * bins
        result = {'start': start, 'duration': seconds, 'values': values,
                  'has_audio': info.get('has_audio', False), 'scale': 'rms_db_minus60_to_0'}
        E.save_json(cache, result)
        return result
    finally:
        E.ACTIVE.release()

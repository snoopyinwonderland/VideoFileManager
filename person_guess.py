"""Small, conservative face-only preflight across already enrolled people."""
import math
import time
import subprocess

import engine as E


def sample_times(start, end):
    if not math.isfinite(start + end) or start < 0 or end - start < 2:
        raise ValueError('추정할 시작·끝 위치를 확인하세요. 최소 2초가 필요합니다.')
    end = min(end, start + 300)
    fractions = (.01, .025, .05, .08, .13, .2, .3, .42, .55, .7, .85, .98)
    return [round(start + (end - start) * f, 3) for f in fractions]


def summarize(references, observations, thresholds=None):
    """One vote per sampled image, regardless of the number of faces in it."""
    thresholds = thresholds or {}
    candidates = []
    for ref in references:
        threshold = max(.48, float(thresholds.get(ref['name'], {}).get('face_threshold', .42)))
        hits = [(t, scores[ref['id']]) for t, scores in observations
                if scores.get(ref['id'], -1) >= threshold]
        if not hits:
            continue
        values = sorted(score for _, score in hits)
        candidates.append({'id': ref['id'], 'name': ref['name'], 'hits': len(hits),
                           'score': round(values[len(values) // 2], 4),
                           'threshold': threshold, 'first_seen': hits[0][0],
                           'last_seen': hits[-1][0]})
    candidates.sort(key=lambda c: (-c['hits'], -c['score'], c['name']))
    choice = None
    if candidates:
        top = candidates[0]
        enough = (top['hits'] >= 3 and top['last_seen'] - top['first_seen'] >= 2
                  and top['score'] >= max(.53, top['threshold'] + .03))
        # Shared presenters and near-duplicate reference names require a human choice.
        rival = next(iter(candidates[1:]), None)
        ambiguous = rival and (rival['hits'] >= max(2, top['hits'] * .6)
                               or (rival['score'] >= top['score'] - .07
                                   and rival['hits'] >= 2))
        if enough and not ambiguous:
            choice = top['id']
    return {'selected': choice, 'candidates': candidates[:5], 'sampled': len(observations)}


def guess(path, start=0, end=None, thresholds=None):
    # Share the normal work lock: never compete with scanning or export, even across tabs.
    if not E.ACTIVE.acquire(blocking=False):
        raise ValueError('진행 중인 탐색·저장이 끝난 뒤 인물을 추정하세요.')
    try:
        references = [p for p in E.profiles() if p.get('face')]
        if not references:
            raise ValueError('먼저 인물의 참고 얼굴을 등록하세요.')
        info = E.metadata(path)
        end = info['duration'] if end is None else end
        if end > info['duration'] + .001:
            raise ValueError('추정 범위가 원본 영상 길이를 벗어났습니다.')
        positions = sample_times(float(start), float(min(end, info['duration'])))
        if not E.AI_LOCK.acquire(blocking=False):
            raise ValueError('다른 얼굴 인식 작업이 끝난 뒤 다시 누르세요.')
        try:
            model = E.models()
            vectors = {p['id']: E.normalized(E.np.asarray(p['face'], E.np.float32))
                       for p in references}
            observations = []
            deadline = time.monotonic() + 45
            failed = 0
            for position in positions:
                remaining = deadline - time.monotonic()
                if remaining < 1:
                    break
                try:
                    raw = E.command(['-ss', position, '-i', path, '-map', '0:v:0',
                                     '-frames:v', '1', '-vf', E.FRAME_FILTER,
                                     '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1'],
                                    timeout=min(12, remaining))
                    image = E.cv2.imdecode(E.np.frombuffer(raw, E.np.uint8), E.cv2.IMREAD_COLOR)
                    if image is None:
                        failed += 1
                        continue
                except (ValueError, subprocess.TimeoutExpired):
                    failed += 1
                    continue
                scores = {}
                for face in model.faces(image):
                    vector = model.face_vector(image, face)
                    for ident, reference in vectors.items():
                        score = float(vector @ reference)
                        if math.isfinite(score):
                            scores[ident] = max(scores.get(ident, -1), score)
                observations.append((position, scores))
            result = summarize(references, observations, thresholds)
            result.update(start=start, end=min(end, start + 300), planned=len(positions), failed=failed)
            return result
        finally:
            E.AI_LOCK.release()
    finally:
        E.ACTIVE.release()

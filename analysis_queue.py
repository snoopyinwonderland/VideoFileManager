"""Durable sequential analysis queue. Export is always an explicit later action."""
import copy
import threading
import time
import uuid

import durable_storage
import engine as E


class AnalysisQueue:
    def __init__(self, path):
        self.path = path
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.closed = False
        self.thread = None
        self.data = durable_storage.read_json(path) if path.exists() or path.with_suffix(path.suffix+'.bak').exists() else {'version': 1, 'running': False, 'items': []}
        # A guessing request has no persistent work to resume; try its small preflight again.
        for item in self.data['items']:
            # Old queues did not distinguish an imported file from an explicit
            # scan request. Preserve active work, but leave other old files idle.
            item.setdefault('requested', item['status'] in ('running', 'launching', 'guessing'))
            if item['status'] == 'guessing':
                item['status'] = 'waiting'

    def save(self):
        E.save_json(self.path, self.data)

    def _item(self, ident):
        item = next((x for x in self.data['items'] if x['id'] == ident), None)
        if item is None:
            raise ValueError('대기열 항목을 찾을 수 없습니다.')
        return item

    def add(self, records):
        with self.lock:
            if len(self.data['items']) + len(records) > 200:
                raise ValueError('대기열은 최대 200개입니다. 완료된 항목을 목록에서 제외해 주세요.')
            added = skipped = 0
            for record in records:
                key = (record['path'].casefold(), record['profile'], record['options'])
                duplicate = any((x['path'].casefold(), x['profile'], x['options']) == key
                                and x['status'] in ('waiting', 'launching', 'guessing', 'running', 'paused')
                                for x in self.data['items'])
                if duplicate:
                    skipped += 1
                    continue
                self.data['items'].append({**copy.deepcopy(record), 'id': uuid.uuid4().hex,
                                           'status': 'waiting', 'requested': False,
                                           'created': time.time(), 'message': '대기 중 · 이 영상의 탐색 버튼을 누르면 작업합니다.'})
                added += 1
            self.save()
        self.wake.set()
        return {'added': added, 'skipped': skipped, 'queue': self.snapshot()}

    def control(self, command):
        with self.lock:
            if command == 'start':
                if not any(x.get('requested') and x['status'] in ('waiting', 'paused', 'running', 'launching', 'guessing')
                           for x in self.data['items']):
                    raise ValueError('작업할 영상의 탐색 버튼을 먼저 누르세요.')
                self.data['running'] = True
            elif command in ('pause', 'stop'):
                self.data['running'] = False
                if command == 'stop':
                    for item in self.data['items']:
                        job = E.JOBS.get(item.get('job_id'))
                        if job and job['status'] == 'running':
                            job['pause'] = True
            else:
                raise ValueError('지원하지 않는 대기열 명령입니다.')
            self.save()
        self.wake.set()
        return self.snapshot()

    def update(self, ident, command, profile=None, name=None):
        with self.lock:
            item = self._item(ident)
            if item['status'] in ('running', 'guessing', 'launching'):
                raise ValueError('처리 중인 항목은 먼저 대기열을 일시정지하세요.')
            if command == 'remove':
                self.data['items'].remove(item)
            elif command in ('scan', 'unrequest'):
                if item['status'] not in ('waiting', 'paused'):
                    raise ValueError('대기 중이거나 중간 저장된 영상만 탐색을 요청할 수 있습니다.')
                item['requested'] = command == 'scan'
                item['message'] = '탐색 요청됨 · 순서대로 처리합니다.' if item['requested'] else '대기 중 · 탐색 요청하지 않음'
                if item['requested']:
                    self.data['running'] = True
            elif command == 'retry':
                if item['status'] not in ('error', 'needs_person', 'cancelled'):
                    raise ValueError('오류·확인 필요·중지된 항목만 다시 대기시킬 수 있습니다.')
                item.update(status='waiting', requested=False, message='다시 대기 중 · 탐색 버튼을 누르세요.')
                for key in ('job_id', 'resolved_profile', 'candidates', 'count', 'progress'):
                    item.pop(key, None)
            elif command == 'person':
                if item['status'] == 'complete':
                    raise ValueError('완료된 결과의 대상은 바꾸지 않습니다. 새 작업으로 추가하세요.')
                item.update(profile=profile, person=name, status='waiting', requested=False, message='대상 인물 지정 · 탐색 버튼을 누르세요.')
                for key in ('job_id', 'resolved_profile', 'candidates', 'count', 'progress'):
                    item.pop(key, None)
            elif command in ('up', 'down'):
                index = self.data['items'].index(item)
                other = index + (-1 if command == 'up' else 1)
                if 0 <= other < len(self.data['items']):
                    if self.data['items'][other]['status'] in ('running', 'guessing', 'launching'):
                        raise ValueError('처리 중인 항목을 지나서 순서를 바꿀 수 없습니다.')
                    self.data['items'][index], self.data['items'][other] = self.data['items'][other], item
            else:
                raise ValueError('지원하지 않는 대기열 명령입니다.')
            self.save()
        self.wake.set()
        return self.snapshot()

    def _reconcile(self):
        changed = False
        for item in self.data['items']:
            if item['status'] not in ('running', 'launching', 'paused') or not item.get('job_id'):
                continue
            try:
                job = E.get_job(item['job_id'])
            except FileNotFoundError:
                if item['status'] == 'launching':
                    item['status'] = 'waiting'; changed = True
                    continue
                item.update(status='error', requested=False, message='작업 기록을 읽지 못했습니다. 원본과 기록은 삭제하지 않았습니다.')
                changed = True
                continue
            except (OSError, ValueError):
                item.update(status='error', requested=False, message='작업 기록을 읽지 못했습니다. 원본과 다른 결과는 보존했습니다.')
                changed = True
                continue
            status = job['status']
            if status == 'running':
                item.update(status='running', progress=job.get('progress', 0), message=job.get('message', '탐색 중'))
            elif status == 'complete':
                item.update(status='complete', requested=False, progress=100, count=len(job.get('segments', [])),
                            person=job.get('person', item.get('person')), message='탐색 완료 · 결과 보관됨')
                changed = True
            elif status in ('paused', 'cancelled'):
                if item['status'] != status:
                    item.update(status=status, message=job.get('message', '중간 저장됨'))
                    if status == 'cancelled':item['requested'] = False
                    changed = True
            else:
                item.update(status='error', requested=False, message=job.get('message', '작업을 다시 확인해 주세요.'))
                changed = True
        return changed

    def snapshot(self):
        with self.lock:
            if self._reconcile():
                self.save()
            items = copy.deepcopy(self.data['items'])
            active = next((x['id'] for x in items if x['status'] in ('running', 'launching', 'guessing')), None)
            return {'running': self.data['running'], 'active': active, 'items': items}

    def tick(self):
        preflight = None
        with self.lock:
            changed = self._reconcile()
            if changed:
                self.save()
            if self.closed or not self.data['running']:
                return
            if any(x['status'] in ('running', 'guessing', 'launching') for x in self.data['items']) or E.ACTIVE.locked():
                return
            item = next((x for x in self.data['items'] if x.get('requested') and x['status'] in ('waiting', 'paused')), None)
            if item is None:
                self.data['running'] = False; self.save()
                return
            if item['status'] == 'paused' and item.get('job_id'):
                try:
                    E.resume_job(item['job_id'])
                    item.update(status='running', message='중간 저장부터 이어서 탐색 중')
                except ValueError as exc:
                    if E.ACTIVE.locked():
                        return
                    item.update(status='error', requested=False, message=str(exc))
                self.save()
                return
            if item['profile'] == 'auto' and not item.get('resolved_profile'):
                item.update(status='guessing', message='등록된 얼굴로 대상 인물 추정 중')
                self.save(); preflight = copy.deepcopy(item)
            else:
                self._launch(item)
        if preflight is not None:
            self._guess(preflight)

    def _guess(self, record):
        import person_guess
        try:
            options = record['options']
            result = person_guess.guess(record['path'], options.get('start', 0), options.get('end'), record['thresholds'])
            with self.lock:
                item = self._item(record['id'])
                if self.closed or not self.data['running']:
                    item.update(status='waiting', message='인물 추정 대기 중')
                elif result['selected']:
                    selected = next(c for c in result['candidates'] if c['id'] == result['selected'])
                    item.update(status='waiting', resolved_profile=selected['id'], person=selected['name'],
                                message='대상 추정 완료 · 탐색 대기 중')
                else:
                    item.update(status='needs_person', requested=False, candidates=result['candidates'], message='대상 인물을 확실히 추정하지 못했습니다. 인물을 직접 선택한 뒤 탐색을 누르세요.')
                self.save()
        except Exception as exc:
            with self.lock:
                item = self._item(record['id'])
                if E.ACTIVE.locked():
                    item.update(status='waiting', message='다른 작업이 끝나면 인물을 추정합니다.')
                else:
                    item.update(status='error', requested=False, message=str(exc))
                self.save()

    def _launch(self, item):
        ident = item.get('job_id') or uuid.uuid4().hex
        profile = item.get('resolved_profile') or item['profile']
        reference = next((p for p in E.profiles() if p['id'] == profile), None)
        if reference is None:
            item.update(status='needs_person', requested=False, message='등록된 인물을 찾을 수 없습니다. 대상을 다시 선택하세요.')
            self.save(); return
        settings = item['thresholds'].get(reference['name'], {})
        payload = {**item['options'], 'path': item['path'], 'profile': profile,
                   'face_threshold': settings.get('face_threshold', .42),
                   'voice_threshold': settings.get('voice_threshold', .8), 'queue_entry': item['id']}
        item.update(job_id=ident, status='launching', person=reference['name'])
        # Commit the ID before creating work, so a crash cannot silently create a duplicate scan.
        self.save()
        try:
            E.create_job('analysis', payload, E.analyze, ident=ident)
            item.update(status='running', message='탐색 준비 중')
        except ValueError as exc:
            waiting = E.ACTIVE.locked()
            item.update(status='waiting' if waiting else 'error', requested=waiting, message=str(exc))
        self.save()

    def start_worker(self):
        if self.thread and self.thread.is_alive():
            return
        def run():
            while not self.closed:
                try:
                    self.tick()
                except Exception as exc:
                    with self.lock:
                        self.data['running'] = False
                        self.save()
                    with (E.DATA/'queue-error.log').open('a', encoding='utf-8') as log:
                        log.write(time.strftime('%Y-%m-%d %H:%M:%S')+' '+repr(exc)+'\n')
                self.wake.wait(1); self.wake.clear()
        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()

    def close(self):
        with self.lock:
            self.closed = True
            self.data['running'] = False
            self.save()
        self.wake.set()

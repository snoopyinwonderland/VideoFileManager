import { useEffect, useMemo, useRef, useState } from 'react';

const naturalName = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });

function localInputValue(date = new Date()) {
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  return [
    date.getFullYear(), '-', pad(date.getMonth() + 1), '-', pad(date.getDate()),
    'T', pad(date.getHours()), ':', pad(date.getMinutes()), ':', pad(date.getSeconds()),
    '.', pad(date.getMilliseconds(), 3),
  ].join('');
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toLocaleString('ko-KR', { maximumFractionDigits: unit ? 1 : 0 })} ${units[unit]}`;
}

function differenceMs(file) {
  const created = new Date(file.createdAt).getTime();
  const modified = new Date(file.modifiedAt).getTime();
  if (!Number.isFinite(created) || !Number.isFinite(modified)) return null;
  return modified - created;
}

function formatDifference(milliseconds) {
  if (!Number.isFinite(milliseconds)) return '---';
  const sign = milliseconds < 0 ? '\u2212' : '';
  const absolute = Math.abs(milliseconds);
  const seconds = Math.floor(absolute / 1000);
  const ms = absolute % 1000;
  const millisecondsText = `${String(ms).padStart(3, '0')}ms`;
  if (seconds === 0) return `${sign}${millisecondsText}`;
  return `${sign}${String(seconds).padStart(2, '0')}s ${millisecondsText}`;
}

export default function App() {
  const [files, setFiles] = useState([]);
  const [createdAt, setCreatedAt] = useState(localInputValue);
  const [modifiedAt, setModifiedAt] = useState(localInputValue);
  const [autoIncrement, setAutoIncrement] = useState(false);
  const [intervalMs, setIntervalMs] = useState(100);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);

  useEffect(() => window.desktopFiles?.onFiles?.(async (paths) => {
    if (busy) { setError('날짜 변경 작업이 끝난 뒤 다시 전달해 주세요.'); return; }
    try {
      const result = await api('/api/files/resolve', {method:'POST',body:{filePaths:paths}});
      selectFiles(result.files);
      setMessage(`${result.files.length}개 파일을 편집 작업실에서 전달받았습니다.`);
      return true;
    } catch (err) { setError(err.message); }
  }), [busy]);


  const preview = useMemo(() => {
    const created = new Date(createdAt);
    const modified = new Date(modifiedAt);
    const step = Number(intervalMs);
    if (!Number.isFinite(created.getTime()) || !Number.isFinite(modified.getTime())) return [];
    if (autoIncrement && (!Number.isInteger(step) || step < 1)) return [];
    return files.map((file, index) => {
      const offset = autoIncrement ? index * step : 0;
      return {
        ...file,
        nextCreatedAt: localInputValue(new Date(created.getTime() + offset)),
        nextModifiedAt: localInputValue(new Date(modified.getTime() + offset)),
      };
    });
  }, [files, createdAt, modifiedAt, autoIncrement, intervalMs]);

  const canApply = files.length > 0 && preview.length === files.length && !busy;

  async function chooseFiles() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api('/api/files/choose', { method: 'POST' });
      if (result.cancelled) return;
      selectFiles(result.files, { sort: true });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function selectFiles(nextFiles, { sort = false } = {}) {
    const ordered = sort
      ? [...nextFiles].sort((a, b) => naturalName.compare(a.name, b.name))
      : [...nextFiles];
    const selected = ordered.map((file) => ({ ...file, selectedDifferenceMs: differenceMs(file) }));
    setFiles(selected);
    if (selected[0]) {
      setCreatedAt(selected[0].createdAt);
      setModifiedAt(selected[0].modifiedAt);
    }
  }

  function handleDragEnter(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }

  async function handleDrop(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDragActive(false);
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const filePaths = droppedFilePaths(event.dataTransfer.files);
      if (filePaths.length === 0) return;
      const result = await api('/api/files/resolve', {
        method: 'POST',
        body: { filePaths },
      });
      selectFiles(result.files);
      setMessage(`${result.files.length.toLocaleString('ko-KR')}개 파일을 드롭한 순서대로 불러왔습니다.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function applyDates(event) {
    event.preventDefault();
    if (!canApply) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const result = await api('/api/files/dates', {
        method: 'POST',
        body: {
          filePaths: files.map((file) => file.path),
          createdAt,
          modifiedAt,
          autoIncrement,
          intervalMs: Number(intervalMs),
        },
      });
      setFiles((currentFiles) => result.files.map((file) => {
        const selectedFile = currentFiles.find((current) => current.path === file.path);
        return {
          ...file,
          selectedDifferenceMs: selectedFile?.selectedDifferenceMs ?? differenceMs(file),
        };
      }));
      setMessage(`${result.files.length.toLocaleString('ko-KR')}개 파일의 날짜를 변경했습니다.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page-shell">
      <section className="tool-card" aria-labelledby="page-title">
        <header className="tool-header">
          <div className="eyebrow">LOCAL FILE UTILITY</div>
          <h1 id="page-title">파일 날짜 변경</h1>
          <p>여러 파일의 만든 날짜와 수정한 날짜를 밀리초까지 직접 지정합니다.</p>
        </header>

        <div
          className={`file-picker ${files.length ? 'has-file' : ''} ${dragActive ? 'drag-active' : ''}`}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {dragActive && (
            <div className="drop-overlay" aria-hidden="true">
              <strong>파일을 여기에 놓으세요</strong>
              <span>여러 파일도 드롭한 순서대로 불러옵니다</span>
            </div>
          )}
          {files.length ? (
            <>
              <div className="stack-badge" aria-hidden="true">
                <span>{files.length}</span>
                <small>FILES</small>
              </div>
              <div className="file-copy">
                <strong>{files.length.toLocaleString('ko-KR')}개 파일 선택됨</strong>
                <span>{files.slice(0, 3).map((file) => file.name).join(' · ')}</span>
                <small>{formatBytes(files.reduce((sum, file) => sum + file.size, 0))} · 파일명 숫자 순</small>
              </div>
              <button className="secondary-button compact" type="button" onClick={chooseFiles} disabled={busy}>
                다시 선택
              </button>
            </>
          ) : (
            <button className="choose-button" type="button" onClick={chooseFiles} disabled={busy}>
              <span className="plus" aria-hidden="true">+</span>
              <span>
                <strong>{busy ? '파일 창 여는 중…' : '파일 선택'}</strong>
                <small>클릭해서 선택하거나 파일을 여기에 끌어 놓으세요</small>
              </span>
            </button>
          )}
        </div>

        <form onSubmit={applyDates}>
          <div className="date-grid">
            <label>
              <span>만든 날짜·시각</span>
              <input
                type="datetime-local"
                step="0.001"
                value={createdAt}
                onChange={(event) => setCreatedAt(event.target.value)}
                disabled={!files.length || busy}
                required
              />
            </label>
            <label>
              <span>수정한 날짜·시각</span>
              <input
                type="datetime-local"
                step="0.001"
                value={modifiedAt}
                onChange={(event) => setModifiedAt(event.target.value)}
                disabled={!files.length || busy}
                required
              />
            </label>
          </div>

          <div className={`increment-option ${autoIncrement ? 'enabled' : ''}`}>
            <label className="toggle-copy">
              <input
                type="checkbox"
                checked={autoIncrement}
                onChange={(event) => setAutoIncrement(event.target.checked)}
                disabled={!files.length || busy}
              />
              <span className="toggle" aria-hidden="true" />
              <span>
                <strong>파일마다 시각 자동 증가</strong>
                <small>선택한 파일 순서대로 만든 시각과 수정 시각을 함께 이동합니다.</small>
              </span>
            </label>
            {autoIncrement && (
              <label className="interval-input">
                <span>증가 간격</span>
                <div className="number-field">
                  <input
                    type="number"
                    min="1"
                    max="86400000"
                    step="1"
                    value={intervalMs}
                    onChange={(event) => setIntervalMs(event.target.value)}
                    disabled={busy}
                    required
                  />
                  <span>ms</span>
                </div>
              </label>
            )}
          </div>

          {files.length > 0 && (
            <div className="selection-list">
              <div className="preview-title">
                <strong>적용 결과 미리보기</strong>
                <span>{autoIncrement ? `${intervalMs || 0}ms씩 증가` : '모두 같은 날짜·시각'}</span>
              </div>
              <div className="selected-names">
                {preview.slice(0, 5).map((file, index) => (
                  <div key={file.path}>
                    <span>{index + 1}</span>
                    <strong title={file.path}>
                      {file.name}
                      <small className="selected-difference">
                        <em>{'\ucc28:'}</em>
                        <b>{formatDifference(file.selectedDifferenceMs)}</b>
                      </small>
                      <small>{file.nextCreatedAt.replace('T', ' ')} → {file.nextModifiedAt.replace('T', ' ')}</small>
                    </strong>
                  </div>
                ))}
                {files.length > 5 && <small>외 {files.length - 5}개 파일</small>}
              </div>
            </div>
          )}

          <div className="status-area" aria-live="polite">
            {error && <div className="alert error">{error}</div>}
            {message && <div className="alert success">{message}</div>}
          </div>

          <div className="actions">
            <button className="secondary-button" type="button" onClick={() => setFiles([])} disabled={!files.length || busy}>
              선택 해제
            </button>
            <button className="primary-button" type="submit" disabled={!canApply}>
              {busy ? '처리 중…' : `${files.length || ''}개 파일 변경`}
            </button>
          </div>
        </form>

        <footer>
          <span className="privacy-dot" aria-hidden="true" />
          파일은 업로드되지 않으며 이 PC에서만 처리됩니다.
        </footer>
      </section>
    </main>
  );
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || '요청을 처리하지 못했습니다.');
  return payload;
}

function isFileDrag(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}

function droppedFilePaths(fileList) {
  const getPathForFile = window.desktopFiles?.getPathForFile;
  if (typeof getPathForFile !== 'function') {
    throw new Error('파일 드래그 앤 드롭은 start-windows.cmd로 연 데스크톱 창에서 사용할 수 있습니다.');
  }
  return Array.from(fileList || [])
    .map((file) => getPathForFile(file))
    .filter(Boolean);
}

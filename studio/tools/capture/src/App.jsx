import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fillVideoSlots } from './drop-utils.js';

const FPS_OPTIONS = [3, 4, 5, 6, 7, 8, 9, 10];
const RATING_OPTIONS = ['S', 'SS', 'SSS', 'SSSS', 'SSSSS', 'SSSSSS'];
const SETTINGS_KEY = 'news-frame-capture-settings';
const SETTINGS_VERSION = 8;
const DEFAULT_EXCLUDE_PATTERN = '06, 08, 15-18, 26, 29, 31, 32, 35-39, 45, 46, 56-58, 63, 64, 75, 76, 78, 79, 81-86, 96, 97';
const INITIAL_VIDEO_SLOTS = 10;
const MAX_VIDEO_SLOTS = 100;

const DEFAULT_SETTINGS = {
  settingsVersion: SETTINGS_VERSION,
  inputPaths: Array(INITIAL_VIDEO_SLOTS).fill(''),
  outputPath: '',
  outputPathMode: 'exact',
  fps: 7,
  quality: 90,
  outputWidth: 'original',
  prefixCapture: true,
  folderMode: 'append',
  multiOutputMode: 'separate',
  excludeExact: '',
  excludePattern: DEFAULT_EXCLUDE_PATTERN,
  autoNextOnRate: true,
  autoNextOnDelete: true,
  confirmDelete: true,
  ratingFilter: 'all',
  search: '',
  rangeStart: '',
  rangeEnd: '',
  sort: 'filenameAsc',
  thumbSize: 160,
  pageSize: 200,
  previewMode: 'split',
  timeRangesByPath: {},
};

export default function App() {
  const [settings, setSettings] = useState(() => ({...loadSettings(),inputPaths:Array(INITIAL_VIDEO_SLOTS).fill(''),timeRangesByPath:{},rangeStart:'',rangeEnd:''}));
  const [health, setHealth] = useState(null);
  const [probe, setProbe] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [job, setJob] = useState(null);
  const [folder, setFolder] = useState(null);
  const [gallery, setGallery] = useState({ page: 1, pageSize: settings.pageSize, total: 0, totalPages: 1, images: [] });
  const [currentImage, setCurrentImage] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [undoToken, setUndoToken] = useState('');
  const [loadingImages, setLoadingImages] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState(() => new Set());
  const [rangePreviews, setRangePreviews] = useState([]);
  const [videoDragActive, setVideoDragActive] = useState(false);
  const videoDragDepth = useRef(0);
  const restoredRangeEditors = useRef(false);

  useEffect(() => window.desktopFiles?.onFiles?.(async (paths) => {
    if (job && ['queued','running'].includes(job.status)) {
      setError('현재 추출이 끝난 뒤 영상을 다시 전달해 주세요.'); return;
    }
    try {
      const result = await api('/api/videos/resolve', {method:'POST', body:{filePaths:paths}});
      setSettings(current => ({...current,inputPaths:normalizeVideoSlots(result.filePaths),timeRangesByPath:{},
        outputPath:result.suggestedOutputPath||current.outputPath,folderMode:'new'}));
      setNotice(`${result.filePaths.length}개 영상을 편집 작업실에서 전달받았습니다.`);
      await openRangeEditors(result.filePaths);
      return true;
    } catch (err) { setError(err.message); }
  }), [job?.status]);


  useEffect(() => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    refreshHealth();
  }, []);

  useEffect(() => {
    if (restoredRangeEditors.current) return;
    restoredRangeEditors.current = true;
    const savedInputPaths = normalizeVideoSlots(settings.inputPaths).filter(Boolean);
    if (savedInputPaths.length > 0) openRangeEditors(savedInputPaths);
  }, []);

  useEffect(() => {
    setSelectedFiles(new Set());
    setCurrentImage(null);
  }, [folder?.folderId]);

  useEffect(() => {
    if (!job || !['queued', 'running'].includes(job.status)) return undefined;
    const timer = window.setInterval(async () => {
      const nextJob = await api(`/api/jobs/${job.id}`);
      setJob(nextJob);
      if (['done', 'failed', 'cancelled'].includes(nextJob.status) && nextJob.reviewPath) {
        openFolder(nextJob.reviewPath);
      }
    }, 700);
    return () => window.clearInterval(timer);
  }, [job?.id, job?.status]);

  const loadImages = useCallback(
    async (page = gallery.page, folderIdOverride = '') => {
      const targetFolderId = folderIdOverride || folder?.folderId;
      if (!targetFolderId) return null;
      setLoadingImages(true);
      setError('');
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(settings.pageSize),
          sort: settings.sort,
          rating: settings.ratingFilter,
          search: settings.search,
          rangeStart: settings.rangeStart,
          rangeEnd: settings.rangeEnd,
        });
        const next = await api(`/api/folders/${targetFolderId}/images?${params}`);
        setGallery(next);
        return next;
      } catch (err) {
        setError(err.message);
        return null;
      } finally {
        setLoadingImages(false);
      }
    },
    [
      folder?.folderId,
      gallery.page,
      settings.pageSize,
      settings.sort,
      settings.ratingFilter,
      settings.search,
      settings.rangeStart,
      settings.rangeEnd,
    ],
  );

  useEffect(() => {
    if (folder?.folderId) loadImages(1);
  }, [
    folder?.folderId,
    settings.pageSize,
    settings.sort,
    settings.ratingFilter,
    settings.search,
    settings.rangeStart,
    settings.rangeEnd,
  ]);

  const currentIndex = useMemo(
    () => gallery.images.findIndex((image) => image.filename === currentImage?.filename),
    [gallery.images, currentImage],
  );
  const currentPosition = currentIndex >= 0 ? (gallery.page - 1) * gallery.pageSize + currentIndex + 1 : 0;
  const splitPreview = settings.previewMode === 'split';
  const visibleSelectedCount = gallery.images.filter((image) => selectedFiles.has(image.filename)).length;

  function updateSetting(key, value) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function refreshHealth() {
    setError('');
    try {
      const nextHealth = await api('/api/health');
      setHealth(nextHealth);
      if (
        !nextHealth.features?.timeRanges
        || !nextHealth.features?.automaticOutputFolder
        || !nextHealth.features?.fullGalleryPage
        || !nextHealth.features?.numberedPagination
        || !nextHealth.features?.sequentialOutputNumbers
        || !nextHealth.features?.relativeExclusionNumbers
        || !nextHealth.features?.filenameOnlyExclusionNumbers
        || !nextHealth.features?.appendCollisionSafe
        || !nextHealth.features?.desktopFileDrop
        || !nextHealth.features?.multiOutputModes
      ) {
        setError('이전 버전 서버가 실행 중입니다. 기존 서버 창을 닫고 start-windows.cmd를 다시 실행한 뒤 화면을 새로고침하세요.');
      }
    } catch (err) {
      setError(err.message);
    }
  }

  function updateVideoPath(index, value) {
    setSettings((current) => {
      const inputPaths = normalizeVideoSlots(current.inputPaths);
      inputPaths[index] = value;
      return { ...current, inputPaths };
    });
    setProbe(null);
  }

  function addVideoSlot() {
    setSettings((current) => {
      const inputPaths = normalizeVideoSlots(current.inputPaths);
      if (inputPaths.length >= MAX_VIDEO_SLOTS) return current;
      return { ...current, inputPaths: [...inputPaths, ''] };
    });
  }

  function clearVideoSlot(index) {
    const inputPath = normalizeVideoSlots(settings.inputPaths)[index];
    updateVideoPath(index, '');
    if (inputPath) {
      setSettings((current) => {
        const nextRanges = { ...(current.timeRangesByPath || {}) };
        delete nextRanges[inputPath];
        return { ...current, timeRangesByPath: nextRanges };
      });
      setRangePreviews((current) => current.filter((preview) => preview.inputPath !== inputPath));
    }
  }

  function clearAllVideoSlots() {
    setSettings((current) => ({
      ...current,
      inputPaths: Array(INITIAL_VIDEO_SLOTS).fill(''),
      timeRangesByPath: {},
    }));
    setRangePreviews([]);
    setProbe(null);
    setError('');
    setNotice('모든 영상 경로를 비웠습니다.');
  }

  async function suggestedOutputForPaths(inputPaths) {
    const filledPaths = normalizeVideoSlots(inputPaths).filter(Boolean);
    if (filledPaths.length === 0) return { outputPath: '', outputPathMode: 'exact' };
    const result = await api('/api/output/suggest', {
      method: 'POST',
      body: { inputPath: filledPaths[0] },
    });
    return {
      outputPath: filledPaths.length > 1 ? result.outputRoot : result.outputPath,
      outputPathMode: filledPaths.length > 1 ? 'root' : 'exact',
    };
  }

  function handleVideoDragEnter(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    videoDragDepth.current += 1;
    setVideoDragActive(true);
  }

  function handleVideoDragOver(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleVideoDragLeave(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    videoDragDepth.current = Math.max(0, videoDragDepth.current - 1);
    if (videoDragDepth.current === 0) setVideoDragActive(false);
  }

  async function handleVideoDrop(event) {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    videoDragDepth.current = 0;
    setVideoDragActive(false);
    setError('');
    setNotice('');

    try {
      const filePaths = droppedFilePaths(event.dataTransfer.files);
      if (filePaths.length === 0) return;
      const result = await api('/api/videos/resolve', {
        method: 'POST',
        body: { filePaths },
      });
      const merged = fillVideoSlots(settings.inputPaths, result.filePaths, {
        minimumSlots: INITIAL_VIDEO_SLOTS,
        maximumSlots: MAX_VIDEO_SLOTS,
      });
      const outputSuggestion = await suggestedOutputForPaths(merged.inputPaths);
      setSettings((current) => ({
        ...current,
        inputPaths: merged.inputPaths,
        ...outputSuggestion,
      }));
      setProbe(null);
      await openRangeEditors(merged.inputPaths.filter(Boolean));

      const details = [];
      if (merged.duplicateCount) details.push(`중복 ${merged.duplicateCount.toLocaleString()}개 제외`);
      if (merged.overflowCount) details.push(`한도 초과 ${merged.overflowCount.toLocaleString()}개 제외`);
      setNotice(
        `${merged.addedPaths.length.toLocaleString()}개 영상을 빈 입력칸부터 순서대로 채웠습니다.`
        + (details.length ? ` (${details.join(', ')})` : ''),
      );
    } catch (err) {
      setError(err.message);
    }
  }

  async function chooseVideo(index) {
    setError('');
    try {
      const result = await api('/api/dialog/videos', { method: 'POST' });
      const selectedPaths = (result.filePaths || []).slice(0, MAX_VIDEO_SLOTS - index);
      if (selectedPaths.length === 0) return;
      const currentSlots = normalizeVideoSlots(settings.inputPaths);
      const nextSlots = [...currentSlots];
      const replacedPaths = [];
      selectedPaths.forEach((filePath, offset) => {
        const slotIndex = index + offset;
        if (nextSlots[slotIndex] && nextSlots[slotIndex] !== filePath) {
          replacedPaths.push(nextSlots[slotIndex]);
        }
        nextSlots[slotIndex] = filePath;
      });
      const nextInputPaths = normalizeVideoSlots(nextSlots);
      const filledPaths = nextInputPaths.filter(Boolean);
      const outputSuggestion = await suggestedOutputForPaths(nextInputPaths);
      setSettings((current) => ({
        ...current,
        inputPaths: nextInputPaths,
        ...outputSuggestion,
      }));
      if (replacedPaths.length > 0) {
        setRangePreviews((current) => current.filter((preview) => !replacedPaths.includes(preview.inputPath)));
      }
      if (result.suggestedOutputPath) {
        setNotice(`${selectedPaths.length.toLocaleString()}개 영상을 ${index + 1}번 입력칸부터 채웠습니다.`);
      }
      setProbe(null);
      await openRangeEditors(filledPaths);
    } catch (err) {
      setError(err.message);
    }
  }

  async function chooseVideos() {
    setError('');
    try {
      const result = await api('/api/dialog/videos', { method: 'POST' });
      const filled = normalizeVideoSlots(settings.inputPaths).filter(Boolean);
      const next = Array.from(new Set([...filled, ...(result.filePaths || [])])).slice(0, MAX_VIDEO_SLOTS);
      const nextInputPaths = normalizeVideoSlots(next);
      const outputSuggestion = await suggestedOutputForPaths(nextInputPaths);
      setSettings((current) => ({
        ...current,
        inputPaths: nextInputPaths,
        ...outputSuggestion,
      }));
      setProbe(null);
      await openRangeEditors(next);
    } catch (err) {
      setError(err.message);
    }
  }

  async function chooseOutputFolder() {
    setError('');
    try {
      const result = await api('/api/dialog/folder', { method: 'POST' });
      const videoCount = normalizeVideoSlots(settings.inputPaths).filter(Boolean).length;
      setSettings((current) => ({
        ...current,
        outputPath: result.folderPath,
        outputPathMode: videoCount > 1 ? 'root' : 'exact',
      }));
    } catch (err) {
      setError(err.message);
    }
  }

  async function suggestOutputForPath(inputPath) {
    if (!inputPath) return;
    try {
      const result = await api('/api/output/suggest', {
        method: 'POST',
        body: { inputPath },
      });
      const videoCount = normalizeVideoSlots(settings.inputPaths).filter(Boolean).length;
      setSettings((current) => ({
        ...current,
        outputPath: videoCount > 1 ? result.outputRoot : result.outputPath,
        outputPathMode: videoCount > 1 ? 'root' : 'exact',
      }));
    } catch (err) {
      setError(err.message);
    }
  }

  async function runProbe() {
    setError('');
    setNotice('');
    try {
      const result = await api('/api/probe', {
        method: 'POST',
        body: probePayload(),
      });
      setProbe(result);
      if (result.rules.errors.length > 0) {
        setError(result.rules.errors.join('\n'));
      }
    } catch (err) {
      setProbe(null);
      setError(err.message);
    }
  }

  async function startExtraction() {
    setError('');
    setNotice('');
    try {
      const result = await api('/api/jobs/start', {
        method: 'POST',
        body: {
          ...probePayload(),
          outputPath: settings.outputPath,
          quality: Number(settings.quality),
          outputWidth: settings.outputWidth,
          prefixCapture: settings.prefixCapture,
          folderMode: settings.folderMode,
          outputPathMode: settings.outputPathMode,
          multiOutputMode: settings.multiOutputMode,
        },
      });
      setJob(result);
      setNotice('추출 작업을 시작했습니다.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function cancelJob() {
    if (!job || !['queued', 'running'].includes(job.status)) return;
    const deleteCreated = window.confirm('이미 생성된 이미지를 삭제할까요?\n확인: 삭제, 취소: 유지');
    try {
      const result = await api(`/api/jobs/${job.id}/cancel`, {
        method: 'POST',
        body: { cleanup: deleteCreated ? 'delete' : 'keep' },
      });
      setJob(result);
      setNotice(deleteCreated ? '취소 요청을 보냈습니다. 생성 파일은 정리됩니다.' : '취소 요청을 보냈습니다. 생성 파일은 유지됩니다.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function openFolder(pathOverride = settings.outputPath) {
    setError('');
    if (!pathOverride) return;
    try {
      const result = await api('/api/folders/open', {
        method: 'POST',
        body: { folderPath: pathOverride },
      });
      const isSameFolder = result.folderId === folder?.folderId;
      setFolder(result);
      setSelectedFiles(new Set());
      setCurrentImage(null);
      if (isSameFolder) await loadImages(1, result.folderId);
      setNotice(`${result.total.toLocaleString()}개 이미지를 불러왔습니다.`);
    } catch (err) {
      setError(err.message);
    }
  }

  function probePayload() {
    const inputPaths = normalizeVideoSlots(settings.inputPaths).filter(Boolean);
    return {
      inputPath: inputPaths[0] || '',
      inputPaths,
      fps: Number(settings.fps),
      excludeExact: settings.excludeExact,
      excludePattern: settings.excludePattern,
      timeRangesByPath: settings.timeRangesByPath || {},
    };
  }

  async function openRangeEditor(inputPath) {
    if (!inputPath) return;
    setError('');
    try {
      const info = await api(`/api/preview/info?path=${encodeURIComponent(inputPath)}`);
      setRangePreviews((current) => (
        current.some((preview) => preview.inputPath === inputPath)
          ? current
          : [...current, info]
      ));
    } catch (err) {
      setError(err.message);
    }
  }

  async function openRangeEditors(inputPaths) {
    if (inputPaths.length === 0) {
      setRangePreviews([]);
      return;
    }
    setError('');
    const results = await Promise.allSettled(
      inputPaths.map((inputPath) => api(`/api/preview/info?path=${encodeURIComponent(inputPath)}`)),
    );
    const previews = results
      .filter((result) => result.status === 'fulfilled')
      .map((result) => result.value);
    setRangePreviews(previews);
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length > 0) {
      const firstMessage = failed[0].reason?.message || '영상 정보를 읽지 못했습니다.';
      setError(`${failed.length.toLocaleString()}개 영상의 구간 설정을 열지 못했습니다. ${firstMessage}`);
    }
  }

  function setTimeBoundary(inputPath, kind, boundary, duration) {
    setSettings((current) => {
      const map = { ...(current.timeRangesByPath || {}) };
      const existing = map[inputPath] || { include: [], exclude: [] };
      map[inputPath] = applyRangeBoundary(existing, kind, boundary, duration);
      return { ...current, timeRangesByPath: map };
    });
    setProbe(null);
  }

  function clearTimeRanges(inputPath) {
    setSettings((current) => ({
      ...current,
      timeRangesByPath: {
        ...(current.timeRangesByPath || {}),
        [inputPath]: { include: [], exclude: [] },
      },
    }));
    setProbe(null);
  }

  function openPreview(image) {
    setCurrentImage(image);
    setZoom(1);
  }

  function closePreview() {
    setCurrentImage(null);
    setZoom(1);
  }

  function toggleSelected(filename, checked) {
    setSelectedFiles((current) => {
      const next = new Set(current);
      if (checked) next.add(filename);
      else next.delete(filename);
      return next;
    });
  }

  function selectVisible() {
    setSelectedFiles((current) => {
      const next = new Set(current);
      for (const image of gallery.images) {
        next.add(image.filename);
      }
      return next;
    });
  }

  function clearSelection() {
    setSelectedFiles(new Set());
  }

  async function applyRating(rating) {
    if (!folder || !currentImage) return;
    setError('');
    try {
      const result = await api(`/api/folders/${folder.folderId}/rate`, {
        method: 'POST',
        body: { filename: currentImage.filename, rating },
      });
      replaceImage(currentImage.filename, result.image);
      setSelectedFiles((current) => {
        if (!current.has(currentImage.filename)) return current;
        const next = new Set(current);
        next.delete(currentImage.filename);
        next.add(result.image.filename);
        return next;
      });
      const previousFilename = currentImage.filename;
      setCurrentImage(result.image);
      if (settings.autoNextOnRate) await moveNext(previousFilename);
    } catch (err) {
      setError(err.message);
    }
  }

  async function deleteCurrent() {
    if (!folder || !currentImage) return;
    if (settings.confirmDelete && !window.confirm(`${currentImage.filename}\n삭제 폴더로 이동할까요?`)) return;
    const deletedName = currentImage.filename;
    try {
      const result = await api(`/api/folders/${folder.folderId}/delete`, {
        method: 'POST',
        body: { filename: deletedName },
      });
      setUndoToken(result.undoToken);
      const nextImages = gallery.images.filter((image) => image.filename !== deletedName);
      setGallery((current) => ({ ...current, total: Math.max(0, current.total - 1), images: nextImages }));
      setSelectedFiles((current) => {
        const next = new Set(current);
        next.delete(deletedName);
        return next;
      });
      if (settings.autoNextOnDelete) {
        setCurrentImage(nextImages[Math.min(currentIndex, nextImages.length - 1)] || null);
      } else {
        setCurrentImage(null);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  async function deleteSelected() {
    if (!folder || selectedFiles.size === 0) return;
    const filenames = Array.from(selectedFiles);
    if (settings.confirmDelete && !window.confirm(`${filenames.length.toLocaleString()}개 파일을 삭제 폴더로 이동할까요?`)) {
      return;
    }

    try {
      const result = await api(`/api/folders/${folder.folderId}/bulk-delete`, {
        method: 'POST',
        body: { filenames },
      });
      setUndoToken(result.undoToken);
      setSelectedFiles(new Set());
      if (currentImage && filenames.includes(currentImage.filename)) {
        const remaining = gallery.images.filter((image) => !filenames.includes(image.filename));
        setCurrentImage(settings.autoNextOnDelete ? remaining[Math.min(currentIndex, remaining.length - 1)] || null : null);
      }
      await loadImages(gallery.page);
      setNotice(`${result.deletedCount.toLocaleString()}개 파일을 삭제 폴더로 이동했습니다.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function undoDelete() {
    if (!folder || !undoToken) return;
    try {
      await api(`/api/folders/${folder.folderId}/undo-delete`, {
        method: 'POST',
        body: { undoToken },
      });
      setUndoToken('');
      await loadImages(gallery.page);
      setNotice('삭제를 되돌렸습니다.');
    } catch (err) {
      setError(err.message);
    }
  }

  function replaceImage(oldFilename, nextImage) {
    setGallery((current) => ({
      ...current,
      images: current.images.map((image) => (image.filename === oldFilename ? nextImage : image)),
    }));
  }

  async function movePrevious() {
    if (currentIndex > 0) {
      setCurrentImage(gallery.images[currentIndex - 1]);
      return;
    }
    if (gallery.page > 1) {
      const previousPage = await loadImages(gallery.page - 1);
      if (previousPage?.images?.length) {
        setCurrentImage(previousPage.images[previousPage.images.length - 1]);
      }
    }
  }

  async function moveNext(anchorFilename = currentImage?.filename) {
    const index = gallery.images.findIndex((image) => image.filename === anchorFilename);
    const nextIndex = index >= 0 ? index + 1 : currentIndex + 1;
    if (nextIndex >= 0 && nextIndex < gallery.images.length) {
      setCurrentImage(gallery.images[nextIndex]);
      return;
    }
    if (gallery.page < gallery.totalPages) {
      const nextPage = await loadImages(gallery.page + 1);
      if (nextPage?.images?.length) {
        setCurrentImage(nextPage.images[0]);
      }
    }
  }

  const canCancel = job && ['queued', 'running'].includes(job.status);
  const progressStyle = { width: `${job?.progress || 0}%` };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>News Frame Capture</h1>
          <p>로컬 FFmpeg 기반 뉴스 프레임 추출 및 S 등급 검토</p>
        </div>
        <div className={`health ${health?.ok ? 'ok' : 'bad'}`}>
          <span>{health?.ok ? 'FFmpeg 준비됨' : 'FFmpeg 확인 필요'}</span>
          <button type="button" onClick={refreshHealth}>다시 확인</button>
        </div>
      </header>

      {health && !health.ok && (
        <section className="alert">
          <strong>FFmpeg와 FFprobe가 필요합니다.</strong>
          <code>brew install ffmpeg</code>
          <span>{health.ffmpeg?.error || health.ffprobe?.error}</span>
        </section>
      )}

      {error && <section className="alert error"><pre>{error}</pre></section>}
      {notice && <section className="alert success">{notice}</section>}

      <main className="workspace">
        <section className="panel setup-panel">
          <div className="panel-heading">
            <h2>추출 설정</h2>
            <button type="button" onClick={runProbe}>정보 확인</button>
          </div>

          <div className="form-grid">
            <div
              className={`field wide video-inputs drop-target ${videoDragActive ? 'drag-active' : ''}`}
              onDragEnter={handleVideoDragEnter}
              onDragOver={handleVideoDragOver}
              onDragLeave={handleVideoDragLeave}
              onDrop={handleVideoDrop}
            >
              {videoDragActive && (
                <div className="drop-overlay" aria-hidden="true">
                  <strong>영상 파일을 여기에 놓으세요</strong>
                  <span>첫 번째 빈 칸부터 드롭한 순서대로 채웁니다</span>
                </div>
              )}
              <div className="video-inputs-header">
                <span>영상 경로</span>
                <div className="heading-actions">
                  <button type="button" onClick={chooseVideos}>여러 영상 선택</button>
                  <button
                    type="button"
                    onClick={addVideoSlot}
                    disabled={normalizeVideoSlots(settings.inputPaths).length >= MAX_VIDEO_SLOTS}
                  >
                    + 입력칸 추가
                  </button>
                  <button
                    type="button"
                    onClick={clearAllVideoSlots}
                    disabled={normalizeVideoSlots(settings.inputPaths).every((inputPath) => !inputPath)}
                  >
                    전체 비우기
                  </button>
                </div>
              </div>
              <div className="video-input-list">
                {normalizeVideoSlots(settings.inputPaths).map((inputPath, index) => (
                  <div className="input-row video-input-row" key={index}>
                    <span className="slot-number">{index + 1}</span>
                    <input
                      value={inputPath}
                      onChange={(event) => updateVideoPath(index, event.target.value)}
                      onBlur={() => suggestOutputForPath(inputPath)}
                      placeholder="C:\\Videos\\news.ts"
                    />
                    <button type="button" title="여러 영상을 동시에 선택할 수 있습니다" onClick={() => chooseVideo(index)}>영상 선택</button>
                    <button type="button" onClick={() => openRangeEditor(inputPath)} disabled={!inputPath}>포함·제외</button>
                    <button type="button" onClick={() => clearVideoSlot(index)} disabled={!inputPath}>비우기</button>
                  </div>
                ))}
              </div>
              <span className="field-note">
                {normalizeVideoSlots(settings.inputPaths).filter(Boolean).length.toLocaleString()}개 선택됨 · 여러 파일을 끌어 놓으면 빈 칸부터 순서대로 채움 · 최대 {MAX_VIDEO_SLOTS}개
              </span>
            </div>

            {rangePreviews.map((preview) => (
              <RangeEditor
                key={preview.inputPath}
                preview={preview}
                ranges={settings.timeRangesByPath?.[preview.inputPath] || { include: [], exclude: [] }}
                fallbackFps={settings.fps}
                onSetBoundary={(kind, boundary, duration) => setTimeBoundary(preview.inputPath, kind, boundary, duration)}
                onClear={() => clearTimeRanges(preview.inputPath)}
                onClose={() => setRangePreviews((current) => current.filter((item) => item.inputPath !== preview.inputPath))}
              />
            ))}

            <label className="field wide">
              <span>출력 폴더</span>
              <div className="input-row">
                <input
                  value={settings.outputPath}
                  onChange={(event) => {
                    const videoCount = normalizeVideoSlots(settings.inputPaths).filter(Boolean).length;
                    setSettings((current) => ({
                      ...current,
                      outputPath: event.target.value,
                      outputPathMode: videoCount > 1 ? 'root' : 'exact',
                    }));
                  }}
                  placeholder="/Users/name/Pictures/news-frames"
                />
                <button type="button" onClick={chooseOutputFolder}>폴더 선택</button>
                <button type="button" onClick={() => openFolder()}>폴더 열기</button>
              </div>
              <span className="field-note">
                {normalizeVideoSlots(settings.inputPaths).filter(Boolean).length > 1
                  ? settings.multiOutputMode === 'first'
                    ? '모든 영상 이미지를 이 폴더 아래의 첫 번째 영상명 폴더에 함께 저장합니다.'
                    : '여러 영상은 이 폴더 아래의 영상 파일명별 하위 폴더에 나누어 저장됩니다.'
                  : '선택한 영상의 이미지가 이 폴더에 바로 저장됩니다.'}
              </span>
            </label>

            <label className="field">
              <span>초당 이미지 수</span>
              <select value={settings.fps} onChange={(event) => updateSetting('fps', Number(event.target.value))}>
                {FPS_OPTIONS.map((fps) => (
                  <option key={fps} value={fps}>{fps} FPS</option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>JPG 품질</span>
              <input
                type="number"
                min="70"
                max="100"
                value={settings.quality}
                onChange={(event) => updateSetting('quality', Number(event.target.value))}
              />
            </label>

            <label className="field">
              <span>출력 크기</span>
              <select value={settings.outputWidth} onChange={(event) => updateSetting('outputWidth', event.target.value)}>
                <option value="original">원본</option>
                <option value="1920">가로 1920px</option>
                <option value="1280">가로 1280px</option>
                <option value="960">가로 960px</option>
              </select>
            </label>

            <label className="field">
              <span>폴더 처리</span>
              <select value={settings.folderMode} onChange={(event) => updateSetting('folderMode', event.target.value)}>
                <option value="append">이어서 만들기</option>
                <option value="overwrite">기존 추출 파일 덮어쓰기</option>
                <option value="new">새 폴더 만들기</option>
              </select>
            </label>

            <label className="field">
              <span>여러 영상 저장</span>
              <select value={settings.multiOutputMode} onChange={(event) => updateSetting('multiOutputMode', event.target.value)}>
                <option value="separate">각 영상 폴더에 저장</option>
                <option value="first">첫 번째 영상 폴더에 함께 저장</option>
              </select>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.prefixCapture}
                onChange={(event) => updateSetting('prefixCapture', event.target.checked)}
              />
              <span>capture_ 접두어</span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.autoNextOnRate}
                onChange={(event) => updateSetting('autoNextOnRate', event.target.checked)}
              />
              <span>등급 후 다음</span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.autoNextOnDelete}
                onChange={(event) => updateSetting('autoNextOnDelete', event.target.checked)}
              />
              <span>삭제 후 다음</span>
            </label>

            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.confirmDelete}
                onChange={(event) => updateSetting('confirmDelete', event.target.checked)}
              />
              <span>삭제 확인</span>
            </label>

            <label className="field wide">
              <span>제외 번호</span>
              <textarea
                rows="3"
                value={settings.excludeExact}
                onChange={(event) => updateSetting('excludeExact', event.target.value)}
                placeholder="0008, 0015-0018, 0026"
              />
            </label>

            <label className="field wide">
              <span>반복 제외 패턴</span>
              <textarea
                rows="3"
                value={settings.excludePattern}
                onChange={(event) => updateSetting('excludePattern', event.target.value)}
                placeholder="08, 15-18, 26"
              />
            </label>
          </div>

          {probe && (
            <div className="metrics">
              <Metric label="영상 개수" value={`${probe.videoCount || 1}개`} />
              <Metric label="첫 원본 파일명" value={probe.originalName} />
              <Metric label="영상 길이" value={probe.durationLabel} />
              <Metric label="해상도" value={probe.metadata.width ? `${probe.metadata.width} x ${probe.metadata.height}` : '-'} />
              <Metric label="예상 이미지" value={probe.estimatedTotal.toLocaleString()} />
              <Metric label="예상 제외" value={probe.excludedEstimate.toLocaleString()} />
              <Metric label="예상 저장" value={probe.expectedCreated.toLocaleString()} />
            </div>
          )}

          <div className="action-row">
            <button type="button" className="primary" onClick={startExtraction} disabled={canCancel}>
              추출 시작
            </button>
            <button type="button" onClick={cancelJob} disabled={!canCancel}>
              추출 취소
            </button>
          </div>
        </section>

        {job && (
          <section className="panel job-panel">
            <div className="panel-heading">
              <h2>진행 상태</h2>
              <span className={`status-pill ${job.status}`}>{statusLabel(job.status)}</span>
            </div>
            <div className="progress-track">
              <div className="progress-bar" style={progressStyle} />
            </div>
            <div className="metrics compact">
              <Metric label="진행률" value={`${job.progress}%`} />
              <Metric label="현재 위치" value={job.currentTimeLabel} />
              <Metric label="생성 완료" value={job.createdCount.toLocaleString()} />
              <Metric label="제외" value={job.excludedCount.toLocaleString()} />
              <Metric label="예상 남음" value={job.remainingEstimate.toLocaleString()} />
              <Metric label="경과" value={`${job.elapsedSeconds}s`} />
              <Metric
                label="현재 영상"
                value={job.currentVideo ? `${job.currentVideoIndex + 1}/${job.videoCount} ${job.currentVideo.originalName}` : '-'}
              />
            </div>
            {job.warning && <div className="inline-warning">{job.warning}</div>}
            {job.error && <pre className="log error-log">{job.error}</pre>}
            {job.logs.length > 0 && <pre className="log">{job.logs.slice(-6).join('\n')}</pre>}
          </section>
        )}

        <section className="panel gallery-panel">
          <div className="panel-heading">
            <h2>이미지 검토</h2>
            <div className="heading-actions">
              {undoToken && <button type="button" onClick={undoDelete}>삭제 실행 취소</button>}
              <button type="button" onClick={() => loadImages(gallery.page)} disabled={!folder || loadingImages}>새로고침</button>
            </div>
          </div>

          <div className="gallery-tools">
            <label>
              <span>등급</span>
              <select value={settings.ratingFilter} onChange={(event) => updateSetting('ratingFilter', event.target.value)}>
                <option value="all">전체</option>
                <option value="none">등급 없음</option>
                {RATING_OPTIONS.map((rating) => (
                  <option key={rating} value={rating}>{rating}</option>
                ))}
              </select>
            </label>
            <label>
              <span>파일명 검색</span>
              <input value={settings.search} onChange={(event) => updateSetting('search', event.target.value)} />
            </label>
            <label>
              <span>시작 번호</span>
              <input value={settings.rangeStart} onChange={(event) => updateSetting('rangeStart', event.target.value)} />
            </label>
            <label>
              <span>끝 번호</span>
              <input value={settings.rangeEnd} onChange={(event) => updateSetting('rangeEnd', event.target.value)} />
            </label>
            <label>
              <span>썸네일</span>
              <select value={settings.thumbSize} onChange={(event) => updateSetting('thumbSize', Number(event.target.value))}>
                <option value="120">120px</option>
                <option value="160">160px</option>
                <option value="200">200px</option>
                <option value="240">240px</option>
                <option value="320">320px</option>
              </select>
            </label>
            <label>
              <span>정렬</span>
              <select value={settings.sort} onChange={(event) => updateSetting('sort', event.target.value)}>
                <option value="filenameAsc">파일 이름 오름차순</option>
                <option value="filenameDesc">파일 이름 내림차순</option>
                <option value="numberAsc">파일 번호 오름차순</option>
                <option value="numberDesc">파일 번호 내림차순</option>
                <option value="rating">등급순</option>
                <option value="mtime">수정 시간순</option>
              </select>
            </label>
            <label>
              <span>미리보기</span>
              <select value={settings.previewMode} onChange={(event) => updateSetting('previewMode', event.target.value)}>
                <option value="fullscreen">전체 화면</option>
                <option value="split">목록 + 미리보기</option>
              </select>
            </label>
          </div>

          <div className="selection-bar">
            <span>{selectedFiles.size.toLocaleString()}개 선택됨</span>
            <button type="button" onClick={selectVisible} disabled={!folder || gallery.images.length === 0 || visibleSelectedCount === gallery.images.length}>
              현재 페이지 선택
            </button>
            <button type="button" onClick={clearSelection} disabled={selectedFiles.size === 0}>
              선택 해제
            </button>
            <button type="button" className="danger" onClick={deleteSelected} disabled={!folder || selectedFiles.size === 0}>
              선택 삭제
            </button>
          </div>

          <div className={`gallery-body ${splitPreview ? 'split' : ''}`}>
            <div className="gallery-list-pane">
              <div className="pager">
                <span className="pager-summary">
                  총 {gallery.total.toLocaleString()}개 · 페이지당 {gallery.pageSize.toLocaleString()}개
                </span>
                <div className="pager-buttons">
                  <button type="button" onClick={() => loadImages(1)} disabled={!folder || gallery.page <= 1}>처음</button>
                  <button type="button" onClick={() => loadImages(Math.max(1, gallery.page - 1))} disabled={!folder || gallery.page <= 1}>이전</button>
                  {paginationItems(gallery.page, gallery.totalPages).map((item, index) => (
                    item === '…'
                      ? <span className="pager-ellipsis" key={`ellipsis-${index}`}>…</span>
                      : (
                        <button
                          type="button"
                          className={item === gallery.page ? 'active' : ''}
                          aria-current={item === gallery.page ? 'page' : undefined}
                          onClick={() => loadImages(item)}
                          key={item}
                        >
                          {item}
                        </button>
                      )
                  ))}
                  <button type="button" onClick={() => loadImages(Math.min(gallery.totalPages, gallery.page + 1))} disabled={!folder || gallery.page >= gallery.totalPages}>다음</button>
                  <button type="button" onClick={() => loadImages(gallery.totalPages)} disabled={!folder || gallery.page >= gallery.totalPages}>마지막</button>
                </div>
              </div>

              <div className="image-grid" style={{ '--thumb-size': `${settings.thumbSize}px` }}>
                {gallery.images.map((image) => (
                  <article
                    className={`image-card ${currentImage?.filename === image.filename ? 'active' : ''} ${selectedFiles.has(image.filename) ? 'selected' : ''}`}
                    key={image.filename}
                  >
                    <label className="select-box">
                      <input
                        type="checkbox"
                        checked={selectedFiles.has(image.filename)}
                        onChange={(event) => toggleSelected(image.filename, event.target.checked)}
                      />
                      <span>선택</span>
                    </label>
                    <button type="button" className="thumb-button" onClick={() => openPreview(image)}>
                      <img
                        src={`/api/folders/${folder.folderId}/thumb/${image.id}?size=${settings.thumbSize}`}
                        loading="lazy"
                        alt={image.filename}
                      />
                    </button>
                    <button type="button" className="filename-button" onClick={() => openPreview(image)}>
                      <span className="filename">{image.filename}</span>
                    </button>
                    <span className={`rating ${image.rating ? 'rated' : ''}`}>{image.rating || '등급 없음'}</span>
                  </article>
                ))}
              </div>
            </div>

            {splitPreview && (
              <div className="split-preview-pane">
                {currentImage && folder ? (
                  <Preview
                    mode="split"
                    image={currentImage}
                    folderId={folder.folderId}
                    total={gallery.total}
                    itemPosition={currentPosition}
                    zoom={zoom}
                    setZoom={setZoom}
                    onClose={closePreview}
                    onPrevious={movePrevious}
                    onNext={() => moveNext()}
                    onRate={applyRating}
                    onReset={() => applyRating('')}
                    onDelete={deleteCurrent}
                  />
                ) : (
                  <div className="empty-preview">미리볼 이미지를 선택하세요.</div>
                )}
              </div>
            )}
          </div>
        </section>
      </main>

      {currentImage && folder && !splitPreview && (
        <Preview
          mode="fullscreen"
          image={currentImage}
          folderId={folder.folderId}
          total={gallery.total}
          itemPosition={currentPosition}
          zoom={zoom}
          setZoom={setZoom}
          onClose={closePreview}
          onPrevious={movePrevious}
          onNext={() => moveNext()}
          onRate={applyRating}
          onReset={() => applyRating('')}
          onDelete={deleteCurrent}
        />
      )}
    </div>
  );
}

function RangeEditor({ preview, ranges, fallbackFps, onSetBoundary, onClear, onClose }) {
  const duration = Math.max(0, Number(preview.duration || 0));
  const [cursor, setCursor] = useState(0);
  const [frameTime, setFrameTime] = useState(0);
  const segments = partitionTimeRanges(ranges, duration);

  useEffect(() => {
    const timer = window.setTimeout(() => setFrameTime(cursor), 160);
    return () => window.clearTimeout(timer);
  }, [cursor]);

  function updateCursor(value) {
    const nextValue = Math.max(0, Math.min(duration, Number(value) || 0));
    setCursor(nextValue);
  }

  function stepFrame(direction) {
    const frameRate = Number(preview.metadata?.frameRate || 0) || Number(fallbackFps || 7);
    const nextValue = Math.round((cursor + direction / frameRate) * 1000) / 1000;
    updateCursor(nextValue);
  }

  const previewFrameUrl = `/api/preview/frame?path=${encodeURIComponent(preview.inputPath)}&time=${encodeURIComponent(frameTime)}`;

  return (
    <div className="field wide range-editor">
      <div className="range-editor-heading">
        <div>
          <strong>구간 포함·제외 설정</strong>
          <span>
            {preview.originalName} · {preview.durationLabel}
            {preview.metadata?.frameRate ? ` · ${preview.metadata.frameRate.toFixed(3).replace(/\.0+$/, '')} FPS` : ''}
          </span>
        </div>
        <button type="button" onClick={onClose}>닫기</button>
      </div>

      <div className="range-editor-body">
        <div className="video-frame-preview">
          <img src={previewFrameUrl} alt={`${formatClock(cursor)} 미리보기`} />
          <span>{formatClock(cursor)} / {formatClock(duration)}</span>
        </div>

        <div className="range-controls">
          <div className="timeline-legend">
            <span><i className="include-swatch" />포함(추출)</span>
            <span><i className="exclude-swatch" />제외</span>
            <span>현재 위치부터 영상 끝까지의 상태를 선택합니다.</span>
          </div>

          <div className="timeline-track" aria-label={`${preview.originalName}에 설정된 영상 구간`}>
            {segments.map((segment, index) => (
              <span className={`timeline-segment ${segment.kind}`} key={`segment-${index}`} style={rangeStyle(segment, duration)} />
            ))}
            <span className="timeline-cursor" style={{ left: `${timePercent(cursor, duration)}%` }} />
          </div>

          <div className="range-slider-row">
            <span>경계 {formatClock(cursor)}</span>
            <input aria-label={`${preview.originalName} 구간 경계`} type="range" min="0" max={duration} step="0.1" value={cursor} onChange={(event) => updateCursor(event.target.value)} />
            <div className="frame-step-buttons">
              <button type="button" aria-label="경계 100프레임 뒤로" title="100프레임 뒤로" onClick={() => stepFrame(-100)}>100</button>
              <button type="button" aria-label="경계 10프레임 뒤로" title="10프레임 뒤로" onClick={() => stepFrame(-10)}>10</button>
              <button type="button" aria-label="경계 1프레임 뒤로" title="1프레임 뒤로" onClick={() => stepFrame(-1)}>{'<'}</button>
              <button type="button" aria-label="경계 1프레임 앞으로" title="1프레임 앞으로" onClick={() => stepFrame(1)}>{'>'}</button>
              <button type="button" aria-label="경계 10프레임 앞으로" title="10프레임 앞으로" onClick={() => stepFrame(10)}>10</button>
              <button type="button" aria-label="경계 100프레임 앞으로" title="100프레임 앞으로" onClick={() => stepFrame(100)}>100</button>
            </div>
          </div>

          <div className="range-actions">
            <button type="button" className="include-button" onClick={() => onSetBoundary('include', cursor, duration)}>포함 구간</button>
            <button type="button" className="exclude-button" onClick={() => onSetBoundary('exclude', cursor, duration)}>제외 구간</button>
            <button type="button" onClick={onClear}>전체 초기화</button>
          </div>

          <div className="range-list">
            {segments.map((segment, index) => (
              <span className={`range-chip ${segment.kind}`} key={`segment-chip-${index}`}>
                {segment.kind === 'include' ? '추출' : '제외'} {formatClock(segment.start)}–{formatClock(segment.end)}
              </span>
            ))}
          </div>
          <span className="field-note">
            경계를 이동한 뒤 버튼을 누르면 그 위치부터 영상 끝까지 추출 또는 제외로 바뀝니다.
          </span>
        </div>
      </div>
    </div>
  );
}

function Preview({
  mode = 'fullscreen',
  image,
  folderId,
  total,
  itemPosition,
  zoom,
  setZoom,
  onClose,
  onPrevious,
  onNext,
  onRate,
  onReset,
  onDelete,
}) {
  useEffect(() => {
    function onKeyDown(event) {
      const tagName = document.activeElement?.tagName?.toLowerCase();
      if (['input', 'textarea', 'select'].includes(tagName) || document.activeElement?.isContentEditable) return;

      if (event.key >= '1' && event.key <= '6') {
        event.preventDefault();
        onRate(RATING_OPTIONS[Number(event.key) - 1]);
      } else if (event.key === '0') {
        event.preventDefault();
        onReset();
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        onDelete();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onPrevious();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onNext();
      } else if (event.key === ' ') {
        event.preventDefault();
        setZoom((current) => (current === 1 ? 1.75 : 1));
      } else if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onRate, onReset, onDelete, onPrevious, onNext, onClose, setZoom]);

  return (
    <div className={mode === 'split' ? 'preview-inline' : 'preview-backdrop'} role={mode === 'split' ? 'region' : 'dialog'} aria-modal={mode === 'split' ? undefined : 'true'}>
      <div className="preview-toolbar">
        <div className="preview-title">
          <strong>{image.filename}</strong>
          <span>{itemPosition || '-'} / {total}</span>
        </div>
        <div className="toolbar-buttons">
          <button type="button" onClick={onPrevious}>이전</button>
          <button type="button" onClick={onNext}>다음</button>
          <button type="button" onClick={() => setZoom((current) => Math.max(0.5, current - 0.25))}>축소</button>
          <button type="button" onClick={() => setZoom((current) => Math.min(4, current + 0.25))}>확대</button>
          <button type="button" onClick={() => setZoom(1)}>실제 크기</button>
          <button type="button" className="danger" onClick={onDelete}>삭제</button>
          <button type="button" onClick={onClose}>{mode === 'split' ? '비우기' : '닫기'}</button>
        </div>
      </div>
      <div className="rating-bar">
        {RATING_OPTIONS.map((rating) => (
          <button
            type="button"
            key={rating}
            className={image.rating === rating ? 'selected' : ''}
            onClick={() => onRate(rating)}
          >
            {rating}
          </button>
        ))}
        <button type="button" onClick={onReset}>등급 초기화</button>
      </div>
      <div className="preview-stage">
        <img
          src={`/api/folders/${folderId}/image/${image.id}`}
          alt={image.filename}
          style={{ transform: `scale(${zoom})` }}
        />
      </div>
    </div>
  );
}

function Metric({ label, value }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function statusLabel(status) {
  return {
    queued: '대기',
    running: '추출 중',
    done: '완료',
    failed: '오류',
    cancelled: '취소됨',
  }[status] || status;
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    const savedInputPaths = Array.isArray(saved.inputPaths)
      ? saved.inputPaths
      : [saved.inputPath || ''];
    const settings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      inputPaths: normalizeVideoSlots(savedInputPaths),
      fps: Number(saved.fps || DEFAULT_SETTINGS.fps),
    };
    if (saved.settingsVersion !== SETTINGS_VERSION && settings.fps === 5) {
      settings.fps = DEFAULT_SETTINGS.fps;
    }
    if (saved.settingsVersion !== SETTINGS_VERSION && settings.sort === 'numberAsc') {
      settings.sort = DEFAULT_SETTINGS.sort;
    }
    if (Number(saved.settingsVersion || 0) < 4) {
      settings.previewMode = 'split';
    }
    if (Number(saved.settingsVersion || 0) < 5 && !String(saved.excludePattern || '').trim()) {
      settings.excludePattern = DEFAULT_EXCLUDE_PATTERN;
    }
    if (Number(saved.settingsVersion || 0) < 8) {
      settings.pageSize = DEFAULT_SETTINGS.pageSize;
    }
    settings.settingsVersion = SETTINGS_VERSION;
    if (!['fullscreen', 'split'].includes(settings.previewMode)) {
      settings.previewMode = DEFAULT_SETTINGS.previewMode;
    }
    if (!['filenameAsc', 'filenameDesc', 'numberAsc', 'numberDesc', 'rating', 'mtime'].includes(settings.sort)) {
      settings.sort = DEFAULT_SETTINGS.sort;
    }
    if (!settings.timeRangesByPath || typeof settings.timeRangesByPath !== 'object') {
      settings.timeRangesByPath = {};
    }
    return settings;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function normalizeVideoSlots(inputPaths) {
  const paths = Array.isArray(inputPaths) ? inputPaths : [];
  const cleaned = paths.slice(0, MAX_VIDEO_SLOTS).map((value) => String(value || ''));
  while (cleaned.length < INITIAL_VIDEO_SLOTS) {
    cleaned.push('');
  }
  return cleaned;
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

function formatClock(value) {
  const total = Math.max(0, Number(value) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = Math.floor(total % 60);
  const tenths = Math.floor((total % 1) * 10);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${tenths}`;
}

function timePercent(value, duration) {
  const total = Number(duration) || 0;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(100, (Number(value || 0) / total) * 100));
}

function rangeStyle(range, duration) {
  const left = timePercent(range.start, duration);
  const right = timePercent(range.end, duration);
  return { left: `${left}%`, width: `${Math.max(0, right - left)}%` };
}

function partitionTimeRanges(ranges, duration) {
  const total = Math.max(0, Number(duration) || 0);
  if (total <= 0) return [];

  const normalize = (items) => (Array.isArray(items) ? items : [])
    .map((range) => ({
      start: Math.max(0, Math.min(total, Number(range?.start) || 0)),
      end: Math.max(0, Math.min(total, Number(range?.end) || 0)),
    }))
    .filter((range) => range.end > range.start);
  const includes = normalize(ranges?.include);
  const excludes = normalize(ranges?.exclude);
  const boundaries = [...new Set([
    0,
    total,
    ...includes.flatMap((range) => [range.start, range.end]),
    ...excludes.flatMap((range) => [range.start, range.end]),
  ])].sort((a, b) => a - b);
  const segments = [];

  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const start = boundaries[index];
    const end = boundaries[index + 1];
    if (end <= start) continue;
    const midpoint = start + ((end - start) / 2);
    const isIncluded = includes.length === 0
      || includes.some((range) => midpoint >= range.start && midpoint < range.end);
    const isExcluded = excludes.some((range) => midpoint >= range.start && midpoint < range.end);
    const kind = isIncluded && !isExcluded ? 'include' : 'exclude';
    const previous = segments.at(-1);
    if (previous?.kind === kind && Math.abs(previous.end - start) < 0.001) {
      previous.end = end;
    } else {
      segments.push({ kind, start, end });
    }
  }

  return segments;
}

function applyRangeBoundary(ranges, kind, boundary, duration) {
  const total = Math.max(0, Number(duration) || 0);
  const splitAt = Math.max(0, Math.min(total, Number(boundary) || 0));
  const nextSegments = [];

  for (const segment of partitionTimeRanges(ranges, total)) {
    if (segment.start >= splitAt) break;
    nextSegments.push({ ...segment, end: Math.min(segment.end, splitAt) });
    if (segment.end >= splitAt) break;
  }
  if (splitAt < total) nextSegments.push({ kind, start: splitAt, end: total });

  const merged = [];
  for (const segment of nextSegments.filter((item) => item.end > item.start)) {
    const previous = merged.at(-1);
    if (previous?.kind === segment.kind && Math.abs(previous.end - segment.start) < 0.001) {
      previous.end = segment.end;
    } else {
      merged.push({ ...segment });
    }
  }

  return {
    include: merged.filter((segment) => segment.kind === 'include').map(({ start, end }) => ({ start, end })),
    exclude: merged.filter((segment) => segment.kind === 'exclude').map(({ start, end }) => ({ start, end })),
  };
}

function paginationItems(currentPage, totalPages) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const pages = new Set([1, totalPages]);
  for (let page = currentPage - 2; page <= currentPage + 2; page += 1) {
    if (page > 1 && page < totalPages) pages.add(page);
  }
  const sorted = Array.from(pages).sort((a, b) => a - b);
  const result = [];
  for (const page of sorted) {
    if (result.length > 0 && page - result[result.length - 1] > 1) result.push('…');
    result.push(page);
  }
  return result;
}

async function api(url, options = {}) {
  const init = {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  };

  if (options.body && typeof options.body !== 'string') {
    init.body = JSON.stringify(options.body);
  }

  const response = await fetch(url, init);
  const text = await response.text();
  let data = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (text.trimStart().startsWith('<')) {
        throw new Error('서버와 화면 버전이 맞지 않습니다. 기존 서버 창을 닫고 start-windows.cmd를 다시 실행한 뒤 화면을 새로고침하세요.');
      }
      throw new Error('서버 응답을 읽지 못했습니다. 서버를 다시 시작하세요.');
    }
  }
  if (!response.ok) {
    throw new Error(data.error || response.statusText);
  }
  return data;
}

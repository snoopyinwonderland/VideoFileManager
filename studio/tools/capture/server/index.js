import express from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import os from 'node:os';
import {
  buildVideoFilters,
  checkTool,
  chooseFolder,
  chooseVideoFile,
  chooseVideoFiles,
  diskFreeBytes,
  ensureWritableFolder,
  formatDuration,
  isAllowedVideo,
  probeVideo,
  qualityToQscale,
  VIDEO_EXTENSIONS,
} from './lib/media.js';
import {
  isExcluded,
  parseExcludeRules,
  serializeRules,
} from './lib/excludes.js';
import {
  frameFilename,
  generatedFrameRegex,
  isImageFile,
  parseName,
  safeBaseName,
  withRating,
} from './lib/names.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const isDev = process.argv.includes('--dev') || process.env.NODE_ENV !== 'production';
const shouldOpenChrome = process.argv.includes('--open-chrome');
const shouldOpenBrowser = process.argv.includes('--open') || shouldOpenChrome;
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const filenameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'variant',
});

const app = express();

app.use((req,res,next)=>{
  const host=req.headers.host;
  const origin=req.headers.origin;
  const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
  if(!hosts.includes(host)||(origin&&!hosts.some(h=>origin===`http://${h}`)))return res.status(403).json({error:'이 PC의 작업실 화면에서 실행하세요.'});
  next();
});

app.use(express.json({ limit: '1mb' }));

const jobs = new Map();
const folders = new Map();
const folderIdsByPath = new Map();
const deleteTokens = new Map();
const thumbPromises = new Map();
const thumbPaths = new Map();
const thumbnailWaiters = [];
let activeThumbnailTasks = 0;
const MAX_THUMBNAIL_TASKS = 3;
const MAX_VIDEO_SLOTS = 100;

app.use((req, res, next) => {
  // A native file dialog intentionally remains pending while the user chooses.
  if (req.path.startsWith('/api/dialog/')) {
    next();
    return;
  }
  const startedAt = Date.now();
  let warned = false;
  const warningTimer = setTimeout(() => {
    warned = true;
    console.warn(`[slow request pending] ${req.method} ${req.originalUrl} >2000ms`);
  }, 2000);
  warningTimer.unref();
  res.on('finish', () => {
    clearTimeout(warningTimer);
    const elapsedMs = Date.now() - startedAt;
    if (warned) {
      console.warn(`[slow request complete] ${req.method} ${req.originalUrl} ${res.statusCode} ${elapsedMs}ms`);
    }
  });
  res.on('close', () => clearTimeout(warningTimer));
  next();
});

let toolHealthPromise,toolHealthChecked=0;
app.get('/api/health', async (_req, res) => {
  if(!toolHealthPromise||Date.now()-toolHealthChecked>30000){toolHealthChecked=Date.now();toolHealthPromise=Promise.all([checkTool('ffmpeg'),checkTool('ffprobe')]);}
  const [ffmpeg, ffprobe] = await toolHealthPromise;
  res.json({
    ok: ffmpeg.ok && ffprobe.ok,
    studioTool: 'capture',
    activeJobs: [...jobs.values()].filter(j=>['queued','running'].includes(j.status)).length,
    apiVersion: 11,
    features: {
      timeRanges: true,
      previewFrames: true,
      automaticOutputFolder: true,
      fullGalleryPage: true,
      numberedPagination: true,
      sequentialOutputNumbers: true,
      relativeExclusionNumbers: true,
      filenameOnlyExclusionNumbers: true,
      appendCollisionSafe: true,
      desktopFileDrop: true,
      multiOutputModes: true,
    },
    ffmpeg,
    ffprobe,
    videoExtensions: Array.from(VIDEO_EXTENSIONS),
  });
});

app.post('/api/dialog/video', async (_req, res) => {
  try {
    const filePath = await chooseVideoFile();
    const suggestedOutputPath = await createSuggestedOutputFolder(filePath);
    res.json({ filePath, suggestedOutputPath });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/dialog/videos', async (_req, res) => {
  try {
    const filePaths = await chooseVideoFiles({ multiple: true });
    const suggestedOutputPath = filePaths[0]
      ? await createSuggestedOutputFolder(filePaths[0], { multiple: filePaths.length > 1 })
      : '';
    res.json({
      filePaths,
      suggestedOutputPath,
    });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/videos/resolve', async (req, res) => {
  try {
    const requestedPaths = Array.isArray(req.body?.filePaths) ? req.body.filePaths : [];
    if (requestedPaths.length < 1 || requestedPaths.length > MAX_VIDEO_SLOTS) {
      throw new Error(`한 번에 1개 이상 ${MAX_VIDEO_SLOTS}개 이하의 영상을 놓아 주세요.`);
    }

    const seen = new Set();
    const filePaths = [];
    for (const value of requestedPaths) {
      const filePath = path.resolve(String(value || '').trim());
      const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
      if (seen.has(key)) continue;
      await validateVideoPath(filePath);
      seen.add(key);
      filePaths.push(filePath);
    }

    const suggestedOutputPath = filePaths[0]
      ? await createSuggestedOutputFolder(filePaths[0], { multiple: filePaths.length > 1 })
      : '';
    res.json({ filePaths, suggestedOutputPath });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/output/suggest', async (req, res) => {
  try {
    const inputPath = String(req.body?.inputPath || '').trim();
    await validateVideoPath(inputPath);
    const outputPath = await createSuggestedOutputFolder(inputPath);
    res.json({ outputPath, outputRoot: path.dirname(outputPath) });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/dialog/folder', async (_req, res) => {
  try {
    const folderPath = await chooseFolder();
    res.json({ folderPath });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/preview/info', async (req, res) => {
  try {
    const inputPath = String(req.query.path || '').trim();
    await validateVideoPath(inputPath);
    const metadata = await probeVideo(inputPath);
    res.json({
      inputPath,
      originalName: path.basename(inputPath),
      duration: metadata.duration,
      durationLabel: formatDuration(metadata.duration),
      metadata,
    });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/preview/frame', async (req, res) => {
  try {
    const inputPath = String(req.query.path || '').trim();
    await validateVideoPath(inputPath);
    const requestedTime = Number(req.query.time || 0);
    const time = Number.isFinite(requestedTime) ? Math.max(0, requestedTime) : 0;
    const frame = await createPreviewFrame(inputPath, time);
    res.set('Cache-Control', 'private, max-age=60');
    res.type('jpg').send(frame);
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/probe', async (req, res) => {
  try {
    const payload = normalizeProbePayload(req.body);
    const info = await getProbeInfo(payload);
    res.json(info);
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/jobs/start', async (req, res) => {
  try {
    const payload = normalizeStartPayload(req.body);
    const job = await startExtraction(payload);
    res.json(publicJob(job));
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: '작업을 찾을 수 없습니다.' });
    return;
  }
  res.json(publicJob(job));
});

app.post('/api/jobs/:id/cancel', async (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) {
    res.status(404).json({ error: '작업을 찾을 수 없습니다.' });
    return;
  }

  job.cleanupOnCancel = req.body?.cleanup === 'delete' ? 'delete' : 'keep';
  job.cancelRequested = true;
  if (job.process && job.status === 'running') {
    job.process.kill('SIGTERM');
  }
  res.json(publicJob(job));
});

app.post('/api/folders/open', async (req, res) => {
  try {
    const folderPath = String(req.body?.folderPath || '').trim();
    const result = await registerFolder(folderPath);
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/folders/:folderId/images', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    const result = await listImages(folderPath, req.query);
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/folders/:folderId/image/:name', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    const name = safeBaseName(req.params.name);
    res.sendFile(path.join(folderPath, name));
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.get('/api/folders/:folderId/thumb/:name', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    const name = safeBaseName(req.params.name);
    const thumbPath = await ensureThumbnail(folderPath, name, Number(req.query.size || 180));
    res.sendFile(thumbPath);
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/folders/:folderId/rate', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    const filename = safeBaseName(req.body?.filename || '');
    const rating = String(req.body?.rating || '');
    const nextName = withRating(filename, rating);
    const from = path.join(folderPath, filename);
    const to = path.join(folderPath, nextName);

    if (filename !== nextName && fsSync.existsSync(to)) {
      res.status(409).json({
        error: '변경하려는 파일명이 이미 있습니다. 기존 파일을 확인하거나 다른 등급을 선택하세요.',
      });
      return;
    }

    if (filename !== nextName) {
      await fs.rename(from, to);
      await removeThumbsFor(folderPath, filename);
    }

    res.json({ image: await imageInfo(folderPath, nextName) });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/folders/:folderId/delete', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    const filename = safeBaseName(req.body?.filename || '');
    const record = await moveImageToDeleted(folderPath, filename);
    const token = crypto.randomUUID();
    deleteTokens.set(token, { folderPath, records: [record] });
    res.json({ deleted: true, undoToken: token });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/folders/:folderId/bulk-delete', async (req, res) => {
  try {
    const folderPath = getFolderPath(req.params.folderId);
    if (!Array.isArray(req.body?.filenames)) {
      throw new Error('삭제할 파일을 선택하세요.');
    }
    const filenames = Array.from(new Set(req.body.filenames.map((name) => safeBaseName(name))));
    if (filenames.length === 0) {
      throw new Error('삭제할 파일을 선택하세요.');
    }
    if (filenames.length > 1000) {
      throw new Error('한 번에 삭제할 수 있는 파일은 최대 1,000개입니다.');
    }

    const records = [];
    for (const filename of filenames) {
      records.push(await moveImageToDeleted(folderPath, filename));
    }
    const token = crypto.randomUUID();
    deleteTokens.set(token, { folderPath, records });
    res.json({
      deleted: true,
      deletedCount: records.length,
      undoToken: token,
      filenames: records.map((record) => path.basename(record.original)),
    });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.post('/api/folders/:folderId/undo-delete', async (req, res) => {
  try {
    const record = deleteTokens.get(String(req.body?.undoToken || ''));
    const folderPath = getFolderPath(req.params.folderId);
    if (!record || record.folderPath !== folderPath) {
      throw new Error('되돌릴 삭제 기록을 찾을 수 없습니다.');
    }
    const records = record.records || [record];
    for (const item of records) {
      if (fsSync.existsSync(item.original)) {
        throw new Error(`원래 파일명이 이미 존재합니다: ${path.basename(item.original)}`);
      }
    }
    const images = [];
    for (const item of records) {
      await fs.rename(item.deleted, item.original);
      images.push(await imageInfo(folderPath, path.basename(item.original)));
    }
    deleteTokens.delete(req.body.undoToken);
    res.json({ images, image: images[0] || null });
  } catch (error) {
    res.status(400).json({ error: userMessage(error) });
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({
    error: '지원하지 않는 API 요청입니다. 화면과 서버 버전이 다르면 서버를 다시 시작하세요.',
  });
});

if (isDev) {
  const vite = await import('vite');
  const viteServer = await vite.createServer({
    root: rootDir,
    server: { middlewareMode: true },
    appType: 'spa',
  });
  app.use(viteServer.middlewares);
} else {
  app.use(express.static(path.join(rootDir, 'dist')));
  app.use((req, res, next) => {
    if (req.method === 'GET' && req.accepts('html')) {
      res.sendFile(path.join(rootDir, 'dist', 'index.html'));
      return;
    }
    next();
  });
}

app.listen(port, host, () => {
  const url = `http://localhost:${port}`;
  console.log(`News Frame Capture: ${url}`);
  if (shouldOpenBrowser) {
    openBrowser(url, { preferChrome: shouldOpenChrome });
  }
});

function normalizeProbePayload(body) {
  const inputPaths = normalizeInputPaths(body);
  const inputPath = inputPaths[0];
  const fps = Number(body?.fps || 7);
  if (!Number.isInteger(fps) || fps < 3 || fps > 10) {
    throw new Error('FPS는 3부터 10까지 선택할 수 있습니다.');
  }
  return {
    inputPath,
    inputPaths,
    fps,
    excludeExact: String(body?.excludeExact || ''),
    excludePattern: String(body?.excludePattern || ''),
    timeRangesByPath: normalizeTimeRangeMap(body?.timeRangesByPath, inputPaths),
  };
}

function normalizeTimeRangeMap(rawMap, inputPaths) {
  const source = rawMap && typeof rawMap === 'object' ? rawMap : {};
  return Object.fromEntries(
    inputPaths.map((inputPath) => {
      const raw = source[inputPath] && typeof source[inputPath] === 'object' ? source[inputPath] : {};
      return [inputPath, {
        include: normalizeTimeRangeList(raw.include),
        exclude: normalizeTimeRangeList(raw.exclude),
      }];
    }),
  );
}

function normalizeTimeRangeList(value) {
  if (!Array.isArray(value)) return [];
  if (value.length > 200) throw new Error('영상별 구간은 최대 200개까지 지정할 수 있습니다.');
  return value.map((range) => {
    const start = Number(range?.start);
    const end = Number(range?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error('영상 구간의 시작과 끝 값을 확인하세요.');
    }
    return { start, end };
  });
}

function normalizeInputPaths(body) {
  const rawPaths = Array.isArray(body?.inputPaths)
    ? body.inputPaths
    : [body?.inputPath];
  const inputPaths = rawPaths
    .map((value) => String(value || '').trim())
    .filter(Boolean);

  if (inputPaths.length === 0) throw new Error('영상 경로를 입력하세요.');
  if (inputPaths.length > 100) throw new Error('영상은 최대 100개까지 처리할 수 있습니다.');
  return inputPaths;
}

function normalizeStartPayload(body) {
  const payload = normalizeProbePayload(body);
  const outputPath = String(body?.outputPath || '').trim();
  const quality = Number(body?.quality || 90);
  const outputWidth = body?.outputWidth === 'original' ? 'original' : Number(body?.outputWidth || 0);
  const prefixCapture = body?.prefixCapture !== false;
  const folderMode = ['append', 'overwrite', 'new'].includes(body?.folderMode)
    ? body.folderMode
    : 'append';
  const outputPathMode = body?.outputPathMode === 'exact' ? 'exact' : 'root';
  const multiOutputMode = body?.multiOutputMode === 'first' ? 'first' : 'separate';

  if (!outputPath) throw new Error('출력 폴더 경로를 입력하세요.');
  if (!Number.isFinite(quality) || quality < 70 || quality > 100) {
    throw new Error('JPG 품질은 70부터 100까지 선택할 수 있습니다.');
  }
  if (!['original', 1920, 1280, 960].includes(outputWidth)) {
    throw new Error('출력 크기 값을 확인하세요.');
  }

  return {
    ...payload,
    outputPath,
    quality,
    outputWidth,
    prefixCapture,
    folderMode,
    outputPathMode,
    multiOutputMode,
  };
}

async function getProbeInfo(payload) {
  const rules = parseExcludeRules({
    exactText: payload.excludeExact,
    patternText: payload.excludePattern,
  });

  const videos = [];
  for (const inputPath of payload.inputPaths || [payload.inputPath]) {
    await validateVideoPath(inputPath);

    const metadata = await probeVideo(inputPath);
    const estimatedTotal = Math.max(0, Math.ceil(metadata.duration * payload.fps));
    const timeRanges = clipTimeRanges(payload.timeRangesByPath?.[inputPath], metadata.duration);
    let expectedCreated = 0;
    for (let frameNumber = 1; frameNumber <= estimatedTotal; frameNumber += 1) {
      if (!isInsideIncludedRange(frameNumber, payload.fps, timeRanges)) continue;
      if (isInsideExcludedRange(frameNumber, payload.fps, timeRanges)) continue;
      expectedCreated += 1;
    }
    const excludedEstimate = Math.max(0, estimatedTotal - expectedCreated);
    videos.push({
      inputPath,
      originalName: path.basename(inputPath),
      sourceBase: path.basename(inputPath, path.extname(inputPath)),
      metadata,
      durationLabel: formatDuration(metadata.duration),
      estimatedTotal,
      excludedEstimate,
      expectedCreated,
      timeRanges,
    });
  }

  const first = videos[0];
  const estimatedTotal = videos.reduce((sum, video) => sum + video.estimatedTotal, 0);
  const excludedEstimate = videos.reduce((sum, video) => sum + video.excludedEstimate, 0);

  return {
    inputPath: first.inputPath,
    originalName: videos.length === 1 ? first.originalName : `${first.originalName} 외 ${videos.length - 1}개`,
    sourceBase: first.sourceBase,
    metadata: first.metadata,
    durationLabel: first.durationLabel,
    estimatedTotal,
    excludedEstimate,
    expectedCreated: Math.max(0, estimatedTotal - excludedEstimate),
    rules: serializeRules(rules),
    videoCount: videos.length,
    videos,
  };
}

async function startExtraction(payload) {
  const toolStatus = await Promise.all([checkTool('ffmpeg'), checkTool('ffprobe')]);
  if (!toolStatus[0].ok || !toolStatus[1].ok) {
    throw new Error('FFmpeg와 FFprobe가 필요합니다. macOS에서는 brew install ffmpeg 로 설치하세요.');
  }

  const info = await getProbeInfo(payload);
  if (info.rules.errors.length > 0) {
    throw new Error(info.rules.errors.join('\n'));
  }

  const outputRoot = path.resolve(payload.outputPath);
  await ensureWritableFolder(outputRoot);
  const outputPaths = await prepareOutputFolders(payload, info.videos);
  const preparedVideos = info.videos.map((video, index) => ({
    ...video,
    outputPath: outputPaths[index],
  }));
  const freeBytes = await diskFreeBytes(outputRoot);
  const lowDiskWarning =
    freeBytes > 0 && freeBytes < 1_000_000_000
      ? '디스크 여유 공간이 1GB 미만입니다. 추출 전 공간을 확인하세요.'
      : '';

  const id = crypto.randomUUID();
  const rules = parseExcludeRules({
    exactText: payload.excludeExact,
    patternText: payload.excludePattern,
  });
  const job = {
    id,
    status: 'queued',
    command: '',
    inputPath: info.videos[0].inputPath,
    inputPaths: payload.inputPaths,
    outputPath: outputRoot,
    reviewPath: preparedVideos[0].outputPath,
    sourceBase: info.videos[0].sourceBase,
    fps: payload.fps,
    quality: payload.quality,
    outputWidth: payload.outputWidth,
    prefixCapture: payload.prefixCapture,
    multiOutputMode: payload.multiOutputMode,
    folderMode: payload.folderMode,
    estimatedTotal: info.estimatedTotal,
    excludedEstimate: info.excludedEstimate,
    videoCount: info.videos.length,
    currentVideoIndex: 0,
    videos: preparedVideos.map((video, index) => ({
      ...video,
      index,
      status: 'queued',
      command: '',
      processedFrames: 0,
      outputFrameNumber: 0,
      createdCount: 0,
      excludedCount: 0,
      currentTime: 0,
      currentTimeLabel: '00:00:00',
      error: '',
      createdFiles: [],
    })),
    processedFrames: 0,
    createdCount: 0,
    excludedCount: 0,
    currentTime: 0,
    currentTimeLabel: '00:00:00',
    startedAt: Date.now(),
    endedAt: null,
    error: '',
    warning: lowDiskWarning,
    logs: [],
    createdFiles: [],
    cleanupOnCancel: 'keep',
    cancelRequested: false,
    process: null,
    rules,
  };
  jobs.set(id, job);
  runExtraction(job).catch((error) => {
    job.status = 'failed';
    job.error = userMessage(error);
    job.endedAt = Date.now();
    pushLog(job, error.stack || error.message);
  });
  return job;
}

async function prepareOutputFolder(payload, sourceBase, videoCount) {
  const outputRoot = path.resolve(payload.outputPath);
  let outputPath = payload.outputPathMode === 'exact' && videoCount === 1
    ? outputRoot
    : path.join(outputRoot, sourceBase);
  const exists = fsSync.existsSync(outputPath);

  if (exists && payload.folderMode === 'new') {
    outputPath = await uniquePath(outputPath);
  }

  await fs.mkdir(outputPath, { recursive: true });

  if (exists && payload.folderMode === 'overwrite') {
    const entries = await fs.readdir(outputPath);
    const matcher = generatedFrameRegex(sourceBase);
    await Promise.all(
      entries
        .filter((name) => matcher.test(name))
        .map((name) => fs.unlink(path.join(outputPath, name)).catch(() => undefined)),
    );
    await fs.rm(path.join(outputPath, '.nfc_thumbs'), { recursive: true, force: true });
  }

  return outputPath;
}

async function prepareOutputFolders(payload, videos) {
  if (payload.multiOutputMode !== 'first' || videos.length <= 1) {
    const outputPaths = [];
    for (const video of videos) {
      outputPaths.push(await prepareOutputFolder(payload, video.sourceBase, videos.length));
    }
    return outputPaths;
  }

  const outputRoot = path.resolve(payload.outputPath);
  let outputPath = path.join(outputRoot, videos[0].sourceBase);
  const exists = fsSync.existsSync(outputPath);
  if (exists && payload.folderMode === 'new') {
    outputPath = await uniquePath(outputPath);
  }
  await fs.mkdir(outputPath, { recursive: true });

  if (exists && payload.folderMode === 'overwrite') {
    const entries = await fs.readdir(outputPath);
    const matchers = videos.map((video) => generatedFrameRegex(video.sourceBase));
    await Promise.all(
      entries
        .filter((name) => matchers.some((matcher) => matcher.test(name)))
        .map((name) => fs.unlink(path.join(outputPath, name)).catch(() => undefined)),
    );
    await fs.rm(path.join(outputPath, '.nfc_thumbs'), { recursive: true, force: true });
  }

  return videos.map(() => outputPath);
}

async function createSuggestedOutputFolder(inputPath, { multiple = false } = {}) {
  const sourceBase = path.basename(inputPath, path.extname(inputPath));
  const screenshotRoot = path.join(path.dirname(inputPath), 'Screenshot');
  const outputPath = multiple ? screenshotRoot : path.join(screenshotRoot, sourceBase);
  await fs.mkdir(outputPath, { recursive: true });
  return outputPath;
}

async function runExtraction(job) {
  job.status = 'running';
  for (let index = 0; index < job.videos.length; index += 1) {
    if (job.cancelRequested) break;
    const item = job.videos[index];
    job.currentVideoIndex = index;
    job.inputPath = item.inputPath;
    job.sourceBase = item.sourceBase;
    if (job.folderMode === 'append') {
      item.outputFrameNumber = await highestExistingFrameNumber(item.outputPath, item.sourceBase);
    }
    item.status = 'running';
    try {
      await runExtractionItem(job, item);
      if (job.cancelRequested) {
        item.status = 'cancelled';
        break;
      }
      item.status = 'done';
    } catch (error) {
      item.status = job.cancelRequested ? 'cancelled' : 'failed';
      item.error = userMessage(error);
      throw error;
    }
  }

  job.endedAt = Date.now();
  if (job.cancelRequested) {
    job.status = 'cancelled';
    if (job.cleanupOnCancel === 'delete') {
      await cleanupCreatedFiles(job);
    }
    return;
  }
  job.status = 'done';
}

async function runExtractionItem(job, item) {
  const filter = buildVideoFilters({ fps: job.fps, outputWidth: job.outputWidth });
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'warning',
    '-progress',
    'pipe:2',
    '-i',
    item.inputPath,
    '-vf',
    filter,
    '-q:v',
    String(qualityToQscale(job.quality)),
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    'pipe:1',
  ];
  item.command = `ffmpeg ${args.map(shellQuote).join(' ')}`;
  job.command = item.command;

  const child = spawnLimited('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  job.process = child;
  let buffer = Buffer.alloc(0);
  let processing = Promise.resolve();
  let processingError = null;

  child.stderr.on('data', (chunk) => {
    parseProgress(job, item, chunk.toString());
  });

  child.stdout.on('data', (chunk) => {
    child.stdout.pause();
    processing = processing
      .then(async () => {
        buffer = Buffer.concat([buffer, chunk]);
        buffer = await extractAvailableJpegs(buffer, job, item);
      })
      .catch((error) => {
        processingError ||= error;
        if (job.process) job.process.kill('SIGTERM');
      })
      .finally(() => child.stdout.resume());
  });

  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', async (code) => {
      try {
        await processing;
        job.process = null;
        if (processingError) throw processingError;
        if (job.cancelRequested) {
          resolve();
          return;
        }
        if (code === 0) {
          resolve();
          return;
        }
        job.error = `FFmpeg가 종료 코드 ${code}로 실패했습니다.`;
        reject(new Error(job.error));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function extractAvailableJpegs(buffer, job, item) {
  let current = buffer;

  while (current.length > 0) {
    const start = findMarker(current, 0xff, 0xd8, 0);
    if (start < 0) {
      return current.slice(Math.max(0, current.length - 1));
    }
    if (start > 0) {
      current = current.slice(start);
    }

    const end = findMarker(current, 0xff, 0xd9, 2);
    if (end < 0) {
      return current;
    }

    const image = current.slice(0, end + 2);
    current = current.slice(end + 2);
    await handleFrame(job, item, image);
  }

  return current;
}

async function handleFrame(job, item, imageBuffer) {
  if (job.cancelRequested) return;
  job.processedFrames += 1;
  item.processedFrames += 1;
  const sourceFrameNumber = item.processedFrames;

  if (!isInsideIncludedRange(sourceFrameNumber, job.fps, item.timeRanges)) {
    job.excludedCount += 1;
    item.excludedCount += 1;
    return;
  }
  if (isInsideExcludedRange(sourceFrameNumber, job.fps, item.timeRanges)) {
    job.excludedCount += 1;
    item.excludedCount += 1;
    return;
  }

  let target;
  while (true) {
    do {
      item.outputFrameNumber += 1;
    } while (isExcluded(item.outputFrameNumber, job.rules));

    const filename = frameFilename({
      sourceBase: item.sourceBase,
      prefixCapture: job.prefixCapture,
      frameNumber: item.outputFrameNumber,
      estimatedTotal: Math.max(1, item.expectedCreated),
    });
    target = path.join(item.outputPath, filename);
    try {
      await fs.writeFile(target, imageBuffer, { flag: 'wx' });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }

  job.createdFiles.push(target);
  item.createdFiles.push(target);
  job.createdCount += 1;
  item.createdCount += 1;
}

async function highestExistingFrameNumber(folderPath, sourceBase) {
  const matcher = generatedFrameRegex(sourceBase);
  const entries = await fs.readdir(folderPath);
  return entries.reduce((highest, filename) => {
    if (!matcher.test(filename)) return highest;
    const number = parseName(filename).number;
    return Number.isFinite(number) ? Math.max(highest, number) : highest;
  }, 0);
}

async function validateVideoPath(inputPath) {
  if (!inputPath || !isAllowedVideo(inputPath)) {
    throw new Error('.ts, .mpg, .avi 등 지원되는 영상 파일을 선택하세요.');
  }
  const stat = await fs.stat(inputPath);
  if (!stat.isFile()) throw new Error(`영상 파일을 찾을 수 없습니다: ${inputPath}`);
}

function clipTimeRanges(ranges, duration) {
  const clip = (list) => (Array.isArray(list) ? list : [])
    .map((range) => ({
      start: Math.max(0, Math.min(duration, Number(range.start))),
      end: Math.max(0, Math.min(duration, Number(range.end))),
    }))
    .filter((range) => range.end > range.start)
    .sort((a, b) => a.start - b.start);
  return { include: clip(ranges?.include), exclude: clip(ranges?.exclude) };
}

function isInsideIncludedRange(frameNumber, fps, ranges) {
  const time = Math.max(0, (frameNumber - 1) / fps);
  const includes = ranges?.include || [];
  return includes.length === 0 || includes.some((range) => time >= range.start && time < range.end);
}

function isInsideExcludedRange(frameNumber, fps, ranges) {
  const time = Math.max(0, (frameNumber - 1) / fps);
  return (ranges?.exclude || []).some((range) => time >= range.start && time < range.end);
}

function createPreviewFrame(inputPath, time) {
  return new Promise((resolve, reject) => {
    const child = spawnLimited('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      String(time),
      '-i',
      inputPath,
      '-frames:v',
      '1',
      '-vf',
      'scale=640:-2',
      '-q:v',
      '5',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('미리보기 이미지를 만드는 데 시간이 너무 오래 걸립니다.'));
    }, 15000);
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const frame = Buffer.concat(chunks);
      if (code === 0 && frame.length > 0) resolve(frame);
      else reject(new Error(stderr.trim() || '미리보기 이미지를 만들지 못했습니다.'));
    });
  });
}

function parseProgress(job, item, text) {
  pushLog(job, text);
  for (const line of text.split(/\r?\n/)) {
    const [key, value] = line.split('=');
    if (key === 'out_time_ms') {
      const seconds = Number(value) / 1_000_000;
      if (Number.isFinite(seconds)) {
        job.currentTime = seconds;
        job.currentTimeLabel = formatDuration(seconds);
        item.currentTime = seconds;
        item.currentTimeLabel = job.currentTimeLabel;
      }
    }
    if (key === 'out_time') {
      const parsed = parseTime(value);
      if (parsed !== null) {
        job.currentTime = parsed;
        job.currentTimeLabel = formatDuration(parsed);
        item.currentTime = parsed;
        item.currentTimeLabel = job.currentTimeLabel;
      }
    }
  }
}

function publicJob(job) {
  const elapsedSeconds = job.endedAt
    ? Math.round((job.endedAt - job.startedAt) / 1000)
    : Math.round((Date.now() - job.startedAt) / 1000);
  const remainingEstimate = Math.max(0, job.estimatedTotal - job.processedFrames);
  const progress =
    job.estimatedTotal > 0 ? Math.min(100, Math.round((job.processedFrames / job.estimatedTotal) * 100)) : 0;
  const currentVideo = job.videos?.[job.currentVideoIndex] || null;

  return {
    id: job.id,
    status: job.status,
    inputPath: job.inputPath,
    outputPath: job.outputPath,
    reviewPath: job.reviewPath,
    fps: job.fps,
    quality: job.quality,
    outputWidth: job.outputWidth,
    prefixCapture: job.prefixCapture,
    videoCount: job.videoCount || 1,
    currentVideoIndex: job.currentVideoIndex || 0,
    currentVideo: currentVideo
      ? {
          index: currentVideo.index,
          status: currentVideo.status,
          inputPath: currentVideo.inputPath,
          originalName: currentVideo.originalName,
          outputPath: currentVideo.outputPath,
          estimatedTotal: currentVideo.estimatedTotal,
          processedFrames: currentVideo.processedFrames,
          createdCount: currentVideo.createdCount,
          excludedCount: currentVideo.excludedCount,
          progress:
            currentVideo.estimatedTotal > 0
              ? Math.min(100, Math.round((currentVideo.processedFrames / currentVideo.estimatedTotal) * 100))
              : 0,
          currentTimeLabel: currentVideo.currentTimeLabel,
          error: currentVideo.error,
        }
      : null,
    videos: (job.videos || []).map((video) => ({
      index: video.index,
      status: video.status,
      originalName: video.originalName,
      outputPath: video.outputPath,
      estimatedTotal: video.estimatedTotal,
      processedFrames: video.processedFrames,
      createdCount: video.createdCount,
      excludedCount: video.excludedCount,
    })),
    estimatedTotal: job.estimatedTotal,
    excludedEstimate: job.excludedEstimate,
    processedFrames: job.processedFrames,
    createdCount: job.createdCount,
    excludedCount: job.excludedCount,
    remainingEstimate,
    currentTime: job.currentTime,
    currentTimeLabel: job.currentTimeLabel,
    progress,
    elapsedSeconds,
    warning: job.warning,
    error: job.error,
    command: job.command,
    logs: job.logs.slice(-20),
  };
}

async function registerFolder(folderPath) {
  if (!folderPath) throw new Error('폴더 경로를 입력하세요.');
  const resolved = path.resolve(folderPath);
  const stat = await fs.stat(resolved);
  if (!stat.isDirectory()) throw new Error('폴더를 찾을 수 없습니다.');
  let id = folderIdsByPath.get(resolved);
  if (!id) {
    id = crypto.randomUUID();
    folderIdsByPath.set(resolved, id);
    folders.set(id, resolved);
  }
  const listed = await listImages(resolved, { page: 1, pageSize: 1 });
  return { folderId: id, folderPath: resolved, total: listed.total };
}

function getFolderPath(folderId) {
  const folderPath = folders.get(folderId);
  if (!folderPath) throw new Error('폴더를 다시 열어 주세요.');
  return folderPath;
}

async function listImages(folderPath, query) {
  const page = Math.max(1, Number(query.page || 1));
  const pageSize = Math.min(5000, Math.max(20, Number(query.pageSize || 200)));
  const sort = String(query.sort || 'filenameAsc');
  const ratingFilter = String(query.rating || 'all');
  const search = String(query.search || '').trim().toLowerCase();
  const rangeStart = query.rangeStart ? Number(query.rangeStart) : null;
  const rangeEnd = query.rangeEnd ? Number(query.rangeEnd) : null;

  const entries = await fs.readdir(folderPath, { withFileTypes: true });
  const images = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isImageFile(entry.name)) continue;
    const info = await imageInfo(folderPath, entry.name);
    if (ratingFilter === 'none' && info.rating) continue;
    if (/^S{1,6}$/.test(ratingFilter) && info.rating !== ratingFilter) continue;
    if (search && !info.filename.toLowerCase().includes(search)) continue;
    if (Number.isFinite(rangeStart) && info.number !== null && info.number < rangeStart) continue;
    if (Number.isFinite(rangeEnd) && info.number !== null && info.number > rangeEnd) continue;
    images.push(info);
  }

  images.sort((a, b) => sortImages(a, b, sort));
  const total = images.length;
  const start = (page - 1) * pageSize;
  return {
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    images: images.slice(start, start + pageSize),
  };
}

async function imageInfo(folderPath, filename) {
  const parsed = parseName(filename);
  const stat = await fs.stat(path.join(folderPath, filename));
  return {
    id: encodeURIComponent(filename),
    filename,
    rating: parsed.rating,
    number: parsed.number,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

function sortImages(a, b, sort) {
  if (sort === 'filenameDesc') return compareFilename(b, a);
  if (sort === 'numberAsc') return compareNumber(a, b) || compareFilename(a, b);
  if (sort === 'numberDesc') return compareNumber(b, a) || compareFilename(a, b);
  if (sort === 'rating') return ratingRank(b.rating) - ratingRank(a.rating) || compareFilename(a, b);
  if (sort === 'mtime') return b.mtimeMs - a.mtimeMs || compareFilename(a, b);
  return compareFilename(a, b);
}

function compareFilename(a, b) {
  return filenameCollator.compare(a.filename, b.filename);
}

function compareNumber(a, b) {
  if (a.number === null && b.number === null) return 0;
  if (a.number === null) return 1;
  if (b.number === null) return -1;
  return a.number - b.number;
}

function ratingRank(rating) {
  return rating ? rating.length : 0;
}

async function ensureThumbnail(folderPath, filename, requestedSize) {
  const size = [120, 160, 200, 240, 320].includes(requestedSize) ? requestedSize : 180;
  const source = path.join(folderPath, filename);
  const stat = await fs.stat(source);
  const thumbDir = path.join(folderPath, '.nfc_thumbs');
  await fs.mkdir(thumbDir, { recursive: true });
  const hash = crypto
    .createHash('sha1')
    .update(`${filename}:${stat.size}:${stat.mtimeMs}:${size}`)
    .digest('hex');
  const thumbPath = path.join(thumbDir, `${hash}.jpg`);
  const key = thumbnailKey(folderPath, filename, size);
  thumbPaths.set(key, thumbPath);
  if (fsSync.existsSync(thumbPath)) return thumbPath;

  if (!thumbPromises.has(key)) {
    thumbPromises.set(
      key,
      withThumbnailSlot(() => createThumbnail(source, thumbPath, size)).finally(() => thumbPromises.delete(key)),
    );
  }
  await thumbPromises.get(key);
  return thumbPath;
}

function createThumbnail(source, target, size) {
  return new Promise((resolve, reject) => {
    const child = spawnLimited('ffmpeg', [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      source,
      '-vf',
      `scale=${size}:-2`,
      '-q:v',
      '7',
      target,
    ]);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('썸네일 생성에 실패했습니다.'));
    });
  });
}

async function removeThumbsFor(folderPath, filename) {
  const sizes = [120, 160, 180, 200, 240, 320];
  await Promise.all(
    sizes.map(async (size) => {
      const key = thumbnailKey(folderPath, filename, size);
      const thumbPath = thumbPaths.get(key);
      thumbPaths.delete(key);
      if (thumbPath) await fs.unlink(thumbPath).catch(() => undefined);
    }),
  );
}

function thumbnailKey(folderPath, filename, size) {
  return `${folderPath}\0${filename}\0${size}`;
}

async function withThumbnailSlot(task) {
  if (activeThumbnailTasks >= MAX_THUMBNAIL_TASKS) {
    await new Promise((resolve) => thumbnailWaiters.push(resolve));
  } else {
    activeThumbnailTasks += 1;
  }
  try {
    return await task();
  } finally {
    const next = thumbnailWaiters.shift();
    if (next) {
      next();
    } else {
      activeThumbnailTasks -= 1;
    }
  }
}

async function moveImageToDeleted(folderPath, filename) {
  const source = path.join(folderPath, filename);
  const deletedDir = path.join(folderPath, '_deleted');
  await fs.mkdir(deletedDir, { recursive: true });
  const target = await uniquePath(path.join(deletedDir, filename));
  await fs.rename(source, target);
  await removeThumbsFor(folderPath, filename);
  return { original: source, deleted: target };
}

async function cleanupCreatedFiles(job) {
  await Promise.all(job.createdFiles.map((filePath) => fs.unlink(filePath).catch(() => undefined)));
  job.createdFiles = [];
  job.createdCount = 0;
}

async function uniquePath(targetPath) {
  if (!fsSync.existsSync(targetPath)) return targetPath;
  const ext = path.extname(targetPath);
  const base = targetPath.slice(0, -ext.length);
  for (let index = 1; index < 1000; index += 1) {
    const candidate = `${base}_${index}${ext}`;
    if (!fsSync.existsSync(candidate)) return candidate;
  }
  throw new Error('새 이름을 만들 수 없습니다.');
}

function findMarker(buffer, first, second, offset) {
  for (let index = offset; index < buffer.length - 1; index += 1) {
    if (buffer[index] === first && buffer[index + 1] === second) return index;
  }
  return -1;
}

function parseTime(value) {
  const match = String(value || '').match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function pushLog(job, text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return;
  job.logs.push(trimmed);
  if (job.logs.length > 60) job.logs.splice(0, job.logs.length - 60);
}

function openBrowser(url, { preferChrome = false } = {}) {
  const platform = process.platform;
  if (preferChrome && platform === 'win32') {
    const chromePath = findWindowsChrome();
    if (chromePath) {
      spawnDetached(chromePath, ['--new-tab', url]);
      return;
    }
    console.warn('Chrome을 찾지 못해 기본 브라우저로 엽니다.');
  }
  const command =
    platform === 'win32' ? 'cmd.exe' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args =
    platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawnDetached(command, args);
}

function findWindowsChrome() {
  const candidates = [
    process.env.PROGRAMFILES,
    process.env['PROGRAMFILES(X86)'],
    process.env.LOCALAPPDATA,
  ]
    .filter(Boolean)
    .map((root) => path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  return candidates.find((candidate) => fsSync.existsSync(candidate)) || '';
}

function spawnDetached(command, args) {
  try {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
  } catch (error) {
    console.warn(`브라우저 자동 열기에 실패했습니다: ${error.message}`);
  }
}

function shellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=,-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

function userMessage(error) {
  if (!error) return '알 수 없는 오류가 발생했습니다.';
  if (error.code === 'ENOENT') return '파일 또는 폴더를 찾을 수 없습니다.';
  if (error.code === 'EACCES' || error.code === 'EPERM') return '파일 권한을 확인하세요.';
  return error.message || String(error);
}

function spawnLimited(command,args,options) {
  const limited=['-threads','1','-filter_threads','1','-filter_complex_threads','1',...args.slice(0,-1),'-threads','1',args.at(-1)];
  const child=spawn(command,limited,options);
  try { os.setPriority(child.pid,os.constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
  return child;
}

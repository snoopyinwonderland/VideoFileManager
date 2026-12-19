import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const VIDEO_EXTENSIONS = new Set([
  '.ts',
  '.mts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.avi',
  '.mp4',
  '.mov',
  '.mkv',
]);

export function isAllowedVideo(filePath) {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

export async function checkTool(command) {
  try {
    const { stdout, stderr } = await run(command, ['-version'], { timeoutMs: 15000 });
    const firstLine = `${stdout}${stderr}`.split('\n').find(Boolean) || '';
    return { ok: true, version: firstLine.trim() };
  } catch (error) {
    return { ok: false, version: '', error: error.message };
  }
}

export async function probeVideo(inputPath) {
  const { stdout } = await run('ffprobe', [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    inputPath,
  ]);

  const data = JSON.parse(stdout);
  const videoStream = data.streams?.find((stream) => stream.codec_type === 'video') || {};
  const duration = Number(data.format?.duration || videoStream.duration || 0);
  const frameRate = parseFrameRate(videoStream.avg_frame_rate || videoStream.r_frame_rate);

  return {
    duration: Number.isFinite(duration) ? duration : 0,
    width: Number(videoStream.width || 0),
    height: Number(videoStream.height || 0),
    codec: videoStream.codec_name || '',
    format: data.format?.format_name || '',
    frameRate,
  };
}

function parseFrameRate(value) {
  const [numerator, denominator = '1'] = String(value || '').split('/');
  const top = Number(numerator);
  const bottom = Number(denominator);
  if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= 0 || bottom <= 0) return 0;
  return top / bottom;
}

export async function chooseVideoFile() {
  const files = await chooseVideoFiles({ multiple: false });
  return files[0];
}

export async function chooseVideoFiles({ multiple = true } = {}) {
  if (os.platform() === 'win32') {
    return chooseWindowsVideoFiles({ multiple });
  }
  ensureDialogSupport();
  return chooseMacVideoFiles({ multiple });
}

async function chooseMacVideoFiles({ multiple }) {
  const script = [
    `set chosenFiles to choose file with prompt "영상 선택"${multiple ? ' with multiple selections allowed' : ''}`,
    'set outputText to ""',
    'if class of chosenFiles is not list then set chosenFiles to {chosenFiles}',
    'repeat with chosenFile in chosenFiles',
    'set outputText to outputText & POSIX path of chosenFile & linefeed',
    'end repeat',
    'outputText',
  ];
  const { stdout } = await run(
    'osascript',
    script.flatMap((line) => ['-e', line]),
    { timeoutMs: 0 },
  );
  const files = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (files.length === 0) throw new Error('영상 선택이 취소되었습니다.');
  return files;
}

export async function chooseFolder() {
  if (os.platform() === 'win32') {
    return chooseWindowsFolder();
  }
  ensureDialogSupport();
  const script = [
    'set chosenFolder to choose folder with prompt "출력 폴더 선택"',
    'POSIX path of chosenFolder',
  ];
  const { stdout } = await run(
    'osascript',
    script.flatMap((line) => ['-e', line]),
    { timeoutMs: 0 },
  );
  return stdout.trim().replace(/\/$/, '');
}

export async function ensureWritableFolder(folderPath) {
  await fs.mkdir(folderPath, { recursive: true });
  await fs.access(folderPath, fsConstants.W_OK);
  const testPath = path.join(folderPath, `.nfc_write_test_${Date.now()}`);
  await fs.writeFile(testPath, 'ok', { flag: 'wx' });
  await fs.unlink(testPath);
}

export async function diskFreeBytes(targetPath) {
  if (os.platform() === 'win32') {
    const resolved = path.resolve(targetPath);
    const script = [
      '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
      `$path = ${JSON.stringify(resolved)}`,
      '$root = [System.IO.Path]::GetPathRoot($path)',
      '$driveName = $root.Substring(0, 1)',
      '$drive = Get-PSDrive -Name $driveName -ErrorAction Stop',
      '[Console]::WriteLine([int64]$drive.Free)',
    ].join('; ');
    const { stdout } = await run('powershell.exe', [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      script,
    ]);
    const free = Number(stdout.trim());
    return Number.isFinite(free) ? free : 0;
  }

  const existing = await nearestExistingPath(targetPath);
  const { stdout } = await run('df', ['-Pk', existing]);
  const lines = stdout.trim().split('\n');
  const last = lines[lines.length - 1] || '';
  const parts = last.trim().split(/\s+/);
  const availableKb = Number(parts[3] || 0);
  return Number.isFinite(availableKb) ? availableKb * 1024 : 0;
}

export function qualityToQscale(quality) {
  const normalized = Math.min(100, Math.max(70, Number(quality) || 90));
  return Math.round(2 + (100 - normalized) * 0.27);
}

export function buildVideoFilters({ fps, outputWidth }) {
  const filters = [`fps=${fps}`];
  if (outputWidth && outputWidth !== 'original') {
    filters.push(`scale=${Number(outputWidth)}:-2`);
  }
  return filters.join(',');
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00:00';
  const total = Math.floor(seconds);
  const h = String(Math.floor(total / 3600)).padStart(2, '0');
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function ensureDialogSupport() {
  if (os.platform() !== 'darwin') {
    throw new Error('파일 선택 대화상자는 현재 macOS와 Windows에서 지원됩니다. 경로를 직접 입력하세요.');
  }
}

async function chooseWindowsVideoFiles({ multiple }) {
  const script = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    '$dialog.Title = "영상 선택"',
    '$dialog.Filter = "Video Files (*.ts;*.mts;*.m2ts;*.mpg;*.mpeg;*.avi;*.mp4;*.mov;*.mkv)|*.ts;*.mts;*.m2ts;*.mpg;*.mpeg;*.avi;*.mp4;*.mov;*.mkv|All Files (*.*)|*.*"',
    `$dialog.Multiselect = ${multiple ? '$true' : '$false'}`,
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dialog.FileNames -join [Environment]::NewLine) }',
  ].join('; ');
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script,
  ], { timeoutMs: 0 });
  const files = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (files.length === 0) throw new Error('영상 선택이 취소되었습니다.');
  return files;
}

async function chooseWindowsFolder() {
  const script = [
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    '$dialog.Description = "출력 폴더 선택"',
    '$dialog.ShowNewFolderButton = $true',
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dialog.SelectedPath) }',
  ].join('; ');
  const { stdout } = await run('powershell.exe', [
    '-NoProfile',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script,
  ], { timeoutMs: 0 });
  const selected = stdout.trim();
  if (!selected) throw new Error('폴더 선택이 취소되었습니다.');
  return selected;
}

async function nearestExistingPath(targetPath) {
  let current = path.resolve(targetPath);
  while (current !== path.dirname(current)) {
    try {
      const stat = await fs.stat(current);
      if (stat.isDirectory()) return current;
      return path.dirname(current);
    } catch {
      current = path.dirname(current);
    }
  }
  return current;
}

function run(command, args, { timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = timeoutMs > 0 ? setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`${command} 실행 시간이 초과되었습니다.`));
    }, timeoutMs) : null;

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.trim() || `${command} 종료 코드 ${code}`));
      }
    });
  });
}

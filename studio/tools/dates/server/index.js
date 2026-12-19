import express from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const isDev = process.argv.includes('--dev') || process.env.NODE_ENV !== 'production';
const shouldOpenChrome = process.argv.includes('--open-chrome');
const shouldOpenBrowser = process.argv.includes('--open') || shouldOpenChrome;
const port = Number(process.env.PORT || 3100);
const host = process.env.HOST || '127.0.0.1';
const app = express();
let activeMutations=0;
app.use((req,res,next)=>{if(req.method==='POST'&&req.path==='/api/files/dates'){activeMutations++;res.on('finish',()=>activeMutations--);}next();});


app.use((req,res,next)=>{
  const host=req.headers.host;
  const origin=req.headers.origin;
  const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
  if(!hosts.includes(host)||(origin&&!hosts.some(h=>origin===`http://${h}`)))return res.status(403).json({error:'이 PC의 작업실 화면에서 실행하세요.'});
  next();
});

app.use(express.json({ limit: '32kb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    studioTool: 'dates',
    activeMutations,
    apiVersion: 2,
    platform: process.platform,
    features: { desktopFileDrop: true },
  });
});

app.post('/api/files/choose', async (_req, res) => {
  try {
    if (process.platform !== 'win32') {
      res.status(501).json({ error: '현재 파일 선택 기능은 Windows에서 지원됩니다.' });
      return;
    }
    const filePaths = await chooseWindowsFiles();
    if (!filePaths.length) {
      res.json({ cancelled: true });
      return;
    }
    const files = await Promise.all(filePaths.map(fileInfo));
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    res.json({ files });
  } catch (error) {
    res.status(statusFor(error)).json({ error: userMessage(error) });
  }
});

app.post('/api/files/resolve', async (req, res) => {
  try {
    const requestedPaths = Array.isArray(req.body?.filePaths) ? req.body.filePaths : [];
    if (requestedPaths.length < 1 || requestedPaths.length > 500) {
      throw new Error('한 번에 1개 이상 500개 이하의 파일을 놓아 주세요.');
    }

    const seen = new Set();
    const filePaths = [];
    for (const value of requestedPaths) {
      const filePath = path.resolve(String(value || '').trim());
      const key = process.platform === 'win32' ? filePath.toLowerCase() : filePath;
      if (seen.has(key)) continue;
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) throw new Error(`${path.basename(filePath)}은(는) 파일이 아닙니다.`);
      seen.add(key);
      filePaths.push(filePath);
    }
    res.json({ files: await Promise.all(filePaths.map(fileInfo)) });
  } catch (error) {
    res.status(statusFor(error)).json({ error: userMessage(error) });
  }
});

app.post('/api/files/dates', async (req, res) => {
  try {
    if (process.platform !== 'win32') {
      res.status(501).json({ error: '만든 날짜 변경은 현재 Windows에서 지원됩니다.' });
      return;
    }

    const requestedPaths = Array.isArray(req.body?.filePaths) ? req.body.filePaths : [];
    if (requestedPaths.length < 1 || requestedPaths.length > 500) {
      throw new Error('한 번에 1개 이상 500개 이하의 파일을 선택하세요.');
    }
    const filePaths = requestedPaths.map((value) => path.resolve(String(value || '').trim()));
    const createdAt = normalizeLocalDate(req.body?.createdAt, '만든 날짜');
    const modifiedAt = normalizeLocalDate(req.body?.modifiedAt, '수정한 날짜');
    const autoIncrement = req.body?.autoIncrement === true;
    const intervalMs = Number(req.body?.intervalMs);
    if (autoIncrement && (!Number.isInteger(intervalMs) || intervalMs < 1 || intervalMs > 86400000)) {
      throw new Error('증가 간격은 1~86,400,000 밀리초 사이의 정수로 입력하세요.');
    }

    for (const filePath of filePaths) {
      const stat = await fs.stat(filePath);
      if (!stat.isFile()) throw new Error(`${path.basename(filePath)}은(는) 파일이 아닙니다.`);
    }

    const createdStartMs = parseLocalDate(createdAt).getTime();
    const modifiedStartMs = parseLocalDate(modifiedAt).getTime();
    for (let index = 0; index < filePaths.length; index += 1) {
      const offset = autoIncrement ? index * intervalMs : 0;
      await setWindowsFileDates(
        filePaths[index],
        toLocalInputValue(new Date(createdStartMs + offset)),
        toLocalInputValue(new Date(modifiedStartMs + offset)),
      );
    }
    res.json({ files: await Promise.all(filePaths.map(fileInfo)) });
  } catch (error) {
    res.status(statusFor(error)).json({ error: userMessage(error) });
  }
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
  app.get('*', (_req, res) => {
    res.sendFile(path.join(rootDir, 'dist', 'index.html'));
  });
}

app.listen(port, host, () => {
  const url = `http://${host}:${port}`;
  console.log(`파일 날짜 변경 도구가 실행 중입니다: ${url}`);
  if (shouldOpenBrowser) openBrowser(url, { preferChrome: shouldOpenChrome });
});

async function fileInfo(filePath) {
  const stat = await fs.stat(filePath);
  return {
    path: filePath,
    name: path.basename(filePath),
    size: stat.size,
    createdAt: toLocalInputValue(stat.birthtime),
    modifiedAt: toLocalInputValue(stat.mtime),
  };
}

function normalizeLocalDate(value, label) {
  const text = String(value || '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
  if (!match) throw new Error(`${label} 형식이 올바르지 않습니다.`);

  const [, year, month, day, hour, minute, second = '00', fraction = '0'] = match;
  const millisecond = fraction.padEnd(3, '0');
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Number(millisecond),
  );
  const valid = date.getFullYear() === Number(year)
    && date.getMonth() === Number(month) - 1
    && date.getDate() === Number(day)
    && date.getHours() === Number(hour)
    && date.getMinutes() === Number(minute)
    && date.getSeconds() === Number(second)
    && date.getMilliseconds() === Number(millisecond);
  if (!valid) throw new Error(`${label}에 실제 존재하는 날짜와 시각을 입력하세요.`);
  return `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}`;
}

function toLocalInputValue(date) {
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  return [
    date.getFullYear(),
    '-',
    pad(date.getMonth() + 1),
    '-',
    pad(date.getDate()),
    'T',
    pad(date.getHours()),
    ':',
    pad(date.getMinutes()),
    ':',
    pad(date.getSeconds()),
    '.',
    pad(date.getMilliseconds(), 3),
  ].join('');
}

function parseLocalDate(value) {
  const [datePart, timePart] = value.split('T');
  const [year, month, day] = datePart.split('-').map(Number);
  const [clock, fraction = '0'] = timePart.split('.');
  const [hour, minute, second] = clock.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, second, Number(fraction.padEnd(3, '0')));
}

function chooseWindowsFiles() {
  const script = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
    '$dialog.Title = "날짜를 변경할 파일 선택"',
    '$dialog.Filter = "모든 파일 (*.*)|*.*"',
    '$dialog.Multiselect = $true',
    '$dialog.CheckFileExists = $true',
    'if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {',
    '  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '  [Console]::Write(($dialog.FileNames | ConvertTo-Json -Compress))',
    '}',
  ].join('\n');
  return runPowerShell(script).then((output) => {
    if (!output) return [];
    const parsed = JSON.parse(output.replace(/^\uFEFF/, ''));
    return Array.isArray(parsed) ? parsed : [parsed];
  });
}

function setWindowsFileDates(filePath, createdAt, modifiedAt) {
  const script = [
    '$ErrorActionPreference = "Stop"',
    '$culture = [Globalization.CultureInfo]::InvariantCulture',
    '$style = [Globalization.DateTimeStyles]::None',
    '$format = "yyyy-MM-ddTHH:mm:ss.fff"',
    '$created = [DateTime]::ParseExact($env:FDT_CREATED, $format, $culture, $style)',
    '$modified = [DateTime]::ParseExact($env:FDT_MODIFIED, $format, $culture, $style)',
    '[IO.File]::SetCreationTime($env:FDT_PATH, $created)',
    '[IO.File]::SetLastWriteTime($env:FDT_PATH, $modified)',
  ].join('\n');

  return runPowerShell(script, {
    FDT_PATH: filePath,
    FDT_CREATED: createdAt,
    FDT_MODIFIED: modifiedAt,
  }).then(() => undefined);
}

function runPowerShell(script, extraEnv = {}) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        env: { ...process.env, ...extraEnv },
      },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      const output = Buffer.concat(stdout).toString('utf8').trim();
      if (code === 0) resolve(output);
      else reject(new Error(Buffer.concat(stderr).toString('utf8').trim() || 'Windows 파일 정보를 변경하지 못했습니다.'));
    });
  });
}

function openBrowser(url, { preferChrome = false } = {}) {
  if (preferChrome) {
    const chromePath = findWindowsChrome();
    if (chromePath) {
      spawnDetached(chromePath, ['--new-tab', url]);
      return;
    }
  }
  spawnDetached('cmd.exe', ['/c', 'start', '', url]);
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
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
}

function statusFor(error) {
  return error?.code === 'ENOENT' ? 404 : 400;
}

function userMessage(error) {
  if (!error) return '알 수 없는 오류가 발생했습니다.';
  if (error.code === 'ENOENT') return '파일을 찾을 수 없습니다. 다시 선택해 주세요.';
  if (error.code === 'EACCES' || error.code === 'EPERM') return '파일을 변경할 권한이 없습니다. 파일이 사용 중인지도 확인해 주세요.';
  return error.message || String(error);
}

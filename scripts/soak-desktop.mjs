import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, stat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { _electron } from 'playwright';

const { values } = parseArgs({
  options: {
    executable: { type: 'string' },
    output: { type: 'string' },
    hours: { type: 'string' },
    seconds: { type: 'string' },
    interval: { type: 'string', default: '60' },
  },
});
const hours = Number(values.hours ?? 24);
const duration = values.seconds ? Number(values.seconds) : hours * 3600;
const interval = Number(values.interval);
if (
  process.platform !== 'win32' ||
  !values.executable ||
  !values.output ||
  (values.hours && values.seconds) ||
  ![24, 72].includes(hours) ||
  !Number.isInteger(duration) ||
  duration < 10 ||
  !Number.isInteger(interval) ||
  interval < 5 ||
  interval > duration
) {
  throw new Error(
    'Usage: node scripts/soak-desktop.mjs --executable=APP --output=DIR [--hours=24|72 | --seconds=30] [--interval=60]',
  );
}

const output = path.resolve(values.output);
await mkdir(output, { recursive: true });
const run = await mkdtemp(path.join(output, 'mihome-soak-'));
const logfile = path.join(run, 'samples.jsonl');
const profile = path.join(run, 'profile');
await mkdir(profile);
const log = async (data) =>
  appendFile(logfile, JSON.stringify({ at: new Date().toISOString(), ...data }) + '\n');
const env = { ...process.env, MIHOME_TEST_DATA_DIR: profile };
delete env.ELECTRON_RUN_AS_NODE;

const exec = promisify(execFile);
const powershell = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
async function ioCounters(rootPid) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ReadTransferCount,WriteTransferCount)
    $known = [Collections.Generic.HashSet[uint32]]::new()
    [void]$known.Add(${rootPid})
    do {
      $prior = $known.Count
      foreach ($p in $all) { if ($known.Contains($p.ParentProcessId)) { [void]$known.Add($p.ProcessId) } }
    } while ($prior -ne $known.Count)
    $tree = @($all | Where-Object { $known.Contains($_.ProcessId) } | ForEach-Object {
      @{ pid = $_.ProcessId; created = $_.CreationDate.ToFileTimeUtc().ToString();
         camera = $_.Name -ieq 'go2rtc.exe'; readBytes = [string]$_.ReadTransferCount; writeBytes = [string]$_.WriteTransferCount }
    })
    $disk = $null
    try {
      $d = Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
      if ($d) { $disk = @{ readBytes = [string]$d.DiskReadBytesPersec; writeBytes = [string]$d.DiskWriteBytesPersec } }
    } catch {}
    @{ tree = $tree; physicalDisk = $disk } | ConvertTo-Json -Depth 4 -Compress
  `;
  const { stdout } = await exec(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: 12_000,
    maxBuffer: 256 * 1024,
    windowsHide: true,
  });
  return JSON.parse(stdout);
}

async function within(work, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Probe timed out')), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const abort = new AbortController();
const interrupt = () => abort.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
let desktop;
let samples = 0;
let anomalies = 0;
let status = 'failed';
let failureKind = 'invalid-executable';
const abnormal = new Map();
function count(kind) {
  anomalies++;
  abnormal.set(kind, (abnormal.get(kind) ?? 0) + 1);
}

await log({
  kind: 'start',
  durationSeconds: duration,
  intervalSeconds: interval,
  mode: 'isolated-demo',
});
try {
  const executable = path.resolve(values.executable);
  if (path.extname(executable).toLowerCase() !== '.exe' || !(await stat(executable)).isFile())
    throw new Error('Select the packaged Windows executable');
  failureKind = 'app-start-failed';
  desktop = await _electron.launch({
    executablePath: executable,
    args: ['--demo', '--tray'],
    env,
  });
  const proc = desktop.process();
  if (!Number.isSafeInteger(proc.pid)) throw new Error('App process unavailable');
  proc.stderr?.on('data', (data) => {
    if (/\b(?:ERROR|FATAL|UnhandledPromiseRejection)\b/.test(data.toString())) count('app-stderr');
  });
  const watchPage = (page) => {
    page.on('pageerror', () => count('renderer-error'));
    page.on('crash', () => count('renderer-crash'));
  };
  desktop.windows().forEach(watchPage);
  desktop.on('window', watchPage);
  // Open both renderers once, then observe actual background residency.
  const trayPage = (page) => page.url().endsWith('/tray.html');
  const tray =
    desktop.windows().find(trayPage) ??
    (await desktop.waitForEvent('window', { predicate: trayPage }));
  const main = desktop.windows().find((page) => page.url().endsWith('/index.html'));
  if (!main) throw new Error('Main window unavailable');
  await Promise.all(
    [tray, main].map((page) => page.locator('.topbar').waitFor({ state: 'attached' })),
  );
  const demo = await main.evaluate(async () => (await window.mihome.bootstrap()).mode === 'demo');
  if (!demo) throw new Error('Demo not available');
  const version = await desktop.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.getAllWindows().forEach((window) => window.hide());
    return app.getVersion();
  });
  await log({ kind: 'ready', version });

  failureKind = 'app-sampling-failed';
  const start = performance.now();
  const deadline = start + duration * 1000;
  let next = start;
  let timedOut = false;
  while (!abort.signal.aborted) {
    try {
      await wait(Math.max(0, Math.min(next, deadline) - performance.now()), undefined, {
        signal: abort.signal,
      });
    } catch (error) {
      if (abort.signal.aborted) break;
      throw error;
    }
    if (proc.exitCode !== null || proc.signalCode !== null) throw new Error('Application exited');
    const metrics = await within(
      desktop.evaluate(({ app, BrowserWindow }) => ({
        windows: BrowserWindow.getAllWindows().length,
        electron: app.getAppMetrics().map(({ pid, type, cpu, memory }) => ({
          pid,
          type,
          cpuPercent: cpu.percentCPUUsage,
          workingSetKiB: memory.workingSetSize,
          privateKiB: memory.privateBytes,
        })),
      })),
      15_000,
    );
    let io = null;
    try {
      io = await ioCounters(proc.pid);
      if (!io.tree.some((item) => item.pid === proc.pid))
        throw new Error('App process not in sample');
      if (!io.physicalDisk) count('physical-disk-unavailable');
      if (io.tree.some((item) => item.camera)) count('video-child-in-idle-demo');
    } catch {
      io = null;
      count('io-sample-unavailable');
    }
    await log({
      kind: 'sample',
      elapsedSeconds: (performance.now() - start) / 1000,
      ...metrics,
      electronProcessCount: metrics.electron.length,
      processTreeCount: io?.tree.length ?? null,
      io,
      anomalies: Object.fromEntries(abnormal),
    });
    samples++;
    if (performance.now() >= deadline) {
      timedOut = true;
      break;
    }
    next =
      start + (Math.floor((performance.now() - start) / (interval * 1000)) + 1) * interval * 1000;
  }
  status = timedOut ? 'completed' : 'interrupted';
} catch {
  count(failureKind);
} finally {
  try {
    if (desktop) await within(desktop.close(), 15_000);
  } catch {
    count('shutdown-failed');
    desktop?.process().kill();
  }
  await log({ kind: 'end', status, samples, anomalies: Object.fromEntries(abnormal) });
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  console.log(JSON.stringify({ status, samples, anomalies, logfile }));
  if (status !== 'completed' || anomalies) process.exitCode = 1;
}

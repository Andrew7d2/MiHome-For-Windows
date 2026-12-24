import { UserVisibleError } from '../shared/errors';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { CAMERA_RUNTIME_SHA256 } from './camera-player';

type FirewallMode = 'allow' | 'remove';
const execute = promisify(execFile);
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export function buildCameraFirewallScript(
  executable: string,
  ip: string,
  mode: FirewallMode,
  cameraId: string,
) {
  if (
    typeof executable !== 'string' ||
    !/^[A-Za-z]:[\\/]/.test(executable) ||
    /[\x00-\x1f\x7f<>"|*?%]/.test(executable) ||
    executable.slice(2).includes(':') ||
    path.win32.basename(executable).toLowerCase() !== 'go2rtc.exe'
  )
    throw new UserVisibleError('摄像头视频组件路径无效，请重新安装应用。');
  const program = path.win32.normalize(executable);
  if (typeof cameraId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(cameraId))
    throw new UserVisibleError('摄像头标识无效，请刷新设备后重试。');
  if (mode !== 'allow' && mode !== 'remove') throw new UserVisibleError('摄像头网络授权请求无效。');
  if (typeof ip !== 'string')
    throw new UserVisibleError('摄像头局域网地址无效，请刷新设备后重试。');
  if (mode === 'allow' || ip !== '') {
    if (isIP(ip) !== 4) throw new UserVisibleError('摄像头局域网地址无效，请刷新设备后重试。');
    const [first, second] = ip.split('.').map(Number);
    if (
      first !== 10 &&
      !(first === 172 && second >= 16 && second <= 31) &&
      !(first === 192 && second === 168)
    )
      throw new UserVisibleError('只能为局域网内的单个摄像头授权网络访问。');
  }
  const name =
    'MiHome-Windows.Camera.UDP.' +
    createHash('sha256')
      .update(program.toLowerCase() + '|camera:' + cameraId)
      .digest('hex');
  const operation =
    mode === 'allow'
      ? `if ($taskRules.Count -eq 0) {
    New-NetFirewallRule -PolicyStore PersistentStore -Name $taskName -DisplayName ('MiHome-Windows camera UDP (' + $taskIp + ')') -Group $taskGroup -Description ('Camera UDP authorization ' + $taskName) -Direction Inbound -Action Allow -Enabled True -Profile Any -EdgeTraversalPolicy Block -Protocol UDP -Program $taskProgram -RemoteAddress $taskIp -ErrorAction Stop | Out-Null
  } elseif ([string]$taskRemote[0] -cne $taskIp) { exit 24 }
  elseif ([string]$taskRule.Enabled -ne 'True') { exit 21 }`
      : `if ($taskRules.Count -eq 1) {
    Remove-NetFirewallRule -InputObject $taskRule -ErrorAction Stop
  }`;
  const script = `$ErrorActionPreference = 'Stop'
try {
  $taskProgram = ${literal(program)}
  ${mode === 'allow' ? '$taskIp = ' + literal(ip) : ''}
  $taskName = ${literal(name)}
  $taskGroup = 'MiHome-Windows.Camera.v1'
  if ((Get-FileHash -LiteralPath $taskProgram -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${CAMERA_RUNTIME_SHA256}') { exit 22 }
  Import-Module NetSecurity -ErrorAction Stop
  $taskRules = @(Get-NetFirewallRule -PolicyStore PersistentStore -ErrorAction Stop | Where-Object { $_.Name -ceq $taskName })
  if ($taskRules.Count -gt 1) { exit 21 }
  if ($taskRules.Count -eq 1) {
    $taskRule = $taskRules[0]
    $taskApplications = @(Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
    $taskAddresses = @(Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
    $taskPorts = @(Get-NetFirewallPortFilter -AssociatedNetFirewallRule $taskRule -ErrorAction Stop)
    if ($taskApplications.Count -ne 1 -or $taskAddresses.Count -ne 1 -or $taskPorts.Count -ne 1) { exit 21 }
    $taskRemote = @($taskAddresses[0].RemoteAddress)
    if ([string]$taskRule.Group -cne $taskGroup -or [string]$taskRule.Direction -ne 'Inbound' -or [string]$taskRule.Action -ne 'Allow' -or [string]$taskRule.Profile -ne 'Any' -or [string]$taskRule.EdgeTraversalPolicy -ne 'Block') { exit 21 }
    if ([string]$taskApplications[0].Program -ine $taskProgram -or $taskRemote.Count -ne 1) { exit 21 }
    $taskRemoteIp = $null
    $taskRemoteText = [string]$taskRemote[0]
    if (-not [Net.IPAddress]::TryParse($taskRemoteText, [ref]$taskRemoteIp) -or $taskRemoteIp.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or $taskRemoteIp.ToString() -cne $taskRemoteText) { exit 21 }
    $taskRemoteBytes = $taskRemoteIp.GetAddressBytes()
    if ($taskRemoteBytes[0] -ne 10 -and -not ($taskRemoteBytes[0] -eq 172 -and $taskRemoteBytes[1] -ge 16 -and $taskRemoteBytes[1] -le 31) -and -not ($taskRemoteBytes[0] -eq 192 -and $taskRemoteBytes[1] -eq 168)) { exit 21 }
    if ([string]$taskPorts[0].Protocol -notin @('UDP', '17') -or [string]$taskPorts[0].LocalPort -ne 'Any' -or [string]$taskPorts[0].RemotePort -ne 'Any') { exit 21 }
  }
  ${operation}
  exit 0
} catch { exit 23 }
`;
  return { name, program, ip, script };
}

export async function configureCameraFirewall(
  executable: string,
  ip: string,
  mode: FirewallMode,
  cameraId: string,
): Promise<void> {
  if (process.platform !== 'win32') throw new UserVisibleError('摄像头网络授权仅支持 Windows。');
  buildCameraFirewallScript(executable, ip, mode, cameraId);
  let program: string;
  try {
    program = await realpath(executable);
    if (
      createHash('sha256')
        .update(await readFile(program))
        .digest('hex') !== CAMERA_RUNTIME_SHA256
    )
      throw new Error();
  } catch {
    throw new UserVisibleError('视频组件校验失败，请重新安装应用后再授权。');
  }
  const plan = buildCameraFirewallScript(program, ip, mode, cameraId);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-camera-network-'));
  const file = path.join(directory, 'rule.ps1');
  try {
    await writeFile(file, plan.script, { mode: 0o600 });
    const scriptHash = createHash('sha256').update(plan.script).digest('hex');
    // 校验并执行同一份脚本内容。

    const elevated = `$ErrorActionPreference = 'Stop'
try {
  $taskBytes = [IO.File]::ReadAllBytes(${literal(file)})
  $taskHasher = [Security.Cryptography.SHA256]::Create()
  try { $taskHash = ([BitConverter]::ToString($taskHasher.ComputeHash($taskBytes))).Replace('-', '').ToLowerInvariant() } finally { $taskHasher.Dispose() }
  if ($taskHash -cne '${scriptHash}') { exit 22 }
  & ([scriptblock]::Create([Text.Encoding]::UTF8.GetString($taskBytes)))
} catch { exit 23 }
`;
    const encoded = Buffer.from(elevated, 'utf16le').toString('base64');
    const bootstrap = `$ErrorActionPreference = 'Stop'
try {
  $taskChild = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', '${encoded}')
  exit $taskChild.ExitCode
} catch {
  if ($_.Exception.NativeErrorCode -eq 1223 -or $_.Exception.InnerException.NativeErrorCode -eq 1223) { exit 20 }
  exit 23
}
`;
    const powershell = path.win32.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe',
    );
    try {
      await execute(
        powershell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          Buffer.from(bootstrap, 'utf16le').toString('base64'),
        ],
        { windowsHide: true, maxBuffer: 64 * 1024 },
      );
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === 20) throw new UserVisibleError('已取消管理员授权，网络设置未更改。');
      if (code === 21)
        throw new UserVisibleError(
          '同名网络规则与预期不一致，未修改现有规则，请在系统防火墙中检查。',
        );
      if (code === 22) throw new UserVisibleError('网络授权组件校验失败，请重新安装应用后重试。');
      if (code === 24)
        throw new UserVisibleError('摄像头地址已变化，请先撤销原网络授权后重新允许。');
      throw new UserVisibleError('未能完成摄像头网络授权，请使用管理员权限并检查系统防火墙设置。');
    }
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(directory).catch(() => {});
  }
}

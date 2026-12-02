import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { buildCameraFirewallScript } from '../electron/camera-firewall';
import { CAMERA_RUNTIME_SHA256 } from '../electron/camera-player';

const executable = 'C:\\Apps\\MiHome-Windows\\camera\\go2rtc.exe';
const cameraId = 'fixture:camera-123';

test('network authorization has stable per-program and per-camera identity across path spelling', () => {
  const plan = buildCameraFirewallScript(executable, '192.168.1.8', 'allow', cameraId);
  assert.match(plan.name, /^MiHome-Windows\.Camera\.UDP\.[0-9a-f]{64}$/);
  assert.equal(
    buildCameraFirewallScript(
      'c:/apps/mihome-windows/camera/go2rtc.exe',
      plan.ip,
      'remove',
      cameraId,
    ).name,
    plan.name,
  );
  assert.equal(
    buildCameraFirewallScript(executable, '192.168.1.9', 'allow', cameraId).name,
    plan.name,
    'DHCP changes cannot strand the prior rule',
  );
  assert.equal(
    buildCameraFirewallScript(executable, '', 'remove', cameraId).name,
    plan.name,
    'Revocation works without a current network address',
  );
  assert.notEqual(
    buildCameraFirewallScript(executable, plan.ip, 'allow', 'fixture:camera-456').name,
    plan.name,
  );
  assert.notEqual(
    buildCameraFirewallScript('D:\\Other\\go2rtc.exe', plan.ip, 'allow', cameraId).name,
    plan.name,
  );
});

test('rule creation is restricted to the verified program and a single RFC1918 host', () => {
  const plan = buildCameraFirewallScript(executable, '172.16.20.30', 'allow', cameraId);
  assert.ok(plan.script.includes(CAMERA_RUNTIME_SHA256));
  assert.match(plan.script, /Get-FileHash -LiteralPath \$taskProgram/);
  assert.match(
    plan.script,
    /-Direction Inbound -Action Allow -Enabled True -Profile Any -EdgeTraversalPolicy Block -Protocol UDP -Program \$taskProgram -RemoteAddress \$taskIp/,
  );
  assert.match(plan.script, /\$taskIp = '172\.16\.20\.30'/);
  assert.doesNotMatch(
    plan.script,
    /(?:Set|Disable)-NetFirewall|LocalSubnet|-RemoteAddress Any|-RemoteAddress \*/,
  );
  assert.equal((plan.script.match(/New-NetFirewallRule/g) ?? []).length, 1);
  assert.doesNotMatch(plan.script, /Remove-NetFirewallRule/);
  assert.ok(!plan.script.includes(cameraId), 'The camera identifier appears only as a hash');
  assert.match(plan.script, /-Description \('Camera UDP authorization ' \+ \$taskName\)/);
});

test('existing rule reuse and removal require exact ownership and restrictive filters', () => {
  const plan = buildCameraFirewallScript(executable, '10.20.30.40', 'remove', cameraId);
  for (const required of [
    'Group',
    'Direction',
    'Action',
    'Profile',
    'EdgeTraversalPolicy',
    'Program',
    'RemoteAddress',
    'Protocol',
    'LocalPort',
    'RemotePort',
  ])
    assert.ok(plan.script.includes(required), `Existing rules must check ${required}`);
  assert.match(plan.script, /Where-Object \{ \$_\.Name -ceq \$taskName \}/);
  assert.match(plan.script, /\$taskRemote\.Count -ne 1/);
  assert.match(
    plan.script,
    /\[Net\.IPAddress\]::TryParse\(\$taskRemoteText, \[ref\]\$taskRemoteIp\)/,
  );
  assert.match(
    plan.script,
    /\$taskRemoteIp\.AddressFamily -ne \[Net\.Sockets\.AddressFamily\]::InterNetwork/,
  );
  assert.match(plan.script, /\$taskRemoteIp\.ToString\(\) -cne \$taskRemoteText/);
  assert.match(plan.script, /\$taskRemoteBytes\[0\] -ne 10/);
  assert.match(
    plan.script,
    /\$taskRemoteBytes\[0\] -eq 172 -and \$taskRemoteBytes\[1\] -ge 16 -and \$taskRemoteBytes\[1\] -le 31/,
  );
  assert.match(plan.script, /\$taskRemoteBytes\[0\] -eq 192 -and \$taskRemoteBytes\[1\] -eq 168/);
  assert.match(plan.script, /Remove-NetFirewallRule -InputObject \$taskRule -ErrorAction Stop/);
  assert.ok(
    !plan.script.includes('10.20.30.40'),
    'Removal validates the old rule address instead of trusting the current address',
  );
  assert.doesNotMatch(plan.script, /\$taskIp|exit 24/);
  assert.doesNotMatch(
    plan.script,
    /New-NetFirewallRule|Set-NetFirewallRule|Remove-NetFirewallRule -All|Remove-NetFirewallRule -Group/,
  );
});

test('allow detects changed camera addresses without changing an existing rule', () => {
  const previous = buildCameraFirewallScript(executable, '192.168.1.8', 'allow', cameraId);
  const current = buildCameraFirewallScript(executable, '192.168.1.25', 'allow', cameraId);
  const remove = buildCameraFirewallScript(executable, '', 'remove', cameraId);
  assert.equal(previous.name, current.name);
  assert.equal(previous.name, remove.name);
  assert.match(
    current.script,
    /elseif \(\[string\]\$taskRemote\[0\] -cne \$taskIp\) \{ exit 24 \}/,
  );
  assert.doesNotMatch(current.script, /Set-NetFirewall|Remove-NetFirewall/);
  assert.doesNotMatch(remove.script, /\$taskIp/);
});

test('addresses, runtime paths and operation boundaries reject broad or injected authorization', () => {
  for (const ip of [
    '8.8.8.8',
    '127.0.0.1',
    '169.254.1.2',
    '172.15.1.2',
    '172.32.1.2',
    '192.169.1.2',
    '192.168.1.0/24',
    '192.168.1.1,192.168.1.2',
    '192.168.01.2',
    'LocalSubnet',
    '*',
    '::1',
    '10.0.0.1;exit',
  ])
    assert.throws(() => buildCameraFirewallScript(executable, ip, 'allow', cameraId));
  for (const runtime of [
    'go2rtc.exe',
    '\\\\server\\share\\go2rtc.exe',
    'C:\\Apps\\other.exe',
    'C:\\Apps\\go2rtc.exe:payload',
    'C:\\bad\nfolder\\go2rtc.exe',
    'C:\\%WINDIR%\\go2rtc.exe',
  ])
    assert.throws(() => buildCameraFirewallScript(runtime, '10.0.0.1', 'allow', cameraId));
  assert.throws(() =>
    buildCameraFirewallScript(executable, '10.0.0.1', 'all' as 'allow', cameraId),
  );
  assert.throws(() => buildCameraFirewallScript(executable, '', 'allow', cameraId));
  assert.throws(() => buildCameraFirewallScript(executable, ' ', 'remove', cameraId));
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.1'])
    assert.equal(buildCameraFirewallScript(executable, ip, 'allow', cameraId).ip, ip);
});

test('camera identifiers are strictly bounded and never interpolated into the rule script', () => {
  for (const id of [
    '',
    ' ',
    'camera id',
    'camera;exit',
    'camera\n123',
    '$(injected)',
    'a'.repeat(129),
    undefined,
    123,
  ])
    assert.throws(
      () => buildCameraFirewallScript(executable, '10.0.0.1', 'allow', id as string),
      /标识无效/,
    );
  for (const id of ['123', 'blt.1:camera-2_3', 'a'.repeat(128)]) {
    const plan = buildCameraFirewallScript(executable, '10.0.0.1', 'allow', id);
    assert.match(plan.name, /^MiHome-Windows\.Camera\.UDP\.[0-9a-f]{64}$/);
    if (id.length > 3) assert.ok(!plan.script.includes(id));
  }
});

test('PowerShell runtime paths remain single-quoted literals even with shell metacharacters', () => {
  const unusual = "C:\\App's $(not-a-command)`folder\\go2rtc.exe";
  const plan = buildCameraFirewallScript(unusual, '10.0.0.1', 'allow', cameraId);
  assert.ok(
    plan.script.includes("$taskProgram = 'C:\\App''s $(not-a-command)`folder\\go2rtc.exe'"),
  );
});

test(
  'generated scripts parse with Windows PowerShell without executing any commands',
  { skip: process.platform !== 'win32' },
  async () => {
    const execute = promisify(execFile);
    for (const mode of ['allow', 'remove'] as const) {
      const plan = buildCameraFirewallScript(
        "C:\\App's $(literal)\\go2rtc.exe",
        mode === 'allow' ? '192.168.1.8' : '',
        mode,
        cameraId,
      );
      const encoded = Buffer.from(plan.script, 'utf16le').toString('base64');
      const command = `$source = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encoded}')); $errors = $null; [System.Management.Automation.Language.Parser]::ParseInput($source, [ref]$null, [ref]$errors) | Out-Null; if ($errors.Count) { exit 1 }; Write-Output 'Parsed without execution'`;
      const { stdout } = await execute(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', command],
        { windowsHide: true, timeout: 10000 },
      );
      assert.match(stdout, /Parsed without execution/);
    }
  },
);

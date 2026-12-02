import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const execute = promisify(execFile);
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";

test(
  'network setup ignores incompatible modules inherited from its launcher',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-network-environment-'));
    t.after(async () => {
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      await rm(directory, { recursive: true, force: true });
    });
    const resources = path.join(directory, 'resources/camera');
    const modules = path.join(directory, 'modules');
    const utility = path.join(modules, 'Microsoft.PowerShell.Utility');
    await mkdir(resources, { recursive: true });
    await mkdir(utility, { recursive: true });
    await writeFile(
      path.join(utility, 'Microsoft.PowerShell.Utility.psd1'),
      "@{ ModuleVersion='7.0'; RootModule='utility.psm1'; FunctionsToExport=@('Get-FileHash'); GUID='9fe6d794-8c01-41fa-95df-e52b02f877ce' }",
    );
    await writeFile(
      path.join(utility, 'utility.psm1'),
      "function Get-FileHash { throw 'Incompatible module inherited from launcher' }",
    );
    await writeFile(path.join(directory, 'MiHome-Windows.exe'), 'test executable');
    await copyFile('vendor/go2rtc/go2rtc.exe', path.join(resources, 'go2rtc.exe'));
    const script = path.join(resources, 'network.ps1');
    await copyFile('installer/camera-network.ps1', script);
    let code = 0;
    try {
      await execute(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-Mode',
          'Check',
        ],
        {
          windowsHide: true,
          timeout: 20000,
          env: {
            ...process.env,
            PSModulePath:
              modules +
              ';' +
              path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/Modules'),
          },
        },
      );
    } catch (error) {
      code = (error as { code: number }).code;
    }
    assert.equal(code, 10);
  },
);

test(
  'automatic camera network setup is scoped, idempotent and rejects changed rules',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mihome-network-test-'));
    t.after(async () => {
      assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
      await rm(directory, { recursive: true, force: true });
    });
    const resources = path.join(directory, 'resources/camera');
    await mkdir(resources, { recursive: true });
    const programs = [
      path.join(directory, 'MiHome-Windows.exe'),
      path.join(resources, 'go2rtc.exe'),
    ];
    await writeFile(programs[0], 'test executable');
    await copyFile('vendor/go2rtc/go2rtc.exe', programs[1]);
    const script = await readFile('installer/camera-network.ps1', 'utf8');
    const adminLine = /  \$taskAdmin = .*\r?\n/;
    assert.match(script, adminLine);
    const testScript = path.join(resources, 'network.ps1');
    await writeFile(
      testScript,
      script
        .replace(adminLine, '  $taskAdmin = $true\n')
        .replaceAll('} catch { exit 23 }', '} catch { Write-Output $_; exit 23 }'),
    );
    const rules = programs.map((program) => ({
      Name:
        'MiHome-Windows.Camera.Local.' +
        createHash('sha256').update(program.toLowerCase()).digest('hex'),
      Group: 'MiHome-Windows.Camera.v2',
      Direction: 'Inbound',
      Action: 'Allow',
      Profile: 'Any',
      EdgeTraversalPolicy: 'Block',
      Enabled: 'True',
      Program: program,
      RemoteAddress: 'LocalSubnet',
      Protocol: 'UDP',
      LocalPort: 'Any',
      RemotePort: 'Any',
    }));
    async function run(mode: string, existing: unknown[]) {
      const fixture = path.join(directory, 'rules.json');
      const events = path.join(directory, 'events.txt');
      const runner = path.join(directory, 'test.ps1');
      await writeFile(fixture, JSON.stringify(existing));
      await writeFile(events, '');
      await writeFile(
        runner,
        `
$ErrorActionPreference = 'Stop'
Microsoft.PowerShell.Core\\Import-Module Microsoft.PowerShell.Utility
Microsoft.PowerShell.Core\\Import-Module Microsoft.PowerShell.Management
function Import-Module { param($Name, $ErrorAction) if ($Name -ne 'NetSecurity') { throw 'unexpected module' } }
function Get-NetFirewallRule { param($PolicyStore, $ErrorAction) foreach ($rule in (Get-Content -LiteralPath ${literal(fixture)} -Raw | ConvertFrom-Json)) { $rule } }
function Get-NetFirewallApplicationFilter { param($AssociatedNetFirewallRule, $ErrorAction) [pscustomobject]@{ Program = $AssociatedNetFirewallRule.Program } }
function Get-NetFirewallAddressFilter { param($AssociatedNetFirewallRule, $ErrorAction) [pscustomobject]@{ RemoteAddress = $AssociatedNetFirewallRule.RemoteAddress } }
function Get-NetFirewallPortFilter { param($AssociatedNetFirewallRule, $ErrorAction) $AssociatedNetFirewallRule }
function New-NetFirewallRule {
  param($PolicyStore, $Name, $DisplayName, $Group, $Direction, $Action, $Enabled, $Profile, $EdgeTraversalPolicy, $Protocol, $Program, $RemoteAddress, $ErrorAction)
  if ($PolicyStore -ne 'PersistentStore' -or $Group -ne 'MiHome-Windows.Camera.v2' -or $Direction -ne 'Inbound' -or $Action -ne 'Allow' -or $Profile -ne 'Any' -or $EdgeTraversalPolicy -ne 'Block' -or $Protocol -ne 'UDP' -or $RemoteAddress -ne 'LocalSubnet') { throw 'unscoped rule' }
  Add-Content -LiteralPath ${literal(events)} -Value ('allow:' + $Program)
}
function Remove-NetFirewallRule { param($InputObject, $ErrorAction) Add-Content -LiteralPath ${literal(events)} -Value ('remove:' + $InputObject.Program) }
function Start-Process { throw 'test must never elevate' }
& ${literal(testScript)} -Mode ${literal(mode)}
exit $LASTEXITCODE
`,
      );
      let code = 0;
      try {
        await execute(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', runner],
          { windowsHide: true, timeout: 10_000 },
        );
      } catch (error) {
        code = (error as { code: number }).code;
        if (code === 23) console.error((error as { stdout: string }).stdout);
      }
      return {
        code,
        events: (await readFile(events, 'utf8')).trim().split(/\r?\n/).filter(Boolean),
      };
    }
    assert.deepEqual(await run('Check', []), { code: 10, events: [] });
    assert.deepEqual(await run('Allow', []), {
      code: 0,
      events: programs.map((p) => 'allow:' + p),
    });
    assert.deepEqual(await run('Allow', rules), { code: 0, events: [] });
    assert.deepEqual(await run('Allow', [rules[0]]), { code: 0, events: ['allow:' + programs[1]] });
    for (const change of [
      { RemoteAddress: 'Any' },
      { Protocol: 'TCP' },
      { Program: programs[1] },
      { Enabled: 'False' },
      { Group: 'unrelated' },
    ]) {
      assert.deepEqual(await run('Allow', [{ ...rules[0], ...change }, rules[1]]), {
        code: 21,
        events: [],
      });
    }
    assert.deepEqual(await run('Remove', rules), {
      code: 0,
      events: programs.map((p) => 'remove:' + p),
    });
    assert.deepEqual(await run('Remove', []), { code: 0, events: [] });
    await writeFile(programs[1], 'changed binary');
    assert.deepEqual(await run('Allow', rules), { code: 22, events: [] });
  },
);

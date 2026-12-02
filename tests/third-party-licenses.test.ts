import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

test('every module linked into the camera runtime has intact distributed license materials', async () => {
  const binary = (await readFile('vendor/go2rtc/go2rtc.exe')).toString('latin1');
  const linked = new Map(
    binary
      .split('\n')
      .filter((line) => line.startsWith('dep\t'))
      .map((line) => {
        const [, name, version] = line.split('\t');
        return [name, version];
      }),
  );
  assert.ok(linked.size > 0);
  const manifest = JSON.parse(await readFile('licenses/go2rtc-dependencies/manifest.json', 'utf8'));
  assert.equal(manifest.modules.length, linked.size);
  for (const module of manifest.modules) {
    assert.equal(linked.get(module.module), module.version, module.module);
    assert.ok(module.files.length > 0, module.module);
    for (const file of module.files) {
      const bytes = await readFile(
        `licenses/go2rtc-dependencies/${module.module}@${module.version}/${file.file}`,
      );
      assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
    }
  }
  for (const file of ['LICENSE', 'PATENTS'])
    assert.ok((await readFile(`licenses/go2rtc-dependencies/Go-${manifest.go}/${file}`)).length);
  for (const file of ['MiService', 'hass-xiaomi-miot', 'mijia-api', 'scheduler', 'inno-setup'])
    assert.ok((await readFile(`licenses/${file}-LICENSE.txt`)).length);
});

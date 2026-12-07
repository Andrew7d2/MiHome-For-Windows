const { existsSync } = require('node:fs');
const path = require('node:path');

function brandConfig(
  root = path.join(__dirname, '..'),
  selection = process.env.MIHOME_BRAND ?? '',
) {
  const privatePng = 'private-brand/icon.png';
  // A private checkout has this directory. An incomplete private asset must fail loudly.
  const mode = selection || (existsSync(path.join(root, 'private-brand')) ? 'private' : 'public');
  if (mode !== 'public' && mode !== 'private') throw new Error('Invalid MIHOME_BRAND');
  if (mode === 'private' && !existsSync(path.join(root, privatePng)))
    throw new Error('Private brand resource is missing');
  const prefix = mode === 'private' ? 'work/private-build/' : '';
  return {
    mode,
    png: mode === 'private' ? privatePng : 'assets/icon.png',
    appRoot: prefix || '.',
    renderer: `${prefix}dist`,
    electron: `${prefix}dist-electron`,
    release: `${prefix}release`,
    portable: `${prefix}release-experimental`,
  };
}

if (require.main === module) console.log(JSON.stringify(brandConfig()));
module.exports = { brandConfig };

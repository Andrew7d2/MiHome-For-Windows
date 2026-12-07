const { brandConfig } = require('./scripts/brand-config.cjs');
const { build, releaseVersion } = require('./package.json');
const brand = brandConfig();
const icon = `app-icon-${releaseVersion}.ico`;

module.exports = {
  ...build,
  directories: { output: brand.release },
  files: [
    { from: brand.renderer, to: 'dist' },
    { from: brand.electron, to: 'dist-electron', filter: ['*.cjs', 'icon.png'] },
    'package.json',
    'LICENSE',
    {
      from: brand.mode === 'private' ? brand.electron : '.',
      to: '.',
      filter: ['THIRD-PARTY-NOTICES.md'],
    },
    'licenses/**/*',
  ],
  extraResources: [{ from: `${brand.electron}/${icon}`, to: icon }, ...build.extraResources],
  win: { ...build.win, icon: `${brand.electron}/${icon}` },
};

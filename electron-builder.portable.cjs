const { brandConfig } = require('./scripts/brand-config.cjs');
const brand = brandConfig();
const { releaseVersion, build } = require('./package.json');

module.exports = {
  extends: null,
  appId: 'MiHome.Windows.Desktop',
  productName: 'MiHome-Windows',
  buildVersion: releaseVersion.split('.').slice(0, 3).join('.'),
  directories: { output: brand.portable },
  files: [
    { from: brand.renderer, to: 'dist' },
    { from: brand.electron, to: 'dist-electron', filter: ['*.cjs', 'icon.png'] },
    '!dist-electron/*.ico',
    '!**/*.exe',
    'package.json',
    'LICENSE',
    {
      from: brand.mode === 'private' ? brand.electron : '.',
      to: '.',
      filter: ['THIRD-PARTY-NOTICES.md'],
    },
    'licenses/**/*',
  ],
  extraResources: [],
  publish: null,
  artifactName: `MiHome-Windows-${releaseVersion}-experimental-\${os}-\${arch}.\${ext}`,
  mac: {
    target: ['dmg'],
    icon: `${brand.electron}/portable-icons/512x512.png`,
    category: 'public.app-category.utilities',
    identity: null,
    notarize: false,
    hardenedRuntime: false,
  },
  linux: {
    target: ['AppImage'],
    icon: `${brand.electron}/portable-icons`,
    category: 'Utility',
    executableName: 'mihome-windows',
    desktop: { entry: { Name: 'MiHome-Windows (Experimental)' } },
  },

  ...(build?.electronVersion ? { electronVersion: build.electronVersion } : {}),
};

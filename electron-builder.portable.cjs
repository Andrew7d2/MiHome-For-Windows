const { releaseVersion, build } = require('./package.json');

module.exports = {
  extends: null,
  appId: 'MiHome.Windows.Desktop',
  productName: 'MiHome-Windows',
  buildVersion: releaseVersion.split('.').slice(0, 3).join('.'),
  directories: { output: 'release-experimental' },
  files: [
    'dist/**/*',
    'dist-electron/**/*',
    '!dist-electron/*.ico',
    '!**/*.exe',
    'package.json',
    'LICENSE',
    'THIRD-PARTY-NOTICES.md',
    'licenses/**/*',
  ],
  extraResources: [],
  publish: null,
  artifactName: `MiHome-Windows-${releaseVersion}-experimental-\${os}-\${arch}.\${ext}`,
  mac: {
    target: ['dmg'],
    icon: 'dist-electron/portable-icons/512x512.png',
    category: 'public.app-category.utilities',
    identity: null,
    notarize: false,
    hardenedRuntime: false,
  },
  linux: {
    target: ['AppImage'],
    icon: 'dist-electron/portable-icons',
    category: 'Utility',
    executableName: 'mihome-windows',
    desktop: { entry: { Name: 'MiHome-Windows (Experimental)' } },
  },

  ...(build?.electronVersion ? { electronVersion: build.electronVersion } : {}),
};

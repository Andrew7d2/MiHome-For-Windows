# 实验性 macOS / Linux 构建与 CI

Windows 仍是本次实际验证和交付的平台。提供独立的 `electron-builder.portable.cjs`，macOS 目标为 DMG，Linux 目标为 AppImage。实验包不继承 Windows 安装器和资源配置，不携带 `go2rtc.exe`；摄像头实时画面组件暂时仅支持 Windows，其他通用设备功能沿用现有代码。

在目标操作系统安装 Node.js 22 与 pnpm 11.25.0 后，使用锁文件安装依赖。新环境若 pnpm 禁止依赖安装脚本，可执行 `pnpm install --frozen-lockfile --ignore-scripts` 后显式运行 `node node_modules/electron/install.js` 安装锁定版本 Electron。不添加 `postinstall` 二进制下载，也不修改已有摄像头组件。

```sh
pnpm verify
pnpm build
node scripts/check-portable-config.mjs

# 在 macOS 主机，第二个参数可改为 x64
node scripts/package-portable.mjs mac arm64

# 在 Linux 主机
node scripts/package-portable.mjs linux x64
```

输出位于 `release-experimental/`，文件名明确标记 experimental。脚本拒绝在 Windows 上假装生成目标系统发行包；图标由项目现有图标生成。配置禁用发布、签名发现和公证，不读取开发者证书。正式 macOS 分发仍需维护者自己的签名与公证；Linux 托盘、全局快捷键、凭据保险库与不同桌面环境的兼容性需要实机验证。尚未在 macOS/Linux 上构建或实测，不把配置校验通过等同于这些系统已可正常使用。

`.github/workflows/verify.yml` 在推送或 PR 时运行锁定依赖安装、`pnpm verify`、固定哈希摄像头组件检查、Windows 打包与使用独立演示配置的 Playwright 桌面回归。若 Git checkout 不含视频可执行文件，CI 显式调用 `scripts/fetch-camera-runtime.ps1` 下载固定版本并验证固定的归档和可执行文件 SHA256；不是安装依赖时自动下载。源码交付包可以继续携带已校验的 runtime，方便离线构建。上传的工件仅为编译后的 Windows 应用 ZIP 和演示 UI 截图，保存七天；不上传用户目录或测试配置目录，不使用真实账号，不自动发布、不生成 GitHub Release、不接入自动更新。GitHub token 只有仓库内容只读权限。

2.3.0.0 的 Windows 作业还检查依赖漏洞、编译安装包、校验打包内容，并验证扩展定时任务和 Windows 规则编辑器。GitHub 手动触发工作流时可勾选 `experimental`，在原生 macOS/Linux runner 上生成实验包。本轮在本地验证，远程运行结果以 GitHub Actions 记录为准。

测试入口继续使用现有 `pnpm test`（Node.js 逻辑测试）、`pnpm test:desktop`（Playwright 桌面回归）和 `pnpm verify`（格式、类型、逻辑测试）。无需引入第二套单元测试框架。

2.3.1.0 的两套窗口入口都由同一份 Vite 配置输出，共用 React 运行时及样式。Windows 验证作业加入 ESLint、Knip、独立托盘入口和按需页面失败恢复检查。

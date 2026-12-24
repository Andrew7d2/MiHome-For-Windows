# 开源组件与参考

MiHome-Windows 使用 GPL-3.0-or-later 发布。完整许可证见 LICENSE。业务逻辑与界面由 TypeScript 构建。

米家云端认证、签名、RC4 请求及接口结构参考 [Do1e/mijia-api](https://github.com/Do1e/mijia-api) 的公开源码，遵循其 GPL-3.0-or-later 许可。界面布局依据用户提供的图片，界面功能图标使用 Lucide，房间插图使用代码绘制。应用图标由项目维护者提供的原创透明 PNG 生成，随本项目按 GPL-3.0-or-later 分发；未使用米家官方品牌图标。

界面由 React 渲染，账号、设备与文件操作由 Electron 主进程处理。

运行依赖：Electron（MIT）、React / React DOM / scheduler（MIT）、Lucide（ISC）、qrcode-generator（MIT）与 pngjs（MIT）。开发工具：TypeScript（Apache-2.0）、Vite / esbuild / tsx / electron-builder（MIT）；二维码回归使用 jsQR（Apache-2.0）独立解码。实际版本以 pnpm-lock.yaml 为准，分发的 Electron 内含 Chromium/Node 第三方许可证。

构建后的业务与界面依赖已内联；React、React DOM、scheduler、Lucide、qrcode-generator 与 pngjs 的完整许可证随 `licenses/` 提供。

ESLint、typescript-eslint 和 eslint-plugin-react-hooks 使用 MIT，Knip 使用 ISC。四项都是 2.3.1.0 的开发期检查工具，依照锁文件安装，未打包进安装版。完整许可证和版权由各工具的发布包提供。

Windows 安装程序由 [Inno Setup](https://jrsoftware.org/) 构建，简体中文翻译保留原作者署名。安装脚本和相关许可见源码的 `installer/` 目录；Inno Setup 不参与米家通信或业务运行。

协议测试的 RC4 向量来自 RFC 6229。联网端点为小米 Passport、米家云服务、MIoT 规格服务；真实账号和设备兼容性需要用户在所选服务区验证。

小爱音箱认证及播放器协议适配参考 [Yonsm/MiService](https://github.com/Yonsm/MiService)（MIT）与 [al-one/hass-xiaomi-miot](https://github.com/al-one/hass-xiaomi-miot)（Apache-2.0）。保留上游版权和完整许可，详见 `licenses/MiService-LICENSE.txt`、`licenses/hass-xiaomi-miot-LICENSE.txt`。核对版本、对应文件和适配修改见 `licenses/REFERENCE-SOURCES.md`；不以语言重写为由否认可能的衍生关系。

摄像头视频组件基于 [AlexxIT/go2rtc v1.10.0](https://github.com/AlexxIT/go2rtc/tree/v1.10.0)，以 Go 1.27.5 构建，并锁定修补后的 gorilla/websocket、golang.org/x/net 和 golang.org/x/crypto；不是上游原版二进制。源码、锁定依赖、构建参数和 SHA256 见 `vendor/go2rtc/BUILD.md`，重建使用 `scripts/fetch-camera-runtime.ps1`。go2rtc 自身 MIT 许可见 `licenses/go2rtc-LICENSE.txt`，实际链接的 33 个模块及 Go 标准库完整许可、版权和 NOTICE 见 `licenses/go2rtc-dependencies/`。Paho 选择 EDL-1.0 分发并保留原双许可和 NOTICE。摄像头连接由 TypeScript 适配和原生 Xiaomi 流处理实现，不分发小米闭源摄像头 SDK。

天气数据由 [Open-Meteo](https://open-meteo.com/) 提供，地名数据来源于 [GeoNames](https://www.geonames.org/)。天气数据按提供方的 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 归属要求标注；公共免费 API 的使用范围、请求限制与非商业条件以 [Open-Meteo 服务条款](https://open-meteo.com/en/terms) 为准。天气接口与米家账号凭据隔离，不发送小米登录信息或设备数据。

原创应用图标替代了此前的米家官方图标。小米及米家名称仅用于说明兼容服务，不表示官方隶属或授权。

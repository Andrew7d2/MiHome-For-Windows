# 协议参考与改编声明

本项目整体采用 GPL-3.0-or-later；第三方材料保留原有许可。以下是 2026-12-02 核对的上游快照，不声称它们就是最初开发时参考的历史版本。

## MiService（MIT）

- 作者：Yonsm；完整版权及许可见 MiService-LICENSE.txt。
- 核对版本：a1727f7817819cae89f20ea197c030aaa199b96d。
- 来源：https://github.com/Yonsm/MiService/tree/a1727f7817819cae89f20ea197c030aaa199b96d
- 核对文件：miservice/miaccount.py、miservice/minaservice.py。
- 对应本项目：electron/protocol/speaker.ts、speaker-music-payload.ts。
- 对应内容：micoapi 授权、nonce/ssecurity 的 SHA1 clientSign、/remote/ubus 的 mediaplayer 请求、播放操作及 player_play_music 的 payload 结构。

## hass-xiaomi-miot（Apache-2.0）

- 项目：al-one/hass-xiaomi-miot 及其贡献者；完整许可见 hass-xiaomi-miot-LICENSE.txt。
- 核对版本：8ac4df7005aefb6a92ae5f66f53fa56e2e548c16。
- 来源：https://github.com/al-one/hass-xiaomi-miot/tree/8ac4df7005aefb6a92ae5f66f53fa56e2e548c16
- 核对文件：custom_components/xiaomi_miot/core/xiaomi_cloud.py、custom_components/xiaomi_miot/media_player.py。
- 对应本项目：electron/protocol/speaker.ts、speaker-music-payload.ts。
- 对应内容：micoapi 会话、clientSign、音箱播放器请求及响应结构；核对快照没有独立 NOTICE 文件。

以上上游为 Python 实现，本项目为 TypeScript 实现，未打包这些项目的 Python 模块。当前源码存在协议及请求结构的对应，无法仅凭语言差异或文本比对证明没有衍生关系，因此按包含参考适配的方式保留来源、MIT 和 Apache-2.0 许可。适配修改包括 TypeScript 类型与输入校验、有界请求、会话隔离、取消处理、错误归类和避免重复写入；不是上游原版代码。相关源文件也保留修改声明。

## mijia-api（GPL）

- 来源：https://github.com/Do1e/mijia-api/tree/2cc61f2e4ae21d9e3736e450c968bbe53c87ebd1
- 米家云认证、签名及 RC4 请求适配保留既有来源声明；完整 GPL 正文见 mijia-api-LICENSE.txt，项目 GPL 正文见根目录 LICENSE。

## 分发材料

React、React DOM、scheduler、Lucide、qrcode-generator、pngjs 的许可分别随本目录提供。go2rtc 自身许可见 go2rtc-LICENSE.txt；实际链接的全部 Go 模块、标准库及标准库内置第三方材料见 go2rtc-dependencies/manifest.json 和对应许可文件。Paho 选择 EDL-1.0 分发，保留原双许可文件及 NOTICE。Electron 和 Chromium 的许可随运行时原样分发；Inno Setup 的许可和翻译署名见源码 installer/。

应用图标由维护者提供的原创素材生成，按项目 GPL-3.0-or-later 许可分发；不使用米家官方图标。

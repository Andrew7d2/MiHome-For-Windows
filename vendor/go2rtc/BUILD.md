# go2rtc 安全构建

基于 AlexxIT/go2rtc v1.10.0，未修改上游 Go 业务源码。此文件及依赖锁必须随源码提供；该可执行文件是本项目构建的安全修订版，不是上游原版发布物。

- 源码：https://github.com/AlexxIT/go2rtc/tree/v1.10.0
- 源码 ZIP：https://codeload.github.com/AlexxIT/go2rtc/zip/refs/tags/v1.10.0
- 源码 ZIP SHA256：`21066c897fd0c9bc855dd75b34ca46c7693c0fe41bdcf142a647085651605fd5`
- 编译器：Go 1.27.4，Windows amd64，CGO_ENABLED=0，GOAMD64=v1。
- 唯一依赖修订：gorilla/websocket 从 v1.5.3 升至 `v1.5.4-0.20240701034025-d67f41855da4`，修复 GO-2026-6278；完整锁定值见相邻 go.mod、go.sum。
- 构建参数：`go build -p 2 -mod=readonly -trimpath -buildvcs=false "-ldflags=-s -w"`。
- 可执行文件大小：21167616 字节。
- 可执行文件 SHA256：`6320f5e76d6a3d023464739a2a10470e4ad3e13c333f938be53a75e8dd6d513b`。

安装对应 Go 后，在项目根目录运行 `powershell -NoProfile -File scripts/fetch-camera-runtime.ps1`，或通过 `-GoPath` 指定 Go 可执行文件。脚本下载并校验上游源码，以本目录的依赖锁替换源码中的 go.mod/go.sum，重建并核验二进制；不匹配时保留现有文件。使用 Go 公共模块代理及校验和数据库验证依赖。

2026-12-02 对实际二进制的 33 个依赖模块及 Go 标准库查询 OSV，未命中公告。此结果只代表该日期的版本数据库检查，真实摄像头兼容性需按设备验证。完整第三方许可及模块清单见 `licenses/go2rtc-dependencies/`，Paho 的分发选择 Eclipse Distribution License v1.0，原双许可及 NOTICE 一并保留。

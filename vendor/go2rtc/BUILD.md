# go2rtc 安全构建

基于 AlexxIT/go2rtc v1.10.0，未修改上游 Go 业务源码。此文件及依赖锁必须随源码提供；该可执行文件是本项目构建的安全修订版，不是上游原版发布物。

- 源码：https://github.com/AlexxIT/go2rtc/tree/v1.10.0
- 源码 ZIP：https://codeload.github.com/AlexxIT/go2rtc/zip/refs/tags/v1.10.0
- 源码 ZIP SHA256：`21066c897fd0c9bc855dd75b34ca46c7693c0fe41bdcf142a647085651605fd5`
- 编译器：Go 1.27.5，Windows amd64，CGO_ENABLED=0，GOAMD64=v1。
- 依赖修订：gorilla/websocket 从 v1.5.3 升至 `v1.5.4-0.20240701034025-d67f41855da4`，修复 GO-2026-6278，并更新 golang.org/x/net 至 v0.64.0、golang.org/x/crypto 至 v0.60.0；完整锁定值见相邻 go.mod、go.sum。
- 构建参数：`go build -p 2 -mod=readonly -trimpath -buildvcs=false "-ldflags=-s -w"`。
- 可执行文件大小：21203968 字节。
- 可执行文件 SHA256：`adc250d5d3ac995cc6ee1e9c8216ca40486831e97e37c2b706dcc563d781ba0a`。

安装对应 Go 后，在项目根目录运行 `powershell -NoProfile -File scripts/fetch-camera-runtime.ps1`，或通过 `-GoPath` 指定 Go 可执行文件。脚本下载并校验上游源码，以本目录的依赖锁替换源码中的 go.mod/go.sum，重建并核验二进制；不匹配时保留现有文件。使用 Go 公共模块代理及校验和数据库验证依赖。

2026-12-23 对本次修订后的实际二进制进行 OSV 查询，33 个依赖模块与 Go 标准库共 34 项，零命中。采用上述参数重复构建，两个可执行文件的 SHA256 完全一致。此结果只代表该日期的版本数据库检查，真实摄像头兼容性需按设备验证。完整第三方许可及模块清单见 `licenses/go2rtc-dependencies/`，Paho 的分发选择 Eclipse Distribution License v1.0，原双许可及 NOTICE 一并保留。

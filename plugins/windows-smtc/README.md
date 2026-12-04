# ypm-plugin-windows-smtc (v1.0.0)

适用于 **YesPlayMusic 3.0.0 & 3.1.0+** 的独立 **Windows SMTC（System Media Transport Controls）** 插件。

## 功能特性

- **原生 WinRT SMTC 桥接（`bin/ypm-smtc-bridge.exe`）**：将正在播放的歌名、歌手、专辑、封面图与播放时间轴同步至 Windows 10/11 音量浮窗与锁屏媒体控制卡片，支持自定义应用显示名称（AUMID）。
- **系统媒体键双向控制（基于本地 MCP）**：响应 Windows 媒体浮窗与键盘媒体键的播放、暂停、停止、上一首、下一首、拖拽进度、随机播放与循环模式切换，自动通过 YesPlayMusic 内置 MCP 服务（`http://127.0.0.1:18888/mcp`）控制播放器。
- **双版本兼容、零孤儿进程**：
  - **YesPlayMusic 3.0.0**：由轻量级原生 C++ 桥接进程直接监听 `player.json`（不依赖 `powershell.exe`），进程随 `stdin` EOF 或父进程退出自动退出。
  - **YesPlayMusic 3.1.0+**：自动切至原生 `nowPlaying` / `playback` / `host.player.current()` 回调并关闭文件轮询（提示：3.1.0+ 客户端本身已内置原生 SMTC，可在插件设置中按需开关本插件）。

## 安装与使用

1. 打开 **YesPlayMusic → 设置 → 插件 → 安装插件**，选择「从本地文件夹安装…」选中本插件目录（或直接安装 `ypm-plugin-windows-smtc.zip`）。
2. 打开本插件卡片的 **设置**：
   - 在权限区打开 **「允许运行本机程序」**（运行 `bin/ypm-smtc-bridge.exe`）。
   - 若需要点击系统媒体浮窗控制播放/切歌，请在 **YesPlayMusic → 设置 → MCP** 中开启 MCP（默认端口 `18888`）。

## 重新编译原生桥接程序 & 运行测试

```powershell
powershell -ExecutionPolicy Bypass -File native\build.ps1
node test\verify.mjs
```

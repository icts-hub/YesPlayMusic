# ypm-plugin-netease-scrobble (v1.1.1)

适用于 **YesPlayMusic 3.0+** 的网易云音乐 **NCBL 听歌时长与最近播放同步插件**。在不修改原音源插件（如 `lymzzyh/ypm-plugin-netease`）的前提下，同时对接网易云「最近播放」与桌面端私有加密日志通道，按 **1:1 真实播放秒数**同步累计听歌时长、听歌足迹与黑胶时光机数据。

## 工作原理

- **双通道即时同步**：
  - **最近播放（`clientlog.music.163.com`）**：单曲实际播放满 4 秒时，通过 `eapi` `/api/feedback/weblog` 发送 `startplay` 行为记录，即时写入网易云「最近播放」。
  - **听歌时长与排行（`clientlog3.music.163.com`）**：内置纯 JS ChaCha20、256-bit RSA Key Wrap 与 **RFC 8878 Zstandard (`ZSTD`)** 压缩，在播放开始（`>= 4s`）及单曲结算（`>= 30s`）时分两次上报桌面端 NCBL v3 `_plv` 与 `_pld` 报文。
- **双模式兼容**：
  - **YesPlayMusic 3.0.0**：通过 `host.spawn`（Windows 下以 `-EncodedCommand` 静默后台启动）运行轻量只读监听器，读取软件内置的 `player.json` 播放进度快照并结算真实听歌秒数；内置父进程存活检测，主程序异常退出时自动回收自身，不留孤儿进程。
  - **YesPlayMusic 3.1.0+**：自动切换为原生 `nowPlaying` / `playback` / `scrobble` 回调，并关闭子进程监听器。
- **反风控机制**：
  - 忽略快进/跳播进度，严格按真实挂钟时间 1:1 累加，单曲不足 30 秒不上报 `_pld`。
  - 启动时已恢复的历史进度不计入时长；单曲循环自动切分会话；全局时间轴防重叠校验。

## 安装与配置

1. 打开 **YesPlayMusic → 设置 → 插件 → 安装插件**，选择「从本地文件夹安装…」并选中本插件目录（或直接安装 `ypm-plugin-netease-scrobble.zip`）。
2. 打开本插件卡片的 **设置**：
   - **登录账号**：点击 **登录** 使用网易云音乐 App 扫码登录（或在「备用 Cookie」中填入含 `MUSIC_U=...` 的 Cookie）。
   - **YesPlayMusic 3.0.0 用户必选**：在设置弹窗底部权限区打开 **「允许运行本机程序」** 开关，使插件能够读取 `player.json` 播放进度。
   - **可选**：开启 **「匹配本地及其他音源歌曲」** 后，播放本地音乐或其他插件曲目时会自动检索匹配的网易云歌曲 ID 并计入时长。
3. **网络与代理提醒**：请确保代理/去广告规则（Clash、AdGuard 等）**放行 `clientlog3.music.163.com` 与 `clientlog.music.163.com`**，否则上报会被静默拦截。

## 使用注意

- **关于 YesPlayMusic 首页缓存**：YesPlayMusic 3.0.0 客户端默认对首页（含「最近播放」卡片）保留约 **5 分钟 SWR 缓存**；实际播放几秒后即可在网易云官方 App / 网页端看到「最近播放」即时更新，YesPlayMusic 首页会在缓存过期重取后同步刷新。
- 请勿在同一时间于官方客户端和 YesPlayMusic 上并发听歌并上报，以免触发网易云时间轴冲突风控。
- 本插件不导出曲库/搜索接口，不会出现在「音乐来源」切换列表里；请继续保持 `lymzzyh/ypm-plugin-netease` 作为你的音乐来源。

## 本地测试

```bash
node test/verify.mjs
```

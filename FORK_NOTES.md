# Fork Notes (`icts-hub/YesPlayMusic`)

Based on upstream `qier222/YesPlayMusic` `main` (`v3.1.1+1`, which already includes upstream native Windows SMTC in `windows/runner/media_session.cpp` and Repeat-One playback mode).

## Changes Included in This Fork

1. **Windows Launch Maximized** ([flutter_window.cpp](windows/runner/flutter_window.cpp))
   - Displays the main window maximized (`SW_SHOWMAXIMIZED`) on first Flutter frame.

2. **Flutter 3.50.1 NVIDIA D3D11 Multithread Protection Proxy** ([windows/d3d11_mt_proxy/](windows/d3d11_mt_proxy/), [windows/CMakeLists.txt](windows/CMakeLists.txt))
   - Mitigates upstream Flutter `3.50.0` / `3.50.1` ANGLE immediate-context race (`flutter/flutter#196846`, fixed upstream in PR `#196897`) that causes `0xc0000005` crashes in `nvwgf2umx.dll` and GPU TDR freezes (`nvlddmkm` 153 / `AppHangB1`).
   - Built automatically as `d3d11.dll` alongside `YesPlayMusic.exe` on Windows x64 via MSVC + MASM (`ml64`), forwarding all 51 `System32\d3d11.dll` exports while calling `ID3D10Multithread::SetMultithreadProtected(TRUE)` on `D3D11CreateDevice` / `D3D11CreateDeviceAndSwapChain`.

3. **NetEase Listen Duration & Recent Plays Scrobbler Plugin** ([plugins/netease-scrobble/](plugins/netease-scrobble/))
   - `v1.1.1`: Dual-channel sync (`clientlog.music.163.com` `startplay` for immediate Recent Plays + `clientlog3.music.163.com` NCBL v3 ChaCha20/RSA-256/RFC-8878-ZSTD for 1:1 listen duration).
   - Supports YesPlayMusic 3.1.0+ native hooks (`nowPlaying` / `playback` / `scrobble`) and 3.0.0 `player.json` watcher with automatic parent-exit cleanup.

4. **Standalone Windows SMTC Plugin** ([plugins/windows-smtc/](plugins/windows-smtc/))
   - `v1.0.0`: Native C++ WinRT SMTC bridge (`bin/ypm-smtc-bridge.exe`, source in `native/smtc_bridge.cpp`) syncing track metadata, artwork, and timeline to Windows SMTC and routing media button / seek / shuffle / repeat events back via YesPlayMusic's local MCP endpoint (`control_playback`).
   - Compatible with both YesPlayMusic 3.0.0 (built-in native `player.json` watcher) and 3.1.0+ (native hooks).

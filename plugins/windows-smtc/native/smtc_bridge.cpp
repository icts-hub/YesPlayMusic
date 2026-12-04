// Native Windows SMTC (System Media Transport Controls) bridge for YesPlayMusic plugins.
// Communicates via UTF-8 line protocol over stdin/stdout:
//   stdin:
//     UPDATE\t<b64_title>\t<b64_artist>\t<b64_album>\t<playing:0|1>\t<posMs>\t<durMs>\t<b64_coverUrl>\t<shuffle:0|1>\t<repeat:off|all|one>
//     CLEAR
//     UNWATCH
//     QUIT
//   stdout:
//     READY
//     PLAYER\t<b64_player_json>
//     EVENT\t<action>\t<value>

#define WIN32_LEAN_AND_MEAN
#define NOMINMAX

#include <windows.h>
#include <shobjidl.h>
#include <shcore.h>
#include <shlwapi.h>
#include <SystemMediaTransportControlsInterop.h>

#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Media.h>
#include <winrt/Windows.Storage.Streams.h>

#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <fstream>
#include <iostream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace {

using TimeSpan = winrt::Windows::Foundation::TimeSpan;
using Uri = winrt::Windows::Foundation::Uri;
using namespace winrt::Windows::Media;
using namespace winrt::Windows::Storage::Streams;

constexpr UINT kMsgCommand = WM_APP + 10;
constexpr wchar_t kWndClassName[] = L"YpmSmtcPluginBridgeWindow";

std::mutex g_stdoutMutex;

void EmitLine(const std::string& line) {
    std::lock_guard<std::mutex> lock(g_stdoutMutex);
    std::fwrite(line.data(), 1, line.size(), stdout);
    std::fputc('\n', stdout);
    std::fflush(stdout);
}

std::wstring Utf8ToWide(const std::string& s) {
    if (s.empty()) return {};
    const int needed = ::MultiByteToWideChar(
        CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<size_t>(needed), L'\0');
    ::MultiByteToWideChar(
        CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), needed);
    return out;
}

std::string WideToUtf8(const std::wstring& w) {
    if (w.empty()) return {};
    const int needed = ::WideCharToMultiByte(
        CP_UTF8, 0, w.data(), static_cast<int>(w.size()), nullptr, 0, nullptr, nullptr);
    if (needed <= 0) return {};
    std::string out(static_cast<size_t>(needed), '\0');
    ::WideCharToMultiByte(
        CP_UTF8, 0, w.data(), static_cast<int>(w.size()), out.data(), needed, nullptr, nullptr);
    return out;
}

std::string Base64Encode(const std::string& in) {
    static constexpr char kTable[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((in.size() + 2) / 3) * 4);
    size_t i = 0;
    while (i + 3 <= in.size()) {
        const uint32_t v =
            (static_cast<uint8_t>(in[i]) << 16) |
            (static_cast<uint8_t>(in[i + 1]) << 8) |
            static_cast<uint8_t>(in[i + 2]);
        out.push_back(kTable[(v >> 18) & 0x3F]);
        out.push_back(kTable[(v >> 12) & 0x3F]);
        out.push_back(kTable[(v >> 6) & 0x3F]);
        out.push_back(kTable[v & 0x3F]);
        i += 3;
    }
    const size_t rem = in.size() - i;
    if (rem == 1) {
        const uint32_t v = static_cast<uint8_t>(in[i]) << 16;
        out.push_back(kTable[(v >> 18) & 0x3F]);
        out.push_back(kTable[(v >> 12) & 0x3F]);
        out.push_back('=');
        out.push_back('=');
    } else if (rem == 2) {
        const uint32_t v =
            (static_cast<uint8_t>(in[i]) << 16) |
            (static_cast<uint8_t>(in[i + 1]) << 8);
        out.push_back(kTable[(v >> 18) & 0x3F]);
        out.push_back(kTable[(v >> 12) & 0x3F]);
        out.push_back(kTable[(v >> 6) & 0x3F]);
        out.push_back('=');
    }
    return out;
}

std::string Base64Decode(const std::string& in) {
    static const int8_t kDec[256] = {
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,62,-1,-1,-1,63,
        52,53,54,55,56,57,58,59,60,61,-1,-1,-1,-2,-1,-1,
        -1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9,10,11,12,13,14,
        15,16,17,18,19,20,21,22,23,24,25,-1,-1,-1,-1,-1,
        -1,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,
        41,42,43,44,45,46,47,48,49,50,51,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
        -1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,
    };
    std::string out;
    out.reserve((in.size() * 3) / 4);
    uint32_t val = 0;
    int bits = -8;
    for (unsigned char c : in) {
        const int8_t d = kDec[c];
        if (d == -1) continue;
        if (d == -2) break;
        val = (val << 6) | static_cast<uint32_t>(d);
        bits += 6;
        if (bits >= 0) {
            out.push_back(static_cast<char>((val >> bits) & 0xFF));
            bits -= 8;
        }
    }
    return out;
}

std::vector<std::string> SplitTab(const std::string& line) {
    std::vector<std::string> parts;
    size_t start = 0;
    while (true) {
        const size_t pos = line.find('\t', start);
        if (pos == std::string::npos) {
            parts.push_back(line.substr(start));
            break;
        }
        parts.push_back(line.substr(start, pos - start));
        start = pos + 1;
    }
    return parts;
}

void RegisterAumid(const std::wstring& aumid, const std::wstring& displayName) {
    ::SetCurrentProcessExplicitAppUserModelID(aumid.c_str());
    const std::wstring subkey = L"Software\\Classes\\AppUserModelId\\" + aumid;
    HKEY key = nullptr;
    if (::RegCreateKeyExW(
            HKEY_CURRENT_USER, subkey.c_str(), 0, nullptr,
            REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, nullptr, &key, nullptr) == ERROR_SUCCESS) {
        const DWORD bytes = static_cast<DWORD>((displayName.size() + 1) * sizeof(wchar_t));
        ::RegSetValueExW(
            key, L"DisplayName", 0, REG_SZ,
            reinterpret_cast<const BYTE*>(displayName.c_str()), bytes);
        ::RegCloseKey(key);
    }
}

struct SmtcUpdatePayload {
    std::wstring title;
    std::wstring artist;
    std::wstring album;
    bool playing = false;
    int64_t positionMs = 0;
    int64_t durationMs = 0;
    std::wstring coverUrl;
    bool shuffle = false;
    std::string repeatMode = "off";
};

enum class BridgeCommandKind { kUpdate, kClear, kQuit };

struct BridgeCommand {
    BridgeCommandKind kind = BridgeCommandKind::kClear;
    SmtcUpdatePayload payload;
};

class SmtcSession {
 public:
    bool Init(HWND hwnd) {
        hwnd_ = hwnd;
        try {
            auto interop = winrt::get_activation_factory<
                SystemMediaTransportControls, ISystemMediaTransportControlsInterop>();
            winrt::check_hresult(interop->GetForWindow(
                hwnd,
                winrt::guid_of<ISystemMediaTransportControls>(),
                winrt::put_abi(controls_)));

            controls_.IsEnabled(true);
            controls_.IsPlayEnabled(true);
            controls_.IsPauseEnabled(true);
            controls_.IsStopEnabled(true);
            controls_.IsNextEnabled(true);
            controls_.IsPreviousEnabled(true);

            buttonToken_ = controls_.ButtonPressed(
                [](const auto&, const SystemMediaTransportControlsButtonPressedEventArgs& args) {
                    switch (args.Button()) {
                        case SystemMediaTransportControlsButton::Play:
                            EmitLine("EVENT\tplay\t");
                            break;
                        case SystemMediaTransportControlsButton::Pause:
                            EmitLine("EVENT\tpause\t");
                            break;
                        case SystemMediaTransportControlsButton::Stop:
                            EmitLine("EVENT\tstop\t");
                            break;
                        case SystemMediaTransportControlsButton::Next:
                            EmitLine("EVENT\tnext\t");
                            break;
                        case SystemMediaTransportControlsButton::Previous:
                            EmitLine("EVENT\tprevious\t");
                            break;
                        default:
                            break;
                    }
                });

            try {
                seekToken_ = controls_.PlaybackPositionChangeRequested(
                    [](const auto&, const PlaybackPositionChangeRequestedEventArgs& args) {
                        const double sec = std::chrono::duration<double>(
                            args.RequestedPlaybackPosition()).count();
                        if (std::isfinite(sec) && sec >= 0.0) {
                            char buf[64];
                            std::snprintf(buf, sizeof(buf), "EVENT\tseek\t%.3f", sec);
                            EmitLine(buf);
                        }
                    });
            } catch (...) {}

            try {
                shuffleToken_ = controls_.ShuffleEnabledChangeRequested(
                    [](const auto&, const ShuffleEnabledChangeRequestedEventArgs& args) {
                        EmitLine(args.RequestedShuffleEnabled()
                            ? "EVENT\tshuffle\t1"
                            : "EVENT\tshuffle\t0");
                    });
            } catch (...) {}

            try {
                repeatToken_ = controls_.AutoRepeatModeChangeRequested(
                    [](const auto&, const AutoRepeatModeChangeRequestedEventArgs& args) {
                        switch (args.RequestedAutoRepeatMode()) {
                            case MediaPlaybackAutoRepeatMode::List:
                                EmitLine("EVENT\trepeat\tall");
                                break;
                            case MediaPlaybackAutoRepeatMode::Track:
                                EmitLine("EVENT\trepeat\tone");
                                break;
                            default:
                                EmitLine("EVENT\trepeat\toff");
                                break;
                        }
                    });
            } catch (...) {}

            return true;
        } catch (const winrt::hresult_error& err) {
            std::fprintf(stderr, "SMTC init failed: 0x%08lx %s\n",
                         static_cast<unsigned long>(err.code()),
                         winrt::to_string(err.message()).c_str());
            return false;
        } catch (const std::exception& err) {
            std::fprintf(stderr, "SMTC init failed: %s\n", err.what());
            return false;
        }
    }

    void ApplyUpdate(const SmtcUpdatePayload& p) {
        if (!controls_) return;
        try {
            controls_.IsEnabled(true);
            controls_.PlaybackStatus(
                p.playing ? MediaPlaybackStatus::Playing : MediaPlaybackStatus::Paused);
            controls_.ShuffleEnabled(p.shuffle);
            if (p.repeatMode == "all") {
                controls_.AutoRepeatMode(MediaPlaybackAutoRepeatMode::List);
            } else if (p.repeatMode == "one") {
                controls_.AutoRepeatMode(MediaPlaybackAutoRepeatMode::Track);
            } else {
                controls_.AutoRepeatMode(MediaPlaybackAutoRepeatMode::None);
            }

            auto updater = controls_.DisplayUpdater();
            const bool metaChanged =
                (p.title != lastTitle_ || p.artist != lastArtist_ ||
                 p.album != lastAlbum_ || p.coverUrl != lastCoverUrl_ || !active_);

            if (metaChanged) {
                updater.Type(MediaPlaybackType::Music);
                auto music = updater.MusicProperties();
                music.Title(p.title);
                music.Artist(p.artist);
                music.AlbumTitle(p.album);

                if (p.coverUrl != lastCoverUrl_) {
                    lastCoverUrl_ = p.coverUrl;
                    UpdateThumbnail(updater, p.coverUrl);
                }
                updater.Update();
                lastTitle_ = p.title;
                lastArtist_ = p.artist;
                lastAlbum_ = p.album;
            }

            if (p.durationMs > 0) {
                const int64_t clampedPos =
                    p.positionMs < 0 ? 0 : (p.positionMs > p.durationMs ? p.durationMs : p.positionMs);
                SystemMediaTransportControlsTimelineProperties timeline;
                timeline.StartTime(TimeSpan{0});
                timeline.MinSeekTime(TimeSpan{0});
                timeline.EndTime(std::chrono::milliseconds(p.durationMs));
                timeline.MaxSeekTime(std::chrono::milliseconds(p.durationMs));
                timeline.Position(std::chrono::milliseconds(clampedPos));
                controls_.UpdateTimelineProperties(timeline);
            }
            active_ = true;
        } catch (const winrt::hresult_error& err) {
            std::fprintf(stderr, "SMTC update failed: 0x%08lx\n",
                         static_cast<unsigned long>(err.code()));
        } catch (...) {}
    }

    void Clear() {
        if (!controls_) return;
        try {
            controls_.PlaybackStatus(MediaPlaybackStatus::Closed);
            auto updater = controls_.DisplayUpdater();
            updater.ClearAll();
            updater.Update();
            controls_.IsEnabled(false);
        } catch (...) {}
        active_ = false;
        lastTitle_.clear();
        lastArtist_.clear();
        lastAlbum_.clear();
        lastCoverUrl_.clear();
    }

    void Shutdown() {
        if (!controls_) return;
        try {
            if (buttonToken_.value) controls_.ButtonPressed(buttonToken_);
            if (seekToken_.value) controls_.PlaybackPositionChangeRequested(seekToken_);
            if (shuffleToken_.value) controls_.ShuffleEnabledChangeRequested(shuffleToken_);
            if (repeatToken_.value) controls_.AutoRepeatModeChangeRequested(repeatToken_);
        } catch (...) {}
        Clear();
        controls_ = nullptr;
    }

    bool IsEnabled() const {
        return controls_ && controls_.IsEnabled();
    }

 private:
    static void UpdateThumbnail(SystemMediaTransportControlsDisplayUpdater& updater,
                                const std::wstring& coverUrl) {
        if (coverUrl.empty()) {
            updater.Thumbnail(nullptr);
            return;
        }
        try {
            if (coverUrl.rfind(L"http://", 0) == 0 || coverUrl.rfind(L"https://", 0) == 0) {
                Uri uri(coverUrl);
                updater.Thumbnail(RandomAccessStreamReference::CreateFromUri(uri));
                return;
            }
            // Local file path
            std::wstring localPath = coverUrl;
            if (localPath.rfind(L"file:///", 0) == 0) {
                localPath = localPath.substr(8);
                for (auto& ch : localPath) {
                    if (ch == L'/') ch = L'\\';
                }
            }
            winrt::com_ptr<IStream> fileStream;
            if (SUCCEEDED(::SHCreateStreamOnFileEx(
                    localPath.c_str(),
                    STGM_READ | STGM_SHARE_DENY_NONE,
                    FILE_ATTRIBUTE_NORMAL,
                    FALSE,
                    nullptr,
                    fileStream.put()))) {
                IRandomAccessStream ras{nullptr};
                if (SUCCEEDED(::CreateRandomAccessStreamOverStream(
                        fileStream.get(),
                        BSOS_DEFAULT,
                        winrt::guid_of<IRandomAccessStream>(),
                        winrt::put_abi(ras))) &&
                    ras) {
                    updater.Thumbnail(RandomAccessStreamReference::CreateFromStream(ras));
                    return;
                }
            }
        } catch (...) {}
        updater.Thumbnail(nullptr);
    }

    HWND hwnd_ = nullptr;
    SystemMediaTransportControls controls_{nullptr};
    winrt::event_token buttonToken_{};
    winrt::event_token seekToken_{};
    winrt::event_token shuffleToken_{};
    winrt::event_token repeatToken_{};
    bool active_ = false;
    std::wstring lastTitle_;
    std::wstring lastArtist_;
    std::wstring lastAlbum_;
    std::wstring lastCoverUrl_;
};

std::mutex g_queueMutex;
std::deque<BridgeCommand> g_queue;
SmtcSession g_session;
std::atomic<bool> g_watchEnabled{false};
std::atomic<bool> g_stopFlag{false};

void EnqueueCommand(HWND hwnd, BridgeCommand cmd) {
    {
        std::lock_guard<std::mutex> lock(g_queueMutex);
        g_queue.push_back(std::move(cmd));
    }
    ::PostMessageW(hwnd, kMsgCommand, 0, 0);
}

LRESULT CALLBACK BridgeWndProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
    if (msg == kMsgCommand) {
        std::deque<BridgeCommand> batch;
        {
            std::lock_guard<std::mutex> lock(g_queueMutex);
            batch.swap(g_queue);
        }
        for (const auto& cmd : batch) {
            if (cmd.kind == BridgeCommandKind::kUpdate) {
                g_session.ApplyUpdate(cmd.payload);
            } else if (cmd.kind == BridgeCommandKind::kClear) {
                g_session.Clear();
            } else if (cmd.kind == BridgeCommandKind::kQuit) {
                ::DestroyWindow(hwnd);
                return 0;
            }
        }
        return 0;
    }
    if (msg == WM_CLOSE) {
        ::DestroyWindow(hwnd);
        return 0;
    }
    if (msg == WM_DESTROY) {
        g_session.Shutdown();
        ::PostQuitMessage(0);
        return 0;
    }
    return ::DefWindowProcW(hwnd, msg, wp, lp);
}

HWND CreateHiddenSmtcWindow(HINSTANCE hinst) {
    WNDCLASSEXW wc{};
    wc.cbSize = sizeof(wc);
    wc.lpfnWndProc = BridgeWndProc;
    wc.hInstance = hinst;
    wc.lpszClassName = kWndClassName;
    ::RegisterClassExW(&wc);

    // Top-level hidden WS_OVERLAPPED window (HWND_MESSAGE is rejected by SMTC Interop).
    return ::CreateWindowExW(
        0,
        kWndClassName,
        L"YesPlayMusic SMTC Bridge",
        WS_OVERLAPPED,
        0, 0, 0, 0,
        nullptr,
        nullptr,
        hinst,
        nullptr);
}

int64_t ParseInt64(const std::string& s) {
    if (s.empty()) return 0;
    try {
        return std::stoll(s);
    } catch (...) {
        return 0;
    }
}

void StdinLoop(HWND hwnd) {
    std::string line;
    while (!g_stopFlag.load() && std::getline(std::cin, line)) {
        if (!line.empty() && line.back() == '\r') {
            line.pop_back();
        }
        if (line.empty()) continue;

        auto parts = SplitTab(line);
        const std::string& op = parts[0];
        if (op == "UPDATE" && parts.size() >= 8) {
            BridgeCommand cmd;
            cmd.kind = BridgeCommandKind::kUpdate;
            cmd.payload.title = Utf8ToWide(Base64Decode(parts[1]));
            cmd.payload.artist = Utf8ToWide(Base64Decode(parts[2]));
            cmd.payload.album = Utf8ToWide(Base64Decode(parts[3]));
            cmd.payload.playing = (parts[4] == "1" || parts[4] == "true");
            cmd.payload.positionMs = ParseInt64(parts[5]);
            cmd.payload.durationMs = ParseInt64(parts[6]);
            cmd.payload.coverUrl = Utf8ToWide(Base64Decode(parts[7]));
            if (parts.size() >= 9) {
                cmd.payload.shuffle = (parts[8] == "1" || parts[8] == "true");
            }
            if (parts.size() >= 10) {
                cmd.payload.repeatMode = parts[9];
            }
            EnqueueCommand(hwnd, std::move(cmd));
        } else if (op == "CLEAR") {
            BridgeCommand cmd;
            cmd.kind = BridgeCommandKind::kClear;
            EnqueueCommand(hwnd, std::move(cmd));
        } else if (op == "UNWATCH") {
            g_watchEnabled.store(false);
        } else if (op == "QUIT") {
            break;
        }
    }
    g_stopFlag.store(true);
    BridgeCommand quitCmd;
    quitCmd.kind = BridgeCommandKind::kQuit;
    EnqueueCommand(hwnd, std::move(quitCmd));
}

void WatchPlayerFileLoop(std::wstring watchPath) {
    ULONGLONG lastWrite = 0;
    int idleTicks = 0;
    while (!g_stopFlag.load() && g_watchEnabled.load()) {
        WIN32_FILE_ATTRIBUTE_DATA fad{};
        if (::GetFileAttributesExW(watchPath.c_str(), GetFileExInfoStandard, &fad)) {
            const ULONGLONG ft =
                (static_cast<ULONGLONG>(fad.ftLastWriteTime.dwHighDateTime) << 32) |
                static_cast<ULONGLONG>(fad.ftLastWriteTime.dwLowDateTime);
            if (ft != lastWrite) {
                std::ifstream ifs(watchPath, std::ios::binary);
                if (ifs) {
                    std::string content(
                        (std::istreambuf_iterator<char>(ifs)),
                        std::istreambuf_iterator<char>());
                    if (!content.empty()) {
                        EmitLine("PLAYER\t" + Base64Encode(content));
                        lastWrite = ft;
                        idleTicks = 0;
                    }
                }
            } else {
                idleTicks++;
                if (idleTicks >= 10 && (idleTicks % 10) == 0) {
                    EmitLine("IDLE");
                }
            }
        }
        for (int i = 0; i < 15 && !g_stopFlag.load() && g_watchEnabled.load(); ++i) {
            ::Sleep(100);
        }
    }
}

void ParentWatchLoop(HWND hwnd, DWORD parentPid) {
    HANDLE hParent = ::OpenProcess(SYNCHRONIZE, FALSE, parentPid);
    if (!hParent) return;
    while (!g_stopFlag.load()) {
        const DWORD wait = ::WaitForSingleObject(hParent, 500);
        if (wait == WAIT_OBJECT_0) {
            g_stopFlag.store(true);
            BridgeCommand quitCmd;
            quitCmd.kind = BridgeCommandKind::kQuit;
            EnqueueCommand(hwnd, std::move(quitCmd));
            break;
        }
    }
    ::CloseHandle(hParent);
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
    std::wstring displayName = L"YesPlayMusic";
    std::wstring aumid = L"0xTangerine.YesPlayMusic.SMTCPlugin";
    std::wstring watchFile;
    DWORD parentPid = 0;
    bool selfTest = false;

    for (int i = 1; i < argc; ++i) {
        std::wstring arg = argv[i];
        if (arg == L"--self-test") {
            selfTest = true;
        } else if (arg == L"--display-name" && i + 1 < argc) {
            displayName = argv[++i];
        } else if (arg == L"--aumid" && i + 1 < argc) {
            aumid = argv[++i];
        } else if (arg == L"--watch-file" && i + 1 < argc) {
            watchFile = argv[++i];
        } else if (arg == L"--parent-pid" && i + 1 < argc) {
            parentPid = static_cast<DWORD>(std::wcstoul(argv[++i], nullptr, 10));
        }
    }

    winrt::init_apartment(winrt::apartment_type::single_threaded);
    RegisterAumid(aumid, displayName);

    HWND hwnd = CreateHiddenSmtcWindow(::GetModuleHandleW(nullptr));
    if (!hwnd) {
        std::fprintf(stderr, "Failed to create hidden SMTC window\n");
        winrt::uninit_apartment();
        return 1;
    }

    if (!g_session.Init(hwnd)) {
        ::DestroyWindow(hwnd);
        winrt::uninit_apartment();
        return 2;
    }

    if (selfTest) {
        SmtcUpdatePayload testPayload;
        testPayload.title = L"YesPlayMusic SMTC Self-Test";
        testPayload.artist = L"YesPlayMusic Plugin";
        testPayload.album = L"Verification";
        testPayload.playing = true;
        testPayload.positionMs = 12000;
        testPayload.durationMs = 180000;
        testPayload.shuffle = false;
        testPayload.repeatMode = "all";
        g_session.ApplyUpdate(testPayload);
        const bool ok = g_session.IsEnabled();
        g_session.Shutdown();
        ::DestroyWindow(hwnd);
        winrt::uninit_apartment();
        if (!ok) {
            std::printf("[FAIL] SMTC session did not report IsEnabled()==true\n");
            return 3;
        }
        std::printf("[PASS] SMTC bridge WinRT self-test OK\n");
        return 0;
    }

    EmitLine("READY");

    std::thread stdinThread(StdinLoop, hwnd);

    std::thread watchThread;
    if (!watchFile.empty()) {
        g_watchEnabled.store(true);
        watchThread = std::thread(WatchPlayerFileLoop, watchFile);
    }

    std::thread parentThread;
    if (parentPid != 0) {
        parentThread = std::thread(ParentWatchLoop, hwnd, parentPid);
    }

    MSG msg{};
    while (::GetMessageW(&msg, nullptr, 0, 0) > 0) {
        ::TranslateMessage(&msg);
        ::DispatchMessageW(&msg);
    }

    g_stopFlag.store(true);
    g_watchEnabled.store(false);
    if (watchThread.joinable()) watchThread.join();
    if (parentThread.joinable()) parentThread.join();
    // Detach stdinThread if blocked on stdin read during parent-exit shutdown
    if (stdinThread.joinable()) stdinThread.detach();

    winrt::uninit_apartment();
    return 0;
}

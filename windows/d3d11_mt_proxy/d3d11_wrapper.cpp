#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <d3d10.h>

// Local GUID for ID3D10Multithread ({9B7E4E00-342C-4106-A19F-4F2704F689F0})
// Avoids linking against external dxguid/uuid import libraries.
static const GUID IID_ID3D10Multithread_Local = {
    0x9B7E4E00, 0x342C, 0x4106,
    {0xA1, 0x9F, 0x4F, 0x27, 0x04, 0xF6, 0x89, 0xF0}
};

using PFN_D3D11CreateDevice = HRESULT(WINAPI*)(
    IDXGIAdapter*,
    D3D_DRIVER_TYPE,
    HMODULE,
    UINT,
    const D3D_FEATURE_LEVEL*,
    UINT,
    UINT,
    ID3D11Device**,
    D3D_FEATURE_LEVEL*,
    ID3D11DeviceContext**
);

using PFN_D3D11CreateDeviceAndSwapChain = HRESULT(WINAPI*)(
    IDXGIAdapter*,
    D3D_DRIVER_TYPE,
    HMODULE,
    UINT,
    const D3D_FEATURE_LEVEL*,
    UINT,
    UINT,
    const DXGI_SWAP_CHAIN_DESC*,
    IDXGISwapChain**,
    ID3D11Device**,
    D3D_FEATURE_LEVEL*,
    ID3D11DeviceContext**
);

extern "C" {
    extern FARPROC g_thunkProcs[49];
}

static const char* const kForwardedExportNames[49] = {
    "D3D11CreateDeviceForD3D12",
    "D3DKMTCloseAdapter",
    "D3DKMTDestroyAllocation",
    "D3DKMTDestroyContext",
    "D3DKMTDestroyDevice",
    "D3DKMTDestroySynchronizationObject",
    "D3DKMTPresent",
    "D3DKMTQueryAdapterInfo",
    "D3DKMTSetDisplayPrivateDriverFormat",
    "D3DKMTSignalSynchronizationObject",
    "D3DKMTUnlock",
    "D3DKMTWaitForSynchronizationObject",
    "EnableFeatureLevelUpgrade",
    "OpenAdapter10",
    "OpenAdapter10_2",
    "CreateDirect3D11DeviceFromDXGIDevice",
    "CreateDirect3D11SurfaceFromDXGISurface",
    "D3D11CoreCreateDevice",
    "D3D11CoreCreateLayeredDevice",
    "D3D11CoreGetLayeredDeviceSize",
    "D3D11CoreRegisterLayers",
    "D3D11On12CreateDevice",
    "D3DKMTCreateAllocation",
    "D3DKMTCreateContext",
    "D3DKMTCreateDevice",
    "D3DKMTCreateSynchronizationObject",
    "D3DKMTEscape",
    "D3DKMTGetContextSchedulingPriority",
    "D3DKMTGetDeviceState",
    "D3DKMTGetDisplayModeList",
    "D3DKMTGetMultisampleMethodList",
    "D3DKMTGetRuntimeData",
    "D3DKMTGetSharedPrimaryHandle",
    "D3DKMTLock",
    "D3DKMTOpenAdapterFromHdc",
    "D3DKMTOpenResource",
    "D3DKMTQueryAllocationResidency",
    "D3DKMTQueryResourceInfo",
    "D3DKMTRender",
    "D3DKMTSetAllocationPriority",
    "D3DKMTSetContextSchedulingPriority",
    "D3DKMTSetDisplayMode",
    "D3DKMTSetGammaRamp",
    "D3DKMTSetVidPnSourceOwner",
    "D3DKMTWaitForVerticalBlankEvent",
    "D3DPerformance_BeginEvent",
    "D3DPerformance_EndEvent",
    "D3DPerformance_GetStatus",
    "D3DPerformance_SetMarker",
};

static INIT_ONCE g_initOnce = INIT_ONCE_STATIC_INIT;
static HMODULE g_realD3D11 = nullptr;
static PFN_D3D11CreateDevice g_realCreateDevice = nullptr;
static PFN_D3D11CreateDeviceAndSwapChain g_realCreateDeviceAndSwapChain = nullptr;

static HRESULT WINAPI MissingForwardedExportStub() {
    return E_NOTIMPL;
}

static BOOL CALLBACK InitRealD3D11Callback(PINIT_ONCE, PVOID, PVOID*) {
    wchar_t fullPath[MAX_PATH] = {};
    constexpr wchar_t kSuffix[] = L"\\d3d11.dll";
    const UINT len = ::GetSystemDirectoryW(fullPath, MAX_PATH);
    if (len > 0 && len + (sizeof(kSuffix) / sizeof(wchar_t)) <= MAX_PATH) {
        for (size_t i = 0; i < sizeof(kSuffix) / sizeof(wchar_t); ++i) {
            fullPath[len + i] = kSuffix[i];
        }
        g_realD3D11 = ::LoadLibraryExW(fullPath, nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
    }

    if (g_realD3D11) {
        g_realCreateDevice = reinterpret_cast<PFN_D3D11CreateDevice>(
            reinterpret_cast<void*>(::GetProcAddress(g_realD3D11, "D3D11CreateDevice")));
        g_realCreateDeviceAndSwapChain = reinterpret_cast<PFN_D3D11CreateDeviceAndSwapChain>(
            reinterpret_cast<void*>(::GetProcAddress(g_realD3D11, "D3D11CreateDeviceAndSwapChain")));
        for (size_t i = 0; i < 49; ++i) {
            FARPROC resolved = ::GetProcAddress(g_realD3D11, kForwardedExportNames[i]);
            g_thunkProcs[i] = resolved
                ? resolved
                : reinterpret_cast<FARPROC>(reinterpret_cast<void*>(&MissingForwardedExportStub));
        }
    } else {
        for (size_t i = 0; i < 49; ++i) {
            g_thunkProcs[i] =
                reinterpret_cast<FARPROC>(reinterpret_cast<void*>(&MissingForwardedExportStub));
        }
    }
    return TRUE;
}

extern "C" void EnsureD3D11Initialized() {
    ::InitOnceExecuteOnce(&g_initOnce, InitRealD3D11Callback, nullptr, nullptr);
}

// Equivalent to upstream Flutter PR #196897: guard ANGLE's shared immediate
// context against concurrent Raster (present) and IO (texture upload) calls.
static void EnableImmediateContextMultithreadProtection(
    ID3D11Device* device,
    ID3D11DeviceContext* immediateCtx) {
    ID3D11DeviceContext* ctx = immediateCtx;
    if (ctx) {
        ctx->AddRef();
    } else if (device) {
        device->GetImmediateContext(&ctx);
    }
    if (!ctx) {
        return;
    }

    ID3D10Multithread* multithread = nullptr;
    if (SUCCEEDED(ctx->QueryInterface(IID_ID3D10Multithread_Local,
                                      reinterpret_cast<void**>(&multithread))) &&
        multithread) {
        multithread->SetMultithreadProtected(TRUE);
        multithread->Release();
    }
    ctx->Release();
}

extern "C" HRESULT WINAPI Wrap_D3D11CreateDevice(
    IDXGIAdapter* pAdapter,
    D3D_DRIVER_TYPE DriverType,
    HMODULE Software,
    UINT Flags,
    const D3D_FEATURE_LEVEL* pFeatureLevels,
    UINT FeatureLevels,
    UINT SDKVersion,
    ID3D11Device** ppDevice,
    D3D_FEATURE_LEVEL* pFeatureLevel,
    ID3D11DeviceContext** ppImmediateContext) {
    EnsureD3D11Initialized();
    if (!g_realCreateDevice) {
        return E_FAIL;
    }

    const bool probingOnly = (ppDevice == nullptr && ppImmediateContext == nullptr);
    const UINT effectiveFlags = probingOnly
        ? Flags
        : (Flags & ~static_cast<UINT>(D3D11_CREATE_DEVICE_SINGLETHREADED));

    HRESULT hr = g_realCreateDevice(
        pAdapter,
        DriverType,
        Software,
        effectiveFlags,
        pFeatureLevels,
        FeatureLevels,
        SDKVersion,
        ppDevice,
        pFeatureLevel,
        ppImmediateContext);

    if (!probingOnly && SUCCEEDED(hr) && hr != S_FALSE) {
        EnableImmediateContextMultithreadProtection(
            ppDevice ? *ppDevice : nullptr,
            ppImmediateContext ? *ppImmediateContext : nullptr);
    }
    return hr;
}

extern "C" HRESULT WINAPI Wrap_D3D11CreateDeviceAndSwapChain(
    IDXGIAdapter* pAdapter,
    D3D_DRIVER_TYPE DriverType,
    HMODULE Software,
    UINT Flags,
    const D3D_FEATURE_LEVEL* pFeatureLevels,
    UINT FeatureLevels,
    UINT SDKVersion,
    const DXGI_SWAP_CHAIN_DESC* pSwapChainDesc,
    IDXGISwapChain** ppSwapChain,
    ID3D11Device** ppDevice,
    D3D_FEATURE_LEVEL* pFeatureLevel,
    ID3D11DeviceContext** ppImmediateContext) {
    EnsureD3D11Initialized();
    if (!g_realCreateDeviceAndSwapChain) {
        return E_FAIL;
    }

    const bool probingOnly =
        (ppDevice == nullptr && ppImmediateContext == nullptr && ppSwapChain == nullptr);
    const UINT effectiveFlags = probingOnly
        ? Flags
        : (Flags & ~static_cast<UINT>(D3D11_CREATE_DEVICE_SINGLETHREADED));

    HRESULT hr = g_realCreateDeviceAndSwapChain(
        pAdapter,
        DriverType,
        Software,
        effectiveFlags,
        pFeatureLevels,
        FeatureLevels,
        SDKVersion,
        pSwapChainDesc,
        ppSwapChain,
        ppDevice,
        pFeatureLevel,
        ppImmediateContext);

    if (!probingOnly && SUCCEEDED(hr) && hr != S_FALSE) {
        EnableImmediateContextMultithreadProtection(
            ppDevice ? *ppDevice : nullptr,
            ppImmediateContext ? *ppImmediateContext : nullptr);
    }
    return hr;
}

BOOL WINAPI DllMain(HINSTANCE hinstDLL, DWORD fdwReason, LPVOID) {
    if (fdwReason == DLL_PROCESS_ATTACH) {
        ::DisableThreadLibraryCalls(hinstDLL);
    }
    return TRUE;
}

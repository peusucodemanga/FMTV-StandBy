// Free My TV — Low-Latency WASAPI Loopback (Win11 Per-Process Loopback by --pid, or default render loopback) -> Streaming WAV on stdout
// Compile: g++ -O2 -std=c++17 spotify-audio.cpp -o spotify-audio.exe -lole32 -lmmdevapi -static-libgcc -static-libstdc++
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <ksmedia.h>
#include <io.h>
#include <fcntl.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <vector>
#include <algorithm>
#include <cmath>
#include <atomic>

// Windows 11 Process Loopback definitions (inline so MinGW compiles cleanly without Windows 11 SDK headers)
#ifndef VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK
#define VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK L"VAD\\Process_Loopback"
#endif

enum FMTV_AUDIOCLIENT_ACTIVATION_TYPE {
    FMTV_ACT_DEFAULT = 0,
    FMTV_ACT_PROCESS_LOOPBACK = 1
};
enum FMTV_PROCESS_LOOPBACK_MODE {
    FMTV_LOOPBACK_INCLUDE_TREE = 0,
    FMTV_LOOPBACK_EXCLUDE_TREE = 1
};
struct FMTV_PROCESS_LOOPBACK_PARAMS {
    DWORD TargetProcessId;
    FMTV_PROCESS_LOOPBACK_MODE ProcessLoopbackMode;
};
struct FMTV_ACTIVATION_PARAMS {
    FMTV_AUDIOCLIENT_ACTIVATION_TYPE ActivationType;
    union {
        FMTV_PROCESS_LOOPBACK_PARAMS ProcessLoopbackParams;
    };
};

static const CLSID CLSID_MMDeviceEnumerator_L =
    {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
static const IID IID_IMMDeviceEnumerator_L =
    {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
static const IID IID_IAudioClient_L =
    {0x1CB9AD4C, 0xDBFA, 0x4C32, {0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}};
static const IID IID_IAudioCaptureClient_L =
    {0xC8ADBD64, 0xE71E, 0x48A0, {0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17}};
static const IID IID_IActivateAudioInterfaceCompletionHandler_L =
    {0x41D949AB, 0x9862, 0x444A, {0x80, 0xF6, 0xC2, 0x61, 0x33, 0x4D, 0xA5, 0xEB}};
static const IID IID_IAgileObject_L =
    {0x94EA2B94, 0xE9CC, 0x49E0, {0xC0, 0xFF, 0xEE, 0x64, 0xCA, 0x8F, 0x5B, 0x90}};
static const GUID SUBTYPE_IEEE_FLOAT_L =
    {0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71}};

class ActivateHandler : public IActivateAudioInterfaceCompletionHandler {
    std::atomic<LONG> ref_{1};
public:
    HANDLE doneEvent = nullptr;
    HRESULT activateHr = E_FAIL;
    IAudioClient* client = nullptr;

    ActivateHandler() { doneEvent = CreateEventW(nullptr, TRUE, FALSE, nullptr); }
    ~ActivateHandler() { if (doneEvent) CloseHandle(doneEvent); }

    ULONG STDMETHODCALLTYPE AddRef() override { return ++ref_; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --ref_;
        if (r == 0) delete this;
        return r;
    }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (IsEqualIID(riid, IID_IUnknown) ||
            IsEqualIID(riid, IID_IActivateAudioInterfaceCompletionHandler_L) ||
            IsEqualIID(riid, IID_IAgileObject_L)) {
            *ppv = static_cast<IActivateAudioInterfaceCompletionHandler*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    HRESULT STDMETHODCALLTYPE ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        IUnknown* unk = nullptr;
        HRESULT hrRes = E_FAIL;
        HRESULT hr = op->GetActivateResult(&hrRes, &unk);
        if (SUCCEEDED(hr) && SUCCEEDED(hrRes) && unk) {
            hr = unk->QueryInterface(IID_IAudioClient_L, (void**)&client);
            unk->Release();
            activateHr = hr;
        } else {
            activateHr = FAILED(hr) ? hr : hrRes;
        }
        SetEvent(doneEvent);
        return S_OK;
    }
};

static bool activate_process_loopback(DWORD pid, IAudioClient** outClient) {
    FMTV_ACTIVATION_PARAMS params{};
    params.ActivationType = FMTV_ACT_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode = FMTV_LOOPBACK_INCLUDE_TREE;

    PROPVARIANT pv;
    PropVariantInit(&pv);
    pv.vt = VT_BLOB;
    pv.blob.cbSize = sizeof(params);
    pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

    ActivateHandler* handler = new ActivateHandler();
    IActivateAudioInterfaceAsyncOperation* asyncOp = nullptr;
    HRESULT hr = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        IID_IAudioClient_L,
        &pv,
        handler,
        &asyncOp
    );
    if (FAILED(hr)) {
        handler->Release();
        return false;
    }
    WaitForSingleObject(handler->doneEvent, 5000);
    if (asyncOp) asyncOp->Release();
    bool ok = SUCCEEDED(handler->activateHr) && handler->client != nullptr;
    if (ok) *outClient = handler->client;
    handler->Release();
    return ok;
}

static void write_u32(uint8_t* p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
    p[2] = (uint8_t)((v >> 16) & 0xFF);
    p[3] = (uint8_t)((v >> 24) & 0xFF);
}
static void write_u16(uint8_t* p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFF);
    p[1] = (uint8_t)((v >> 8) & 0xFF);
}
static bool write_all(const void* buf, size_t len) {
    const uint8_t* p = static_cast<const uint8_t*>(buf);
    while (len > 0) {
        size_t n = std::fwrite(p, 1, len, stdout);
        if (n == 0) return false;
        p += n;
        len -= n;
    }
    return std::fflush(stdout) == 0;
}
static inline int16_t float_to_s16(float f) {
    if (f > 1.0f) f = 1.0f;
    else if (f < -1.0f) f = -1.0f;
    return (int16_t)std::lrintf(f * 32767.0f);
}

int main(int argc, char** argv) {
    _setmode(_fileno(stdout), _O_BINARY);

    DWORD targetPid = 0;
    for (int i = 1; i + 1 < argc; ++i) {
        if (std::strcmp(argv[i], "--pid") == 0) {
            targetPid = (DWORD)std::strtoul(argv[i + 1], nullptr, 10);
        }
    }

    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) return 1;

    IMMDeviceEnumerator* enumerator = nullptr;
    IMMDevice* device = nullptr;
    IAudioClient* audioClient = nullptr;
    IAudioCaptureClient* captureClient = nullptr;
    WAVEFORMATEX* pwfx = nullptr;
    WAVEFORMATEX customWfx{};
    bool usedProcLoopback = false;

    if (targetPid > 0 && activate_process_loopback(targetPid, &audioClient)) {
        // Win11 process loopback accepts a standard 44100 Hz 16-bit stereo PCM format directly!
        usedProcLoopback = true;
        customWfx.wFormatTag = WAVE_FORMAT_PCM;
        customWfx.nChannels = 2;
        customWfx.nSamplesPerSec = 44100;
        customWfx.wBitsPerSample = 16;
        customWfx.nBlockAlign = 4;
        customWfx.nAvgBytesPerSec = 44100 * 4;
        customWfx.cbSize = 0;
        hr = audioClient->Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            1000000, 0, &customWfx, nullptr
        );
        if (FAILED(hr)) {
            audioClient->Release();
            audioClient = nullptr;
            usedProcLoopback = false;
        }
    }

    if (!audioClient) {
        hr = CoCreateInstance(CLSID_MMDeviceEnumerator_L, nullptr, CLSCTX_ALL,
                              IID_IMMDeviceEnumerator_L, (void**)&enumerator);
        if (FAILED(hr) || !enumerator) return 2;
        hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device);
        if (FAILED(hr) || !device) return 3;
        hr = device->Activate(IID_IAudioClient_L, CLSCTX_ALL, nullptr, (void**)&audioClient);
        if (FAILED(hr) || !audioClient) return 4;
        hr = audioClient->GetMixFormat(&pwfx);
        if (FAILED(hr) || !pwfx) return 5;
        hr = audioClient->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK,
                                     1000000, 0, pwfx, nullptr);
        if (FAILED(hr)) return 6;
    }

    const WAVEFORMATEX* activeFmt = usedProcLoopback ? &customWfx : pwfx;
    const uint32_t sampleRate = activeFmt->nSamplesPerSec;
    const uint16_t inChannels = activeFmt->nChannels;
    bool isFloat = (activeFmt->wFormatTag == WAVE_FORMAT_IEEE_FLOAT);
    if (activeFmt->wFormatTag == WAVE_FORMAT_EXTENSIBLE && activeFmt->cbSize >= 22) {
        const WAVEFORMATEXTENSIBLE* ext = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(activeFmt);
        if (IsEqualGUID(ext->SubFormat, SUBTYPE_IEEE_FLOAT_L)) isFloat = true;
    }

    hr = audioClient->GetService(IID_IAudioCaptureClient_L, (void**)&captureClient);
    if (FAILED(hr) || !captureClient) return 7;

    uint8_t wav[44];
    std::memcpy(wav + 0, "RIFF", 4);
    write_u32(wav + 4, 0xFFFFFFFFu);
    std::memcpy(wav + 8, "WAVE", 4);
    std::memcpy(wav + 12, "fmt ", 4);
    write_u32(wav + 16, 16);
    write_u16(wav + 20, 1);
    write_u16(wav + 22, 2);
    write_u32(wav + 24, sampleRate);
    write_u32(wav + 28, sampleRate * 4);
    write_u16(wav + 32, 4);
    write_u16(wav + 34, 16);
    std::memcpy(wav + 36, "data", 4);
    write_u32(wav + 40, 0xFFFFFFFFu);
    if (!write_all(wav, sizeof(wav))) return 0;

    hr = audioClient->Start();
    if (FAILED(hr)) return 8;

    const size_t silenceFrames = std::max<size_t>(1, sampleRate / 50);
    std::vector<int16_t> silenceBuf(silenceFrames * 2, 0);
    std::vector<int16_t> outBuf;

    while (true) {
        UINT32 packetLength = 0;
        hr = captureClient->GetNextPacketSize(&packetLength);
        if (FAILED(hr)) break;

        if (packetLength == 0) {
            Sleep(20);
            hr = captureClient->GetNextPacketSize(&packetLength);
            if (FAILED(hr)) break;
            if (packetLength == 0) {
                if (!write_all(silenceBuf.data(), silenceBuf.size() * sizeof(int16_t))) break;
                continue;
            }
        }

        while (packetLength > 0) {
            BYTE* pData = nullptr;
            UINT32 numFrames = 0;
            DWORD flags = 0;
            hr = captureClient->GetBuffer(&pData, &numFrames, &flags, nullptr, nullptr);
            if (FAILED(hr)) goto done;

            outBuf.resize((size_t)numFrames * 2);
            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) || !pData) {
                std::fill(outBuf.begin(), outBuf.end(), 0);
            } else if (isFloat && activeFmt->wBitsPerSample == 32) {
                const float* f = reinterpret_cast<const float*>(pData);
                for (UINT32 i = 0; i < numFrames; ++i) {
                    float l = f[i * inChannels];
                    float r = inChannels > 1 ? f[i * inChannels + 1] : l;
                    outBuf[i * 2] = float_to_s16(l);
                    outBuf[i * 2 + 1] = float_to_s16(r);
                }
            } else if (activeFmt->wBitsPerSample == 16) {
                const int16_t* s = reinterpret_cast<const int16_t*>(pData);
                for (UINT32 i = 0; i < numFrames; ++i) {
                    int16_t l = s[i * inChannels];
                    int16_t r = inChannels > 1 ? s[i * inChannels + 1] : l;
                    outBuf[i * 2] = l;
                    outBuf[i * 2 + 1] = r;
                }
            } else {
                std::fill(outBuf.begin(), outBuf.end(), 0);
            }

            captureClient->ReleaseBuffer(numFrames);
            if (!write_all(outBuf.data(), outBuf.size() * sizeof(int16_t))) goto done;

            hr = captureClient->GetNextPacketSize(&packetLength);
            if (FAILED(hr)) goto done;
        }
    }

done:
    audioClient->Stop();
    if (pwfx) CoTaskMemFree(pwfx);
    if (captureClient) captureClient->Release();
    if (audioClient) audioClient->Release();
    if (device) device->Release();
    if (enumerator) enumerator->Release();
    CoUninitialize();
    return 0;
}

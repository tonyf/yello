#include "protocol.h"
#include "pf.h"
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <memory>
#include <thread>
#include <chrono>
#include <vector>
#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <fcntl.h>
#include <io.h>
#else
#include <unistd.h>
#endif

namespace {
using context = std::unique_ptr<pf_ctx, decltype(&pf_free)>;

// The CLI can be killed without running its finally block. Bind this helper to
// its owner before loading weights so cancellation cannot leave inference running.
void watch_parent(unsigned long parent_pid) {
#ifdef _WIN32
    HANDLE parent = OpenProcess(SYNCHRONIZE, FALSE, static_cast<DWORD>(parent_pid));
    if (!parent) throw std::runtime_error("parent unavailable");
    std::thread([parent] {
        WaitForSingleObject(parent, INFINITE);
        CloseHandle(parent);
        std::_Exit(0);
    }).detach();
#else
    if (static_cast<unsigned long>(getppid()) != parent_pid)
        throw std::runtime_error("parent unavailable");
    std::thread([parent_pid] {
        while (static_cast<unsigned long>(getppid()) == parent_pid)
            std::this_thread::sleep_for(std::chrono::milliseconds(100));
        std::_Exit(0);
    }).detach();
#endif
}

void classify(pf_ctx * ctx, const std::string & text, float threshold) {
    pf_entity * raw = nullptr;
    size_t count = 0;
    if (pf_classify(ctx, text.data(), text.size(), threshold, &raw, &count) != 0)
        throw std::runtime_error("classification failed");
    const auto release = [count](pf_entity * entities) { pf_entities_free(entities, count); };
    std::unique_ptr<pf_entity, decltype(release)> entities(raw, release);
    std::cout << "{\"protocol\":1,\"spans\":[";
    for (size_t i = 0; i < count; ++i) {
        const auto & entity = raw[i];
        if (!std::isfinite(entity.score) || !entity.label)
            throw std::runtime_error("invalid result");
        if (i) std::cout.put(',');
        std::cout << "{\"start\":" << entity.start << ",\"end\":" << entity.end
                  << ",\"score\":" << entity.score << ",\"label\":";
        privacy::json_string(std::cout, entity.label);
        std::cout.put('}');
    }
    std::cout << "]}\n" << std::flush;
    if (!std::cout) throw std::runtime_error("output closed");
}
} // namespace

int run(int argc, char ** argv) {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::cout << "yello-privacy 1 " << PF_REVISION << '\n';
        return 0;
    }
    if (argc != 5) {
        std::cerr << "usage: yello-privacy MODEL THRESHOLD THREADS PARENT_PID\n";
        return 2;
    }
    char * threshold_end = nullptr;
    const float threshold = std::strtof(argv[2], &threshold_end);
    char * threads_end = nullptr;
    const long threads = std::strtol(argv[3], &threads_end, 10);
    char * parent_end = nullptr;
    const unsigned long parent_pid = std::strtoul(argv[4], &parent_end, 10);
    if (!*argv[2] || *threshold_end || !std::isfinite(threshold) || threshold < 0 || threshold > 1 ||
        !*argv[3] || *threads_end || threads < 1 || threads > 256 ||
        !*argv[4] || *parent_end || !parent_pid || parent_pid > 0x7fffffffUL) return 2;
    try {
        watch_parent(parent_pid);
        context ctx(pf_load(argv[1], "cpu", static_cast<int>(threads)), pf_free);
        if (!ctx || pf_last_error(ctx.get())) throw std::runtime_error("model load failed");
        std::cout << "{\"protocol\":1,\"ready\":true}\n" << std::flush;
        std::string text;
        while (privacy::read_request(std::cin, text)) classify(ctx.get(), text, threshold);
        return 0;
    } catch (...) {
        // Never echo input, model metadata, paths, or upstream exception text.
        std::cerr << "Local privacy inference failed.\n";
        return 1;
    }
}

#ifdef _WIN32
int wmain(int argc, wchar_t ** wide_argv) {
    // ggml_fopen expects UTF-8 and uses _wfopen internally on Windows. The CRT's
    // narrow main would already have lost characters outside the ANSI code page.
    try {
        std::vector<std::string> arguments;
        for (int i = 0; i < argc; ++i) {
            const int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS,
                wide_argv[i], -1, nullptr, 0, nullptr, nullptr);
            if (!size) throw std::runtime_error("invalid argument");
            std::string value(size, '\0');
            if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS,
                wide_argv[i], -1, value.data(), size, nullptr, nullptr))
                throw std::runtime_error("invalid argument");
            value.resize(size - 1);
            arguments.push_back(std::move(value));
        }
        std::vector<char *> argv;
        for (auto & argument : arguments) argv.push_back(argument.data());
        return run(argc, argv.data());
    } catch (...) {
        std::cerr << "Invalid privacy runtime arguments.\n";
        return 2;
    }
}
#else
int main(int argc, char ** argv) { return run(argc, argv); }
#endif

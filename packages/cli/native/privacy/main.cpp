#include "protocol.h"
#include "pf.h"
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <memory>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

namespace {
using context = std::unique_ptr<pf_ctx, decltype(&pf_free)>;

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

int main(int argc, char ** argv) {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    if (argc == 2 && std::strcmp(argv[1], "--version") == 0) {
        std::cout << "yello-privacy 1 " << PF_REVISION << '\n';
        return 0;
    }
    if (argc != 4) {
        std::cerr << "usage: yello-privacy MODEL THRESHOLD THREADS\n";
        return 2;
    }
    char * threshold_end = nullptr;
    const float threshold = std::strtof(argv[2], &threshold_end);
    char * threads_end = nullptr;
    const long threads = std::strtol(argv[3], &threads_end, 10);
    if (!*argv[2] || *threshold_end || !std::isfinite(threshold) || threshold < 0 || threshold > 1 ||
        !*argv[3] || *threads_end || threads < 1 || threads > 256) return 2;
    try {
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

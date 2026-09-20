#include "protocol.h"
#include <sstream>

int main() {
    const std::string text("\xc3\xa9\n\0x\n", 6);
    std::string frame(4, '\0');
    frame[0] = static_cast<char>(text.size());
    std::istringstream input(frame + text + std::string(4, '\0'));
    std::string actual;
    if (!privacy::read_request(input, actual) || actual != text) return 1;
    if (!privacy::read_request(input, actual) || !actual.empty()) return 2;
    if (privacy::read_request(input, actual)) return 3;
    std::ostringstream escaped;
    privacy::json_string(escaped, "quote\"slash\\\n\t\xc3\xa9");
    if (escaped.str() != "\"quote\\\"slash\\\\\\u000a\\u0009\xc3\xa9\"") return 4;
    for (const auto & broken : {frame, frame.substr(0, 2), std::string("\xff\xff\xff\x7f", 4)}) {
        std::istringstream truncated(broken);
        try { privacy::read_request(truncated, actual); return 5; }
        catch (const std::runtime_error &) {}
    }
    return 0;
}

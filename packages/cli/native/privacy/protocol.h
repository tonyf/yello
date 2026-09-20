#pragma once
#include <cstdint>
#include <istream>
#include <ostream>
#include <stdexcept>
#include <string>

namespace privacy {
constexpr uint32_t max_input_bytes = 1024 * 1024;

// Length framing preserves embedded newlines, NULs, and final whitespace.
inline bool read_request(std::istream & input, std::string & text) {
    unsigned char header[4];
    input.read(reinterpret_cast<char *>(header), sizeof(header));
    if (input.gcount() == 0 && input.eof()) return false;
    if (input.gcount() != sizeof(header)) throw std::runtime_error("incomplete request");
    uint32_t length = uint32_t(header[0]) | (uint32_t(header[1]) << 8) |
                      (uint32_t(header[2]) << 16) | (uint32_t(header[3]) << 24);
    if (length > max_input_bytes) throw std::runtime_error("request too large");
    text.resize(length);
    input.read(text.data(), length);
    if (input.gcount() != length) throw std::runtime_error("incomplete request");
    return true;
}

inline void json_string(std::ostream & out, const char * value) {
    constexpr char hex[] = "0123456789abcdef";
    out.put('"');
    for (const unsigned char * p = reinterpret_cast<const unsigned char *>(value); *p; ++p) {
        if (*p == '"' || *p == '\\') { out.put('\\'); out.put(*p); }
        else if (*p < 0x20) { out << "\\u00" << hex[*p >> 4] << hex[*p & 15]; }
        else out.put(*p);
    }
    out.put('"');
}
} // namespace privacy

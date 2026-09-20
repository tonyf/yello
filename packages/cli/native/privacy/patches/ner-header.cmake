# At the pinned revision ner.h uses int32_t without including its defining
# header. GCC 14 / musl exposes this missing transitive include. Keep the fix
# confined to the header that owns the declarations; safe to apply repeatedly.
set(path "${SOURCE_DIR}/src/ner.h")
file(READ "${path}" content)
if(NOT content MATCHES "#include <cstdint>")
    if(NOT content MATCHES "#include <vector>")
        message(FATAL_ERROR "The privacy-filter ner.h portability patch needs review")
    endif()
    string(REPLACE "#include <vector>" "#include <cstdint>\n#include <vector>" content "${content}")
    file(WRITE "${path}" "${content}")
endif()

cmake_minimum_required(VERSION 3.21)
# Match a documented portable floor rather than the developer's current SDK.
if(CMAKE_HOST_APPLE AND NOT CMAKE_OSX_DEPLOYMENT_TARGET)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "13.0" CACHE STRING "Minimum macOS version" FORCE)
endif()
project(yello-privacy LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

# No optional GPU/system runtimes and no instructions selected from the build
# machine. Keep the helper deployable on every machine in its release target.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_BACKEND_DL OFF CACHE BOOL "" FORCE)
set(GGML_CPU_ALL_VARIANTS OFF CACHE BOOL "" FORCE)
set(GGML_METAL OFF CACHE BOOL "" FORCE)
set(GGML_ACCELERATE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_BLAS OFF CACHE BOOL "" FORCE)
foreach(feature AVX AVX2 AVX_VNNI AVX512 AVX512_VBMI AVX512_VNNI AVX512_BF16 FMA F16C BMI2)
    set(GGML_${feature} OFF CACHE BOOL "" FORCE)
endforeach()
set(PF_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(PF_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(PF_VULKAN OFF CACHE BOOL "" FORCE)
set(PF_CUDA OFF CACHE BOOL "" FORCE)

include(FetchContent)
# This commit pins ggml through its gitlink as well.
set(PRIVACY_FILTER_REVISION "735a6c28607ee82afc3a670383f41b55266a3b9a")
FetchContent_Declare(privacy_filter
    GIT_REPOSITORY https://github.com/localai-org/privacy-filter.cpp.git
    GIT_TAG ${PRIVACY_FILTER_REVISION}
    GIT_SUBMODULES ggml
    GIT_SUBMODULES_RECURSE TRUE
    PATCH_COMMAND ${CMAKE_COMMAND} -DSOURCE_DIR=<SOURCE_DIR>
        -P ${CMAKE_CURRENT_SOURCE_DIR}/patches/ner-header.cmake)
FetchContent_MakeAvailable(privacy_filter)

# Upstream's pf target uses GCC warning flags unconditionally. MSVC parses
# -Wextra as an invalid /W level; use the corresponding native warning level.
if(MSVC)
    get_target_property(pf_options pf COMPILE_OPTIONS)
    list(REMOVE_ITEM pf_options -Wall -Wextra)
    set_property(TARGET pf PROPERTY COMPILE_OPTIONS ${pf_options})
    target_compile_options(pf PRIVATE /W4)
    # model.cpp uses M_PI, which the Windows CRT exposes under this opt-in.
    target_compile_definitions(pf PRIVATE _USE_MATH_DEFINES)
endif()

add_executable(yello-privacy main.cpp)
find_package(Threads REQUIRED)
target_link_libraries(yello-privacy PRIVATE pf Threads::Threads)
target_compile_definitions(yello-privacy PRIVATE PF_REVISION="${PRIVACY_FILTER_REVISION}")
if(MINGW OR (UNIX AND NOT APPLE))
    target_link_options(yello-privacy PRIVATE -static-libgcc -static-libstdc++)
endif()
install(TARGETS yello-privacy RUNTIME DESTINATION . COMPONENT privacy)
install(FILES ${privacy_filter_SOURCE_DIR}/LICENSE DESTINATION licenses RENAME privacy-filter-MIT.txt COMPONENT privacy)
install(FILES ${privacy_filter_SOURCE_DIR}/ggml/LICENSE DESTINATION licenses RENAME ggml-MIT.txt COMPONENT privacy)
install(FILES NOTICE.txt DESTINATION licenses COMPONENT privacy)
install(FILES ../../LICENSE DESTINATION licenses RENAME Yello-Apache-2.0.txt COMPONENT privacy)

enable_testing()
add_executable(privacy-protocol-test protocol-test.cpp)
add_test(NAME privacy-protocol COMMAND privacy-protocol-test)

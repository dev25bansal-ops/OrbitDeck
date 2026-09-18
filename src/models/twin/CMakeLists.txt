cmake_minimum_required(VERSION 3.16)
project(orbitdeck_twin VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

# I5: Compiled twin fallback — builds when MATLAB Production Server not available
# Target: liborbitdeck_twin.so (Linux) / orbitdeck_twin.dll (Windows)

# W29-4/TWN-4: static-link escape hatch — consumers that compile the model TU
# directly (no DLL) can define ORBITDECK_TWIN_STATIC to skip
# dllexport/dllimport on Windows. Default OFF keeps the documented
# ORBITDECK_TWIN_EXPORTS / dllimport behavior.
option(ORBITDECK_TWIN_STATIC "Disable DLL import/export (static linking)" OFF)

add_library(orbitdeck_twin SHARED orbitdeck_twin_model.cpp)

target_include_directories(orbitdeck_twin PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})

if(ORBITDECK_TWIN_STATIC)
  target_compile_definitions(orbitdeck_twin PUBLIC ORBITDECK_TWIN_STATIC)
else()
  # TWN-4: export the extern "C" facade + C++ class for Node gRPC / Python ctypes binding
  target_compile_definitions(orbitdeck_twin PRIVATE ORBITDECK_TWIN_EXPORTS)
endif()

# Warnings
if(MSVC)
  target_compile_options(orbitdeck_twin PRIVATE /W4)
else()
  target_compile_options(orbitdeck_twin PRIVATE -Wall -Wextra -Wpedantic -O2)
endif()

# TWN-1/W29-4: test harness. verify_twin includes the public header
# (orbitdeck_twin_model.h) ONLY and links this shared library — the old
# '#include "orbitdeck_twin_model.cpp"' duplicated every definition into the
# test TU and collided with the shared-lib link below.
option(ORBITDECK_BUILD_TESTS "Build validation harness" ON)
if(ORBITDECK_BUILD_TESTS)
  add_executable(verify_twin verify_twin.cpp)
  target_link_libraries(verify_twin PRIVATE orbitdeck_twin)

  # TWN-4: register the harness with CTest (non-zero exit code fails the test)
  enable_testing()
  add_test(NAME verify_twin COMMAND verify_twin)
endif()

install(TARGETS orbitdeck_twin
  LIBRARY DESTINATION lib
  ARCHIVE DESTINATION lib
  RUNTIME DESTINATION bin
)

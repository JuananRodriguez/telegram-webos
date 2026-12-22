cmake_minimum_required(VERSION 3.15)
project(tdbridge CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(TD_INSTALL_SHARED_LIBRARIES OFF CACHE BOOL "" FORCE)
set(TD_INSTALL_STATIC_LIBRARIES ON CACHE BOOL "" FORCE)
set(TD_ENABLE_PCH OFF CACHE BOOL "" FORCE)
set(TD_ENABLE_LTO OFF CACHE BOOL "" FORCE)

add_subdirectory(td-src td-build-bridge EXCLUDE_FROM_ALL)

add_executable(tdbridge bridge.cpp)
target_include_directories(tdbridge PRIVATE td-src)
target_link_libraries(tdbridge PRIVATE tdjson_static)
set_target_properties(tdbridge PROPERTIES LINK_FLAGS "-static")

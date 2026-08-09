cmake_minimum_required(VERSION 3.15)
project(aize_ize_calculator LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
add_executable(aize_ize_calculator main.cpp)
target_include_directories(aize_ize_calculator PRIVATE ../toolkit_bridge/third_party)
target_compile_options(aize_ize_calculator PRIVATE /utf-8 /W4 /EHsc)
set_target_properties(aize_ize_calculator PROPERTIES
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/../bin"
  RUNTIME_OUTPUT_DIRECTORY_DEBUG "${CMAKE_CURRENT_SOURCE_DIR}/../bin"
  RUNTIME_OUTPUT_DIRECTORY_RELEASE "${CMAKE_CURRENT_SOURCE_DIR}/../bin")

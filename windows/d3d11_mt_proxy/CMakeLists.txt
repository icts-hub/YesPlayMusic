cmake_minimum_required(VERSION 3.14)

enable_language(ASM_MASM)

add_library(ypm_d3d11_mt_proxy SHARED
  "d3d11_wrapper.cpp"
  "d3d11_thunks_masm.asm"
  "d3d11.def"
)

set_target_properties(ypm_d3d11_mt_proxy PROPERTIES
  OUTPUT_NAME "d3d11"
  PREFIX ""
  MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>"
)

target_compile_features(ypm_d3d11_mt_proxy PRIVATE cxx_std_17)
target_compile_options(ypm_d3d11_mt_proxy PRIVATE
  $<$<COMPILE_LANGUAGE:CXX>:/W4 /WX /wd4100 /EHsc>
)
target_link_libraries(ypm_d3d11_mt_proxy PRIVATE "kernel32.lib")

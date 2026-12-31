CXX ?= clang++
WASM_CXX ?= /opt/homebrew/Cellar/emscripten/6.0.2/libexec/llvm/bin/clang++
# 只用最基础的 WASM 指令，旧版浏览器和 WebView 也能运行
W = --target=wasm32-unknown-unknown -mcpu=mvp -std=c++20 -fno-exceptions -fno-rtti -DLV_WASM -Oz -ffast-math -fno-builtin-memset -nostdlib -Wl,--no-entry -Wl,--gc-sections -Wl,--strip-all -fuse-ld=lld

all: lvdou-cli web/lvdou.wasm
lvdou-cli: src/lvdou.cpp
	$(CXX) -std=c++20 -O2 -fno-exceptions -fno-rtti $< -o $@
web/lvdou.wasm: src/lvdou.cpp src/wasm_shim.h
	$(WASM_CXX) $(W) $< -o $@
clean:
	rm -f lvdou-cli web/lvdou.wasm
.PHONY: all clean

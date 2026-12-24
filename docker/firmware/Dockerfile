# ESP32-S3 only. Keep the same SDK and emulator in local runs and CI.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ENV IDF_PATH=/opt/esp/idf IDF_TOOLS_PATH=/opt/esp
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    bash bison build-essential ca-certificates ccache cmake curl flex git gperf \
    libglib2.0-0t64 libpixman-1-0 libsdl2-2.0-0 libslirp0 libusb-1.0-0 \
    ninja-build python3 python3-venv python-is-python3 unzip wget xz-utils zip \
    && rm -rf /var/lib/apt/lists/*

RUN git clone --quiet --depth 1 --branch v6.1.1 https://github.com/espressif/esp-idf.git "$IDF_PATH" \
    && cd "$IDF_PATH" && test "$(git rev-parse HEAD)" = 051e4c4eb20346e043cdd47bc388fde75ff8af63 \
    && git submodule update --init --recursive --depth 1 --jobs 4 \
        components/bootloader/subproject/components/micro-ecc/micro-ecc \
        components/heap/tlsf components/mbedtls/mbedtls components/lwip/lwip \
        components/esp_phy/lib components/esp_coex/lib components/esp_wifi/lib \
    && git config --system --add safe.directory "$IDF_PATH"
RUN apt-get update && apt-get install -y --no-install-recommends libgcrypt20 libncursesw6 libfdt1 libcapstone5 libssh-4 \
    && rm -rf /var/lib/apt/lists/*
RUN python "$IDF_PATH/tools/idf_tools.py" --non-interactive install qemu-xtensa \
    && rm -rf "$IDF_TOOLS_PATH/dist"
RUN python "$IDF_PATH/tools/idf_tools.py" --non-interactive install required --targets=esp32s3 \
    && rm -rf "$IDF_TOOLS_PATH/dist"
RUN python "$IDF_PATH/tools/idf_tools.py" --non-interactive install-python-env
ENV IDF_SKIP_CHECK_SUBMODULES=1 IDF_PYTHON_CHECK_CONSTRAINTS=no IDF_TARGET=esp32s3
WORKDIR /project
COPY entrypoint.sh /opt/esp/entrypoint.sh
# The monitor runs on the host side of the emulated UART.
COPY --from=node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 /usr/local/bin/node /usr/local/bin/node
ARG TARGETARCH
ENV PATH="/opt/rust/bin:/opt/tinygo/bin:/opt/go/bin:${PATH}" \
    GOROOT=/opt/go TINYGOROOT=/opt/tinygo GOTOOLCHAIN=local \
    CARGO_HOME=/opt/cargo
RUN --mount=type=bind,source=install-cores.sh,target=/tmp/install-cores.sh \
    bash /tmp/install-cores.sh "$TARGETARCH"
ENV CARGO_NET_OFFLINE=true GOPROXY=off
# Only compile the interpreter. No WASI or host filesystem bindings.
RUN curl -fsSL --retry 3 https://codeload.github.com/wasm3/wasm3/tar.gz/28ecb9af6d2040e474a70f7cb7f43666740141fb -o /tmp/wasm3.tar.gz \
    && echo '5ecbb8851bd9acb54a83be10f0536167cb0da13b007406578761672b0bd94b18  /tmp/wasm3.tar.gz' | sha256sum -c - \
    && mkdir /opt/wasm3 && tar xzf /tmp/wasm3.tar.gz --strip-components=1 -C /opt/wasm3 --wildcards '*/source/*' '*/LICENSE' \
    && rm /tmp/wasm3.tar.gz
ENV WASM3_ROOT=/opt/wasm3
# SQLite public-domain amalgamation. Keep source and headers out of app packages.
RUN curl -fsSL --retry 3 https://sqlite.org/2026/sqlite-amalgamation-3550000.zip -o /tmp/sqlite.zip \
    && echo 'c3408626159420e3096ff78825648787eb92e3e1250ecbae1ea096cfeb1fd782  /tmp/sqlite.zip' | sha256sum -c - \
    && unzip -jq /tmp/sqlite.zip '*/sqlite3.c' '*/sqlite3.h' -d /opt/sqlite && rm /tmp/sqlite.zip
ENV SQLITE_ROOT=/opt/sqlite
ENTRYPOINT ["/bin/bash", "/opt/esp/entrypoint.sh"]
CMD ["idf.py", "build"]

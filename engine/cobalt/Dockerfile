# Reproducible Linux build container for Cobalt Android TV (release pinned in `upstream.lock`) (`cobalt_apk`).
# Derived from upstream `cobalt/docker/linux/Dockerfile` at commit
# 2696eee848323a48fb4812923b61f63e7ed94409 without Google's internal gcloud/RBE layer.

ARG BASE_IMAGE_SHA=sha256:be15f84c44c4ee68b4f187128f0278df1b0f424c04fb5f08b098967d5b896388
FROM marketplace.gcr.io/google/debian12@${BASE_IMAGE_SHA}

ENV DEBIAN_FRONTEND=noninteractive \
    DEPOT_TOOLS_UPDATE=0 \
    DEPOT_TOOLS_REPORT_BUILD=0 \
    DEPOT_TOOLS_COLLECT_METRICS=0 \
    DEPOT_TOOLS_METRICS=0 \
    LANG=C.UTF-8

RUN apt-get update && apt-get install -y --no-install-recommends \
    bzip2 \
    ca-certificates \
    curl \
    file \
    fuse-overlayfs \
    gcc-multilib \
    git \
    gperf \
    jq \
    libasound2 \
    libdbus-1-3 \
    libgbm1 \
    libglib2.0-0 \
    libnss3 \
    libpango-1.0-0 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    libxtst6 \
    pkgconf \
    python3 \
    python3-dev \
    python3-pip \
    rsync \
    sccache \
    unzip \
    xz-utils \
    zstd \
    && rm -rf /var/lib/apt/lists/*

ARG BUILDER_UID=1000
ARG BUILDER_GID=1000
RUN groupadd --gid "${BUILDER_GID}" builder \
    && useradd --uid "${BUILDER_UID}" --gid "${BUILDER_GID}" --create-home --shell /bin/bash builder

USER builder
ENV PATH="/home/builder/.cargo/bin:${PATH}"
RUN curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location https://sh.rustup.rs \
    | sh -s -- -y --default-toolchain 1.100.1 --profile minimal --target aarch64-linux-android x86_64-unknown-linux-gnu
WORKDIR /workspace

# SPDX-License-Identifier: Apache-2.0
FROM ghcr.io/astral-sh/uv:0.13.15@sha256:9e1afff0fa28872489c48436636abdb8b81f1a7cb4ad2052e73cb28b834f0027 AS uv-tools

FROM mcr.microsoft.com/playwright/python:v1.66.0-noble@sha256:3bf4f79ee1a783259b966e0b6f5ec2275c50090afdcb08b12bb4cc03d53396d0 AS browser-development

ARG VERSION=0.0.0
ARG TASK_VERSION=3.54.0
ARG NODE_VERSION=24.24.0

LABEL org.opencontainers.image.title="browser-development" \
      org.opencontainers.image.description="Shared browser-development image with Python 3.12, Playwright browsers, uv, Task, and Node 24." \
      org.opencontainers.image.source="https://github.com/Living-Proof-Labs/.github" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="${VERSION}"

COPY --from=uv-tools /uv /uvx /usr/local/bin/

RUN --mount=type=secret,id=ca,required=false,mode=0444 set -eu; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64|arm64) ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    tmp_dir="$(mktemp -d)"; \
    trap 'rm -rf "$tmp_dir"' EXIT; \
    cd "$tmp_dir"; \
    curl --connect-timeout 15 --max-time 120 --retry 4 --retry-all-errors --retry-delay 5 \
      --proto '=https' --tlsv1.2 -fsSLO \
      "https://github.com/go-task/task/releases/download/v${TASK_VERSION}/task_linux_${arch}.tar.gz"; \
    curl --connect-timeout 15 --max-time 120 --retry 4 --retry-all-errors --retry-delay 5 \
      --proto '=https' --tlsv1.2 -fsSLO \
      "https://github.com/go-task/task/releases/download/v${TASK_VERSION}/task_checksums.txt"; \
    grep -Eq "^[0-9a-f]{64}  task_linux_${arch}\\.tar\\.gz$" task_checksums.txt; \
    grep -E "^[0-9a-f]{64}  task_linux_${arch}\\.tar\\.gz$" task_checksums.txt | sha256sum -c -; \
    tar -xzf "task_linux_${arch}.tar.gz" task; \
    install -m 0755 task /usr/local/bin/task

RUN --mount=type=secret,id=ca,required=false,mode=0444 set -eu; \
    if [ -s /run/secrets/ca ]; then export CURL_CA_BUNDLE=/run/secrets/ca; fi; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) node_arch=x64 ;; \
      arm64) node_arch=arm64 ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    tarball="node-v${NODE_VERSION}-linux-${node_arch}.tar.gz"; \
    tmp_dir="$(mktemp -d)"; \
    trap 'rm -rf "$tmp_dir"' EXIT; \
    cd "$tmp_dir"; \
    curl --connect-timeout 15 --max-time 120 --retry 4 --retry-all-errors --retry-delay 5 \
      --proto '=https' --tlsv1.2 -fsSLO \
      "https://nodejs.org/dist/v${NODE_VERSION}/${tarball}"; \
    curl --connect-timeout 15 --max-time 120 --retry 4 --retry-all-errors --retry-delay 5 \
      --proto '=https' --tlsv1.2 -fsSLO \
      "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"; \
    grep -Eq "^[0-9a-f]{64}  ${tarball}$" SHASUMS256.txt; \
    grep -E "^[0-9a-f]{64}  ${tarball}$" SHASUMS256.txt | sha256sum -c -; \
    tar -xzf "${tarball}" -C /usr/local --strip-components=1 --no-same-owner \
      --exclude='node-v*/README.md' --exclude='node-v*/LICENSE' --exclude='node-v*/CHANGELOG.md'; \
    chmod -R a+rX /usr/local/bin /usr/local/lib/node_modules

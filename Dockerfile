# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS browser
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY web ./web
RUN npm run build:web

FROM rust:1-slim-trixie AS backend
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY server ./server
RUN cargo build --release --locked --jobs 2

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl libgomp1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 65532 -g 65532 -m 0700 /data \
    && install -d /srv/stillcut/release /opt/whisper
WORKDIR /srv/stillcut
COPY --from=browser /build/web/dist ./web/dist
COPY --from=backend /build/target/release/stillcut /usr/local/bin/stillcut
USER 65532:65532
ENV STILLCUT_BIND=0.0.0.0:4123 STILLCUT_DATA=/data STILLCUT_ORIGIN=http://127.0.0.1:4123
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=5s \
    CMD curl -fsS -H "Host: ${STILLCUT_ORIGIN#*://}" http://127.0.0.1:4123/healthz || exit 1
ENTRYPOINT ["stillcut"]
CMD ["serve"]

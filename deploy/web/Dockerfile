# Build with: docker build -f deploy/web/Dockerfile -t yu-gi-oh-fight-web .
FROM python:3.13-slim-bookworm AS core
RUN apt-get update && apt-get install -y --no-install-recommends g++ ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY tools/web/build_core.py /build/build_core.py
RUN python /build/build_core.py --output /native/libocgcore.so --cache /build/cache

FROM mcr.microsoft.com/dotnet/sdk:8.0-bookworm-slim AS windbot
RUN apt-get update && apt-get install -y --no-install-recommends python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY shared/__init__.py shared/paths.py /src/shared/
COPY tools/web/build_windbot.py /src/tools/web/build_windbot.py
COPY tools/web/windbot-host /src/tools/web/windbot-host
COPY vendor/MDPro3-release-source/Assets-Scripts.tar.gz vendor/MDPro3-release-source/manifest.json /src/vendor/MDPro3-release-source/
RUN python3 -m tools.web.build_windbot --output /windbot --dotnet /usr/share/dotnet/dotnet

FROM mcr.microsoft.com/dotnet/runtime:8.0-bookworm-slim AS cpu-runtime

FROM python:3.13-slim-bookworm AS browser-audio
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
COPY tools/web/optimize_audio.py /build/optimize_audio.py
COPY clients/web/assets/mac-field-bgm.manifest.json /web/assets/mac-field-bgm.manifest.json
COPY clients/web/assets/mac-field-bgm /web/assets/mac-field-bgm
RUN python /build/optimize_audio.py --web-root /web

FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libicu72 libssl3 libgssapi-krb5-2 zlib1g \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --create-home fight \
    && mkdir -p /data /resources && chown fight:fight /data
WORKDIR /app
COPY services/game/requirements.txt /app/services/game/requirements.txt
RUN python -m pip install --no-cache-dir -r /app/services/game/requirements.txt
COPY --from=core /native /native
COPY --from=windbot /windbot /app/build/web-windbot
COPY --from=cpu-runtime /usr/share/dotnet /usr/share/dotnet
ENV DOTNET_ROOT=/usr/share/dotnet PATH="/usr/share/dotnet:${PATH}"
COPY services/game /app/services/game
COPY services/__init__.py /app/services/__init__.py
COPY shared/__init__.py shared/paths.py /app/shared/
COPY shared/rules /app/shared/rules
COPY clients/web /app/clients/web
COPY --from=browser-audio /web/assets/mac-field-bgm /app/clients/web/assets/mac-field-bgm
COPY shared/content/client-ui /app/shared/content/client-ui
COPY shared/content/deck-academy /app/shared/content/deck-academy
COPY shared/content/cpu-opponents /app/shared/content/cpu-opponents
COPY shared/content/ai /app/shared/content/ai
COPY deploy/web/config.container.json /app/deploy/web/config.container.json
COPY THIRD_PARTY_NOTICES.md COPYRIGHT.md /app/
USER fight
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/config', timeout=4)" || exit 1
CMD ["python", "-m", "services.game.server", "--config", "/app/deploy/web/config.container.json"]

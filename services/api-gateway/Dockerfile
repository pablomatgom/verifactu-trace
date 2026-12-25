# syntax=docker/dockerfile:1

# The unprivileged image runs as the user `nginx` (UID 101) and listens on a port above 1024, so
# the container needs no root and no extra capabilities.
FROM nginxinc/nginx-unprivileged:1.30-alpine

# The image loads every file of this folder; its own default.conf is replaced.
# The main configuration writes the logs as JSON.
COPY main.conf /etc/nginx/nginx.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf

# The entrypoint of the image prints its own lines of text; this silences them, so the logs of the
# container are JSON only.
ENV NGINX_ENTRYPOINT_QUIET_LOGS=1

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD ["wget", "--quiet", "--spider", "http://127.0.0.1:8080/health"]

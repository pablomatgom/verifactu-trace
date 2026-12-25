# syntax=docker/dockerfile:1

# The same unprivileged nginx as the gateway: it runs as the user `nginx` and listens above 1024.
FROM nginxinc/nginx-unprivileged:1.30-alpine

# The main configuration writes the logs as JSON.
COPY main.conf /etc/nginx/nginx.conf
COPY nginx.conf /etc/nginx/conf.d/default.conf
# The page replaces the default index.html of the image.
COPY public/ /usr/share/nginx/html/

# The entrypoint of the image prints its own lines of text; this silences them, so the logs of the
# container are JSON only.
ENV NGINX_ENTRYPOINT_QUIET_LOGS=1

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD ["wget", "--quiet", "--spider", "http://127.0.0.1:8080/health"]

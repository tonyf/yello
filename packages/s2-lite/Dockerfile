# Keep the native CLI in CI on this same version. The digest includes amd64 and arm64.
FROM busybox:1.37.0-musl@sha256:fc6dddc4c44b1bfe37f41cae8e67d1693828e8f42a91862816d7953e2c9d3f23 AS tools
FROM ghcr.io/s2-streamstore/s2:0.42.7@sha256:c7882190ddccacc98c6fae49803d2e692485aa31466f0e9378d51a592ad9b492

# The upstream runtime is distroless. Add a static shell for guarded startup and health checks.
COPY --from=tools /bin/busybox /bin/busybox
COPY packages/s2-lite/init.json /app/init-template.json
COPY --chmod=755 packages/s2-lite/start.sh /app/start.sh

ENV PORT=8080
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s --retries=12 \
	CMD ["/bin/busybox", "sh", "-c", "/bin/busybox wget -q -O /dev/null http://127.0.0.1:${PORT}/health"]
ENTRYPOINT ["/bin/busybox", "sh", "/app/start.sh"]

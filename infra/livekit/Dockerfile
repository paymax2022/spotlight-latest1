# LiveKit SFU image for Render (and any Docker runtime).
#
# Pin the same tag you tested; the repo's reference deployment pins it through
# LIVEKIT_IMAGE_TAG (infra/livekit/.env.example). Render's docker runtime reads
# the Dockerfile from the repository, so the tag lives here.
FROM livekit/livekit-server:v1.9.1

# Render variant of the server config:
#   * binds 0.0.0.0 (Render forwards public traffic to the port bound here)
#   * no Redis (single node; a multi-node deployment would point
#     redis.address at the private-network `spotlight-redis` instance)
#   * room.auto_create stays false — a room exists only because the backend
#     created it, so a join token can never conjure one
COPY livekit.render.yaml /etc/livekit.yaml

# Signalling (HTTP + WebSocket). Media would need 7881/tcp + 7882/udp, which
# Render does not expose publicly — see docs/runbooks/livekit.md.
EXPOSE 7880
EXPOSE 7881
EXPOSE 7882/udp

# LIVEKIT_KEYS ("<api key>: <api secret>") must arrive as an environment
# variable; the server refuses to start without a key set.
CMD ["--config", "/etc/livekit.yaml"]

---
title: "PUID/PGID Permissions Guide for FreeBSD Containers"
description: "Solve container permission issues on FreeBSD. Configure PUID and PGID environment variables to match your host user and avoid file ownership problems."
---

# Permissions (PUID/PGID)

Most daemonless application containers support running as a non-root user via `PUID` and `PGID` environment variables (exceptions include root-required network services like Caddy or AdGuard Home and base/language images).

## The Problem

By default, containers often run as root or a hardcoded user ID. When you mount a host directory into a container:

- Files created by the container are owned by root
- The container may not have access to files owned by your user
- Security implications of running as root

## How It Works

Images include a `bsd` user. At startup, an init script reads `PUID` and `PGID` and reconfigures the internal user to match those IDs.

When you set `PUID=1000` and `PGID=1000`:

1. The container configures the `bsd` user with UID 1000 and GID 1000
2. The application runs as this user (the init drops root with `dsu`)
3. Files are created with matching ownership

## Finding Your UID/GID

```bash
id $USER
# uid=1000(admin) gid=1000(admin) groups=1000(admin),0(wheel)
```

## Usage

### Podman CLI

```bash
podman run -d --name radarr \
  -e PUID=1000 \
  -e PGID=1000 \
  -v /data/config/radarr:/config \
  ghcr.io/daemonless/radarr:latest
```

### podman-compose

```yaml
services:
  radarr:
    image: ghcr.io/daemonless/radarr:latest
    environment:
      - PUID=1000
      - PGID=1000
    volumes:
      - /data/config/radarr:/config
```

## Automatic Directory Handling

The base image automatically ensures `/config` is owned by the specified PUID/PGID.

For **additional volumes** (like `/movies` or `/downloads`), the container will not recursively change permissions to avoid slow startup on large libraries. Ensure your host user has appropriate access before starting.

## Troubleshooting

### Permission Denied

If the container can't write to mounted volumes:

```bash
# Check current ownership
ls -la /data/config/radarr

# Fix ownership
chown -R 1000:1000 /data/config/radarr
```

### NFS Mounts

For NFS, ensure the UID/GID matches across systems. All daemonless containers default to `1000:1000` for consistent NFS access.

## Technical Details

- **Internal User:** Application runs as `bsd`, dropped to with `dsu bsd`
- **Default:** If no variables provided, defaults to `PUID=1000` and `PGID=1000`
- **Implementation:** Handled by `/daemonless/init.d/10-usermod` before the app starts
- **Running as another user:** With `podman run --user UID:GID` (or Kubernetes `runAsUser`) on `base-exec` images, there is no `PUID`/`PGID` remap; the app runs directly as that user, and `/config` must already be writable by it. This does not apply to `base-rcd` multi-service images, whose `/init` starts as root to launch `rcd` and drops privileges per service via `dsu`.

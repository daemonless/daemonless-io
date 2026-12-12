---
title: "PUID/PGID Permissions Guide for FreeBSD Containers"
description: "Solve container permission issues on FreeBSD. Configure PUID and PGID environment variables across Podman, AppJail, and fjord to match your host user."
---

# Permissions (PUID/PGID)

Most daemonless application containers run as a non-root user configured via `PUID` and `PGID` environment variables (exceptions include root-required network services like Caddy or AdGuard Home and base/language images). Because `PUID` and `PGID` are handled inside the image itself, they work identically under Podman, AppJail, fjord, and Bastille.

## The Problem

By default, containers often run as root or a hardcoded user ID. When you mount a host directory into a container:

- Files created by the container are owned by root
- The container may not have access to files owned by your host user
- Running workloads as root increases blast radius unnecessarily

## How It Works

Images include a `bsd` user. At startup, `/daemonless/init.d/10-usermod` reads `PUID` and `PGID` and reconfigures `bsd` to match those IDs before launching the application.

When you set `PUID=1000` and `PGID=1000`:

1. The container configures the `bsd` user with UID `1000` and GID `1000`
2. The init drops root via `dsu bsd` before starting the app
3. Files written to mounted volumes have matching host ownership

## Finding Your UID/GID

```bash
id $USER
# uid=1000(admin) gid=1000(admin) groups=1000(admin),0(wheel)
```

## Usage

=== ":podman-podman: Podman"

    **Podman CLI**

    ```bash
    podman run -d --name radarr \
      -e PUID=1000 \
      -e PGID=1000 \
      -v /containers/radarr:/config \
      ghcr.io/daemonless/radarr:latest
    ```

    **`compose.yaml`**

    ```yaml
    services:
      radarr:
        image: ghcr.io/daemonless/radarr:latest
        restart: always
        environment:
          - PUID=1000
          - PGID=1000
        volumes:
          - /containers/radarr:/config
    ```

=== ":appjail-appjail: AppJail"

    **`appjail oci run`**

    ```bash
    appjail oci run \
      -Pd -u root \
      -o fstab="/containers/radarr /config" \
      -e PUID=1000 \
      -e PGID=1000 \
      ghcr.io/daemonless/radarr:latest radarr
    ```

    **`appjail-director.yml`**

    ```yaml
    services:
      radarr:
        name: radarr
        oci:
          user: root
          environment:
            - PUID: 1000
            - PGID: 1000
        volumes:
          - config: /config
    volumes:
      config:
        device: '/containers/radarr'
    ```

    !!! note "Why `user: root` in AppJail?"
        AppJail passes `-u root` so `/init` can remap `bsd` to `PUID`/`PGID` and `chown /config`, then `/init` drops privileges to `bsd` via `dsu` before the application starts.

=== ":fjord-fjord: fjord"

    fjord pre-fills `PUID` and `PGID` (defaulting to `1000:1000`) and your saved library folder presets (`MOVIES_PATH`, `TV_PATH`, `DOWNLOADS_PATH`, etc.) in the **Install** wizard. Keep the same `PUID`/`PGID` across media and downloader apps (`radarr`, `sonarr`, `qbittorrent`, `sabnzbd`) so imports and hardlinks work without permission errors.

## Preparing Media & Download Folders

The base image automatically ensures `/config` is owned by the specified `PUID`/`PGID`.

For **additional volumes** (like `/movies`, `/tv`, or `/downloads`), the container intentionally does **not** recursively `chown` them on startup so large media libraries boot fast. Before deploying media or download apps, check who owns those host folders and align ownership with your `PUID`/`PGID`:

```bash
# Check numeric UID:GID ownership of your media/downloads folders
ls -nd /tank/media /tank/downloads

# Match ownership to PUID/PGID (e.g. 1000:1000), or set PUID/PGID to match your existing user
chown -R 1000:1000 /tank/media /tank/downloads
```

## Troubleshooting

### Permission Denied

If the container cannot write to a mounted volume:

```bash
# Check current ownership
ls -la /containers/radarr

# Fix ownership
chown -R 1000:1000 /containers/radarr
```

### NFS Mounts

For NFS, ensure the UID/GID matches across systems. All daemonless containers default to `1000:1000` for consistent NFS access.

??? info "Technical Details (Init, `dsu`, and `--user`)"
    - **Internal User:** Daemonless images include a `bsd` user; `/daemonless/init.d/10-usermod` remaps `bsd` to `PUID`/`PGID` at startup, then drops root with `dsu` (a lightweight privilege-drop helper, similar to `gosu`/`su-exec`).
    - **Default:** If `PUID`/`PGID` are omitted, the image defaults to `1000:1000`.
    - **Prefer `PUID`/`PGID` over `--user`:** On single-process `base-exec` images, `podman run --user UID:GID` (or Kubernetes `runAsUser`) skips the `PUID`/`PGID` remap and runs directly as that UID (so `/config` must already be writable by it). Multi-service `base-rcd` images (which run FreeBSD `rc.d` services) always start `/init` as root and drop privileges per service via `dsu`.

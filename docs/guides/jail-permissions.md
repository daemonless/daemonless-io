---
title: "Jail Permissions (allow.*) for FreeBSD Containers"
description: "Configure FreeBSD jail allow.* parameters (allow.mlock, allow.sysvipc, allow.raw_sockets) across Podman (ocijail 0.6.0+), AppJail, and fjord."
---

# Jail Permissions (`allow.*`)

FreeBSD jails use `allow.*` parameters to control privileged kernel operations. Some applications require specific jail permissions that are not part of the standard Linux-centric OCI specification:

| Parameter | Required By | Purpose |
|-----------|-------------|---------|
| `allow.mlock` | .NET apps (Radarr, Sonarr, Lidarr, Prowlarr, Jellyfin) | Memory locking for CoreCLR Garbage Collection |
| `allow.sysvipc` | PostgreSQL, Redis | Shared memory / Inter-process communication |
| `allow.raw_sockets` | Ping, SmokePing | ICMP raw sockets |
| `allow.chflags` | Tools modifying BSD file flags | Setting/clearing file flags |

See `jail(8)` for the full list of FreeBSD jail parameters.

## Configuring Jail Parameters

=== ":podman-podman: Podman"

    Starting with **`ocijail` 0.6.0+**, Podman maps OCI annotations prefixed with `org.freebsd.jail.` directly to FreeBSD jail parameters—no custom patching required. Note that Linux capability flags (`--cap-add` / `cap_add: [IPC_LOCK, NET_RAW]`) do **not** map to FreeBSD jail `allow.*` parameters—use `org.freebsd.jail.allow.*` annotations instead.

    Verify your installed `ocijail` version (ask `pkg`, as `ocijail --version` lags releases):

    ```bash
    pkg query %v ocijail
    ```

    **Podman CLI**

    ```bash
    # .NET apps (Radarr, Sonarr, etc.)
    podman run -d --name radarr \
      --annotation 'org.freebsd.jail.allow.mlock=true' \
      ghcr.io/daemonless/radarr:latest

    # PostgreSQL
    podman run -d --name postgres \
      --annotation 'org.freebsd.jail.allow.sysvipc=true' \
      ghcr.io/daemonless/postgres:18
    ```

    **`compose.yaml`**

    ```yaml
    services:
      radarr:
        image: ghcr.io/daemonless/radarr:latest
        annotations:
          org.freebsd.jail.allow.mlock: "true"
    ```

    | Annotation | Jail Parameter |
    |------------|----------------|
    | `org.freebsd.jail.allow.mlock=true` | `allow.mlock` |
    | `org.freebsd.jail.allow.raw_sockets=true` | `allow.raw_sockets` |
    | `org.freebsd.jail.allow.sysvipc=true` | `allow.sysvipc` |
    | `org.freebsd.jail.allow.chflags=true` | `allow.chflags` |

    **Verify**

    ```bash
    podman run -d --name test-jail \
      --annotation 'org.freebsd.jail.allow.mlock=true' \
      ghcr.io/daemonless/base-exec:15.1 sleep 86400

    podman exec test-jail sysctl security.jail.mlock_allowed
    # Or from the host:
    jls -j $(podman inspect --format '{{.Id}}' test-jail) allow.mlock
    ```

=== ":appjail-appjail: AppJail"

    AppJail applies `jail(8)` parameters through an `appjail-template(5)` file. Every Daemonless image page that needs `allow.*` parameters ships a ready-to-use `template.conf` inside its Director bundle.

    **`template.conf`**

    ```
    exec.start: "/bin/sh /etc/rc"
    exec.stop: "/bin/sh /etc/rc.shutdown jail"
    mount.devfs
    persist
    allow.mlock
    ```

    Reference the template from `appjail-director.yml` under `options:`:

    ```yaml
    services:
      radarr:
        name: radarr
        options:
          - template: !ENV '${PWD}/template.conf'
    ```

    Or pass it directly with `appjail oci run -o template=/path/to/template.conf`.

    !!! warning "Put boolean `allow.*` flags in `template.conf`, not `-o start=`"
        Passing boolean flags like `allow.mlock` or `allow.sysvipc` through `-o start=...` is silently ignored by AppJail. Always declare them inside `template.conf`.

    **Verify**

    ```bash
    jls -j radarr allow.mlock
    appjail-config get -j radarr allow.mlock
    ```

=== ":fjord-fjord: fjord"

    fjord reads each image's required `allow.*` parameters directly from the catalog manifest and applies them automatically—as `ocijail` annotations on Podman or via `template.conf` on AppJail. No manual configuration is required.

??? info "Legacy `ocijail` Patching (Obsolete)"
    Prior to `ocijail` 0.6.0, Podman users needed a custom patch (`build-ocijail.sh`) to pass `allow.*` parameters. If you are on an older package, upgrade `ocijail` from the official FreeBSD repository (`pkg upgrade ocijail`) instead of maintaining a custom build.

---
title: "Container Operations: Updates, Backups, and Maintenance"
description: "Day-to-day management of daemonless containers across Podman, AppJail, and fjord: update images, back up configs with ZFS snapshots, prune old layers, and inspect logs."
---

# Updates & Maintenance

Day-to-day management of your Daemonless containers: updating images, backing up persistent data, pruning unused layers, and reading logs.

## Updating Containers

Images on `ghcr.io/daemonless/*` follow the [Triple-Track Tagging System](tagging.md):

- `:latest` — Builds daily from upstream's latest stable release.
- `:pkg` — Builds from FreeBSD quarterly packages.
- `:pkg-latest` — Builds from FreeBSD latest packages.

Updates are **manual by default**—nothing updates behind your back unless you schedule it or trigger it from fjord.

=== ":podman-podman: Podman"

    **Podman Compose (Recommended)**

    ```bash
    podman-compose pull
    podman-compose up -d
    ```

    `podman-compose up -d` recreates a container only when its image changed.

    !!! warning "Verify the container actually recreated"
        `podman-compose up -d` can exit `0` after failing to recreate a container (leaving a `Created` orphan). Check `podman ps` to confirm `CREATED` is just now; if stuck, run `podman rm -f <name> && podman-compose up -d` (see [Troubleshooting](troubleshooting.md)).

    **Podman CLI**

    ```bash
    podman pull ghcr.io/daemonless/radarr:latest
    podman stop radarr
    podman rm radarr
    # Re-run your original `podman run` command — `/config` persists.
    ```

    **Scheduled Updates (Cron)**

    `podman auto-update` depends on systemd, which FreeBSD does not have. Schedule pulls in `/etc/crontab` instead:

    ```
    # m  h  dom mon dow who   command
    30   4  *   *   *   root  cd /containers/stacks/radarr && /usr/local/bin/podman-compose pull && /usr/local/bin/podman-compose up -d
    ```

    Keep `compose.yaml` in a separate stack directory (such as `/containers/stacks/radarr`) rather than inside `/containers/radarr`, which is mounted as `/config` and `chown`ed on startup.

=== ":appjail-appjail: AppJail"

    `appjail-director up` leaves a running jail alone unless its spec changed. To move a service to a newer image, stop and recursively destroy the jail (`-Rf`) and bring the project back up (`container: args:--pull` pulls the latest image as it rebuilds):

    ```bash
    appjail stop -- radarr
    appjail jail destroy -Rf radarr
    appjail-director up
    ```

    To tear down an entire multi-service Director stack cleanly:

    ```bash
    appjail-director down --destroy
    ```

    For sidecars in a multi-service bundle (such as PostgreSQL or Redis) that do not set `--pull`, pull the image first with `buildah`:

    ```bash
    buildah pull --policy always ghcr.io/daemonless/postgres:18
    ```

    !!! warning "Shared `buildah` store & stuck mounts"
        - Always stop a jail before destroying it, and avoid `podman rmi -f` on hosts running AppJail OCI jails (Podman and AppJail share `/var/db/containers/storage`, and force-removing an in-use layer can leave `dataset is busy` or `flags.incomplete` errors).
        - If `destroy -Rf` fails with `Device busy` on a mounted `nullfs` volume, unmount the stuck mount (`umount -f /usr/local/appjail/jails/<name>/jail/<target>`) and retry.

=== ":fjord-fjord: fjord"

    fjord checks for image updates, shows what will change before applying, updates the stack in one click (via web UI or CLI), verifies the app comes back healthy, and lets you roll back if anything breaks.

## Backups & Rollback

All persistent state lives in the host volumes you mount (typically `/containers/<app>` mounted at `/config`, or database paths like `/var/lib/postgresql/data` for PostgreSQL). Images can always be re-pulled, so backing up those host volumes is enough.

### ZFS Snapshots (Recommended)

Use **one ZFS child dataset per app** (see [ZFS Storage](zfs.md#2-persistent-application-data-containers)) so snapshots and rollbacks stay isolated to a single service:

```bash
# Snapshot before an upgrade
zfs snapshot zroot/containers/radarr@before-upgrade

# Roll back after stopping the container (-r destroys newer snapshots on this dataset)
zfs rollback -r zroot/containers/radarr@before-upgrade
```

!!! warning "Shared datasets"
    If multiple apps live as subdirectories in one shared `zroot/containers` dataset, do **not** run `zfs rollback` on the parent—it will revert every app in it. Copy the single app back from `/containers/.zfs/snapshot/<name>/<app>/` instead.

To roll back a bad image update, pin the previous tag or image digest (`ghcr.io/daemonless/<app>@sha256:...`) and restore your snapshot if the app migrated its database.

### Tar Archive Backup

Stop the container first so SQLite/database files are flushed cleanly, archive the directory, and start it again:

=== ":podman-podman: Podman"

    ```bash
    podman stop radarr
    tar -czvf radarr-backup-$(date +%F).tar.gz /containers/radarr
    podman start radarr
    ```

=== ":appjail-appjail: AppJail"

    ```bash
    appjail stop radarr
    tar -czvf radarr-backup-$(date +%F).tar.gz /containers/radarr
    appjail start radarr
    ```

=== ":fjord-fjord: fjord"

    Stop the stack from the fjord UI (or CLI), archive `/containers/<app>` (or snapshot your ZFS dataset), then start the stack again.

## Pruning Unused Images

Over time, old OCI layers accumulate on disk:

=== ":podman-podman: Podman"

    ```bash
    # Remove dangling images
    podman image prune

    # Remove all unused images (including untagged)
    podman image prune -a
    ```

=== ":appjail-appjail: AppJail"

    AppJail uses `buildah` under the hood to store OCI images:

    ```bash
    buildah images
    buildah rmi --prune
    ```

=== ":fjord-fjord: fjord"

    Use **System → Storage** in the fjord web UI to inspect image disk usage and prune unused images.

## Checking Logs

Everything a container prints (init setup and application output) goes to its stdout/stderr log. Apps that also write their own log files keep them under `/config` (for example `/containers/radarr/logs/`).

=== ":podman-podman: Podman"

    ```bash
    podman logs radarr
    podman logs --tail 100 -f radarr
    ```

=== ":appjail-appjail: AppJail"

    ```bash
    appjail logs list jails/radarr/container
    appjail logs tail jails/radarr/container/$(date +%F).log -f
    ```

=== ":fjord-fjord: fjord"

    Open the app or stack in the fjord web UI and select the **Logs** tab for live streaming logs.

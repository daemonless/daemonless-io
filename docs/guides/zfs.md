---
title: "ZFS Storage for FreeBSD Containers"
description: "Configure ZFS for FreeBSD containers across Podman, AppJail, and fjord. Separate engine storage from persistent /containers datasets for instant snapshots and easy rollbacks."
---

# ZFS Storage

ZFS is the recommended storage backend for FreeBSD containers, giving you copy-on-write layering, compression, data integrity checksums, and instant pre-upgrade snapshots.

| Feature | Benefit |
|---------|---------|
| Copy-on-write | Fast container creation and low disk usage |
| Snapshots | Instant backup and rollback before upgrades |
| Compression | Smaller storage footprint (`lz4` / `zstd`) |
| Checksums | End-to-end data integrity |

## Understanding Storage Separation

Always separate **engine storage** from **persistent application data**:

1. **Engine Storage:** Where your container runtime stores downloaded OCI layers, images, and ephemeral root filesystems (`/var/db/containers/storage` for Podman, `/usr/local/appjail` for AppJail). Never place personal configs or Compose files here.
2. **Persistent Application Data (`/containers`):** Where your application configs, databases, and stack definitions live. Back up and snapshot this dataset independently of the container engine.

## 1. Engine Storage

=== ":podman-podman: Podman"

    Create a dedicated dataset for Podman's graphroot (replace `zroot` with your pool name):

    ```bash
    zfs create zroot/podman-storage
    zfs set mountpoint=/var/db/containers/storage zroot/podman-storage
    ```

    Edit `/usr/local/etc/containers/storage.conf`:

    ```toml
    [storage]
    driver = "zfs"
    runroot = "/var/run/containers/storage"
    graphroot = "/var/db/containers/storage"

    [storage.options.zfs]
    mountopt = "nodev"
    ```

    Verify Podman is using ZFS:

    ```bash
    podman info | grep -A 5 "store"
    ```

    Expected output:

    ```
    graphDriverName: zfs
    graphRoot: /var/db/containers/storage
    graphStatus:
      Dataset: zroot/podman-storage
    ```

    !!! warning "Switching an existing `vfs` install to `zfs`"
        If Podman already initialized `/var/db/containers/storage` with `vfs`, stop all containers and run `podman system reset` before editing `storage.conf`. Host bind-mounted `/containers/*` directories are untouched.

=== ":appjail-appjail: AppJail"

    !!! warning "Enable ZFS Before First Use"
        Configure ZFS in `/usr/local/etc/appjail/appjail.conf` **before** creating your first AppJail jail or fetching images.

    Add ZFS settings to `/usr/local/etc/appjail/appjail.conf` (adjust `ZPOOL` to match your pool name):

    ```
    ENABLE_ZFS=1
    ZPOOL=zroot
    ZROOTFS=appjail
    ```

    AppJail will automatically create and manage datasets under `zroot/appjail` for jails, images, and caches. Verify with:

    ```bash
    zfs list -r zroot/appjail
    ```

    If `/usr/local/appjail` was already initialized on UFS before setting `ENABLE_ZFS=1`, back up any jails/configs and re-initialize AppJail's root directory after enabling ZFS. See [ZFS on AppJail Handbook](https://appjail.readthedocs.io/en/latest/ZFS/) for `ZOPTS` and dataset layout details.

=== ":fjord-fjord: fjord"

    During host setup, fjord detects your ZFS pool automatically and configures ZFS storage for your selected engine (Podman or AppJail), along with the persistent `/containers` data root.

## 2. Persistent Application Data (`/containers`)

Keep container configurations and persistent volumes on a separate ZFS dataset hierarchy. `/containers` is the standard Daemonless convention, though you can mount it anywhere.

Create **one child dataset per application** so each service can be snapshotted and rolled back independently:

```bash
# Parent dataset for persistent container data
zfs create -o mountpoint=/containers -o compression=lz4 -o atime=off zroot/containers

# One child dataset per app
zfs create zroot/containers/radarr
zfs create zroot/containers/tautulli

# Snapshot just the app you are upgrading
zfs snapshot zroot/containers/radarr@before-upgrade
```

If an upgrade migrates a database unexpectedly, stop the container, roll back that app's dataset, and start the previous image tag or digest:

```bash
# Roll back only radarr (use -r if newer snapshots exist on that dataset)
zfs rollback -r zroot/containers/radarr@before-upgrade
```

!!! warning "Never `zfs rollback` a shared multi-app dataset"
    `zfs rollback` reverts the **entire dataset** (and `-r` destroys any newer snapshots on it). If multiple apps share a single dataset as plain subdirectories, rolling it back wipes newer database and config writes across **every** app in that dataset. On a shared dataset, restore a single app by copying files out of `/containers/.zfs/snapshot/<name>/<app>/` instead.

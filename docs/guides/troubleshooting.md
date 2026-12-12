---
title: "Troubleshooting FreeBSD Containers"
description: "Fix common FreeBSD host, Podman, AppJail, pf, networking, storage, and jail issues when running Daemonless OCI containers."
---

# Troubleshooting

Practical fixes for the most common host, networking, storage, and runtime issues when running FreeBSD-native OCI containers.

!!! tip "Using fjord?"
    Check **Settings → Host Checks** in the fjord web UI first—it automatically detects `fdescfs`, `pf`, `ocijail`, CNI, and ZFS issues and shows the exact remediation command.

## Host-Level Issues (All Runtimes)

### `ifconfig_DEFAULT="DHCP"` Steals LAN Leases on Container Start

**Symptom:** Starting a container triggers `dhclient` on `epair*` interfaces, floods logs with DHCP requests, steals LAN leases, or breaks host routing.

**Cause:** Fresh FreeBSD VMs often ship with `ifconfig_DEFAULT="DHCP"` in `/etc/rc.conf`. Whenever a container creates a virtual `epair` NIC, `devd` matches `ifconfig_DEFAULT` and launches `dhclient` on it.

**Fix:** Replace `ifconfig_DEFAULT="DHCP"` with your actual NIC name (for example `vtnet0`, `em0`, or `ix0`):

```bash
ifconfig -l
sysrc -x ifconfig_DEFAULT
sysrc ifconfig_vtnet0="DHCP"
```

### `fdescfs` / `/dev/fd` Errors

**Symptom:** Container startup or scripts fail with `/dev/fd` missing, bad file descriptor errors, or shell process substitution failures.

**Cause:** `fdescfs` is not mounted on `/dev/fd` on the FreeBSD host.

**Fix:** Mount `fdescfs` immediately and persist it in `/etc/fstab`:

```bash
mount -t fdescfs fdesc /dev/fd
echo 'fdesc /dev/fd fdescfs rw 0 0' >> /etc/fstab
```

### .NET / CoreCLR Crashes (`Radarr`, `Sonarr`, `Jellyfin`, etc.)

**Symptom:** .NET applications crash immediately on startup with memory-locking, GC, or CoreCLR initialization errors.

**Cause:** .NET requires `allow.mlock` inside the jail, which is disabled by default.

**Fix:** Enable `allow.mlock` for your runtime—see [Jail Permissions (`allow.*`)](jail-permissions.md) for Podman (`org.freebsd.jail.allow.mlock=true` on `ocijail` 0.6.0+), AppJail (`template.conf`), and fjord (applied automatically).

### Permission Denied on Mounted Volumes or Hardware Transcoding

- **Config or media folder permission denied:** Ensure the host directory is owned by your container's `PUID`/`PGID` (default `1000:1000`)—see [Permissions: Permission Denied](permissions.md#permission-denied).
- **VAAPI hardware transcoding silently falls back to software:** On Podman, combining `devices: [/dev/dri/renderD128]` with devfs ruleset 4 resets the render node to `0600` (root-only). See [Hardware Transcoding (VAAPI)](hardware-transcoding.md).

---

## Runtime-Specific Issues

=== ":podman-podman: Podman"

    ### `localhost:<port>` Times Out on the Host

    **Symptom:** `curl http://localhost:8080` from the FreeBSD host hangs or times out, even though the container is reachable from other machines on the LAN.

    **Cause:** `pf` `rdr` rules inside `cni-rdr/*` do not hairpin host loopback (`lo0`) traffic, even with `net.pf.filter_local=1`.

    **Fix:** Test from another machine on your LAN (`http://<server-ip>:<port>`), or probe the container's CNI IP directly from the host:

    ```bash
    podman inspect -f '{{.NetworkSettings.IPAddress}}' <name>
    curl http://<container-ip>:<port>
    ```

    ### Container-to-Container DNS Fails After Installing `cni-dnsname`

    **Symptom:** Containers on the same Compose or custom Podman network cannot resolve each other by service name after `pkg install cni-dnsname`.

    **Cause:** Podman only wires `dnsname` into networks created **after** `cni-dnsname` is installed.

    **Fix:** Stop the stack, remove the old CNI network so Podman recreates it with `dnsname`, and bring the stack back up:

    ```bash
    podman-compose down
    podman network rm <network-name>
    podman-compose up -d
    ```

    ### Switching `storage.conf` from `vfs` to `zfs` Fails

    **Symptom:** Setting `driver = "zfs"` in `/usr/local/etc/containers/storage.conf` fails with a driver mismatch error.

    **Cause:** Podman initialized `/var/db/containers/storage` with `vfs` on first run and refuses to switch drivers on an existing graphroot.

    **Fix:** Stop all containers and reset Podman's cache before editing `storage.conf` (bind-mounted `/containers/*` data is untouched):

    ```bash
    podman stop -a
    podman system reset
    ```

    See [ZFS Storage](zfs.md) for the full `storage.conf` setup.

    ### Containers Don't Auto-Start After Reboot (`rc.d/podman`)

    **Symptom:** Containers work when started manually, but do not start on reboot even with `podman_enable="YES"`.

    **Cause:** `/usr/local/etc/rc.d/podman` only starts containers created with `--restart always` (`restart: always` in `compose.yaml`); `unless-stopped` is ignored.

    **Fix:** Use `restart: always` and ensure `sysrc podman_enable="YES"` is set. If you use the Podman API socket, restart `podman_service` after `pkg upgrade`:

    ```bash
    service podman_service restart
    ```

    ### `podman-compose up -d` Exits 0 Without Recreating or Leaves `Created` Orphans

    **Symptom:** `podman-compose up -d` exits `0` without starting a broken container, or `podman ps -a` shows a container stuck in `Created` state holding the name or port.

    **Fix:** Force-remove the stuck container and re-run `podman-compose up -d`:

    ```bash
    podman ps -a
    podman rm -f <name>
    podman-compose up -d
    ```

=== ":appjail-appjail: AppJail"

    ### `appjail-director up` Doesn't Update to a Newer Image

    **Symptom:** Running `appjail-director up` says the project is already running and does not pull the latest image.

    **Cause:** Director leaves running jails alone unless their spec changes.

    **Fix:** Stop and recursively destroy the jail (`-Rf`) before bringing the project up again (see [Updates & Maintenance](operations.md)):

    ```bash
    appjail stop -- <name>
    appjail jail destroy -Rf <name>
    appjail-director up
    ```

    If `destroy -Rf` fails with `Device busy` on a mounted `nullfs` volume, unmount the stuck mount (`umount -f /usr/local/appjail/jails/<name>/jail/<target>`) and retry.

    ### `host <jail-name>` Returns `NXDOMAIN`

    **Symptom:** A newly created jail on a Virtual Network does not resolve immediately via `dnsmasq` / `appjail-dns`.

    **Fix:** Ensure `dnsmasq` was restarted after the Virtual Network bridge was created, and restart `appjail-dns` to refresh `/var/tmp/appjail-hosts`:

    ```bash
    service appjail-dns restart
    host <jail-name>
    ```

    ### ZFS Datasets Not Created by AppJail

    **Symptom:** AppJail stores jails on UFS/plain directories instead of ZFS datasets.

    **Cause:** `ENABLE_ZFS=1` must be set in `/usr/local/etc/appjail/appjail.conf` **before** AppJail initializes its root directory. See [ZFS Storage](zfs.md).

    ### Inspecting Director Build & Start Logs

    When `appjail-director up` fails, check the last log directory reported by `appjail-director info` (under `$HOME/.director/logs/`):

    ```bash
    appjail-director info
    ```

=== ":fjord-fjord: fjord"

    fjord checks most host prerequisites (`pf`, `net.pf.filter_local`, `fdescfs`, CNI plugins, `ocijail`, and ZFS) automatically in **Settings → Host Checks**.

    - If a host check fails, expand it in the UI for the exact remediation command.
    - If a stack fails to start or rolls back after an update, check the **Logs** and **Events** tabs on the stack page.
    - After upgrading `podman` via `pkg upgrade`, restart the socket service (`service podman_service restart`) if fjord reports engine connection errors.

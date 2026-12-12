---
title: "Quick Start Guide: Deploy FreeBSD Containers in 5 Minutes"
description: "Get started with Daemonless OCI containers on FreeBSD using Podman, AppJail, fjord, or Bastille. Compare runtimes, configure your host, and deploy your first container."
---

# Quick Start

Daemonless images are standard OCI images—the same format used by Docker and Podman. Because they follow open standards, **you can run them with any OCI-compatible runtime on FreeBSD**, and switch runtimes later without changing images or data layouts.

!!! tip "Linked Runtime Tabs"
    Pick **Podman**, **AppJail**, or **fjord** once below—every guide and catalog image page on this site remembers your selection automatically. (**Bastille** appears here and on catalog image pages as an experimental option.)

## Choose Your Path

!!! tip "Want a Turnkey Web UI? Start with [fjord](https://fjord.daemonless.io)"
    **fjord** (`pkg install sysutils/fjord`) is not a separate container runtime—it is a web UI and CLI manager that runs on top of **Podman** or **AppJail**. It checks and configures your FreeBSD host (`pf`, networking, ZFS storage), installs apps and multi-service stacks from the App Store, assigns containers their own LAN IP on your bridge, and handles one-click updates with pre-flight diffs and ZFS rollbacks.

    Prefer managing containers by hand from the CLI? Pick a runtime below (**Podman** or **AppJail**). **[Sylve](https://sylve.io)** and **[FreeCORE](https://freecore.org)** also support running Daemonless OCI containers natively.

### Runtime Comparison: Podman vs AppJail vs Bastille

<div class="runtime-comparison-wrap" markdown>

| Feature | :podman-podman: **Podman** | :appjail-appjail: **AppJail** | :bastille-bastille: **Bastille** |
| :--- | :--- | :--- | :--- |
| **Daemonless Status** | **Supported** (CI-tested on every image) | **Supported** (CI-tested on every image) | **Experimental** (generated docs, not CI-tested) |
| **The Experience** | **Familiar.** Feels like Docker on Linux. | **Native.** FreeBSD jail orchestrator with OCI support. | **Familiar** to existing Bastille jail users. |
| **Primary Tool** | `podman` / `podman-compose` | `appjail` / `appjail-director` | `bastille` / `bastille up` (requires `buildah`) |
| **Configuration** | One `compose.yaml` per app or stack (+ optional `.env`). | `appjail-director.yml` + `Makejail` per app (generated per image). | Single `compose.yaml` (`bastille up`) or `bastille create` CLI. |
| **Networking** | CNI bridge (default), host mode, or VNET (`cni-epair`). | Native VNET, bridge, IP aliases, and Virtual Networks. | Shared host network (`inherit`) or VNET for OCI jails. |
| **Firewall (`pf`) Required?** | Only for NAT bridge with `-p`; not needed for host or `cni-epair` bridge. | Optional — only for Virtual Networks / NAT, not bridge-only or aliases. | Optional — not needed for `inherit` or bridge-attached VNET jails. |
| **Upgrades** | Manual (`pull` + recreate) or cron; one-click via [fjord](https://fjord.daemonless.io). | Manual (`stop`, `destroy -Rf`, `director up`); one-click via [fjord](https://fjord.daemonless.io). | Manual (pull updated image and recreate jail). |
| **Backups & Rollback** | Per-app ZFS dataset snapshots (`zroot/containers/<app>`). | Per-app ZFS dataset snapshots (`zroot/containers/<app>`). | Per-app ZFS dataset snapshots. |
| **Privileges** | Root on host (delegatable via `doas`) | Root on host (delegatable via `doas`) | Root on host (delegatable via `doas`) |

</div>

!!! info "Coexistence: Podman & AppJail Together"
    Podman and AppJail manage separate configurations and storage, and their naming conventions do not overlap. It is completely safe to run both on the same FreeBSD host.

## Before You Start (All Runtimes)

??? note "Coming from Linux / Docker?"
    A few FreeBSD differences worth knowing up front:

    - **Root or `doas` on the host:** Rootless jails are not available yet; manage containers as `root` or via `doas` (fresh FreeBSD installs do not ship `sudo`).
    - **Config locations:** Base OS configs live in `/etc/` (`rc.conf`, `pf.conf`); third-party package configs live in `/usr/local/etc/` (`containers/`, `appjail/`).
    - **No auto-NAT or `systemd`:** FreeBSD uses `pf` for NAT port forwarding (`-p`), `fdescfs` for `/dev/fd`, and `rc.d` (`sysrc`) instead of `systemd`.
    - **Fresh VM DHCP trap:** If `/etc/rc.conf` contains `ifconfig_DEFAULT="DHCP"`, replace it with your real NIC name first—otherwise `devd` launches `dhclient` on container interfaces. See [Troubleshooting](troubleshooting.md#ifconfig_defaultdhcp-steals-lan-leases-on-container-start).

??? note "Security Model: Host Root ≠ Container Root"
    Managing FreeBSD jails requires root on the host (or `doas`), because rootless jail creation is still an upstream FreeBSD work in progress. On FreeBSD, host privilege and workload privilege are two separate axes:

    1. **Host privilege is an admin requirement, not a workload property.** Creating jails requires root, the same way `jail(8)` has always worked.
    2. **Daemonless images drop privileges immediately.** `/init` starts as root only long enough to fix `/config` ownership, then `exec`s the app via `dsu bsd` as an unprivileged user (**UID:GID 1000:1000** by default, remappable via `PUID`/`PGID`).
    3. **Real FreeBSD jail boundary.** The isolation boundary is a native FreeBSD kernel jail, not a namespace approximation.

??? tip "Persistent Data Convention (`/containers`)"
    Daemonless examples use `/containers/<app>` for persistent application data (configs, databases, state), mounted into `/config` inside the container. **`/containers` is just a convention**—place persistent data anywhere on your host (ideally one ZFS child dataset per app—see [ZFS Storage](zfs.md)) and adjust the host side of the mount to match.

    Never store personal configs or Compose files inside a runtime's internal engine storage (`/var/db/containers` for Podman or `/usr/local/appjail` for AppJail).

## Host Setup & First Container

=== ":podman-podman: Podman"

    !!! warning "Configure ZFS Before Running Your First Container"
        If your host uses ZFS, set up Podman's ZFS storage driver in [ZFS Storage](zfs.md) **before** running `podman run`. Once Podman initializes `/var/db/containers/storage` with `vfs`, switching to ZFS requires `podman system reset`.

    ### 1. Install Packages

    ```bash
    pkg install podman-suite sysutils/podman-compose cni-dnsname
    ```

    !!! info "ocijail 0.6.0 or newer"
        .NET applications (Radarr, Sonarr) and PostgreSQL need jail parameters that `ocijail` sets from OCI annotations. Check the installed version with `pkg query %v ocijail` (`ocijail --version` lags: 0.6.1 prints 0.6.0).

    ??? note "Optional: Delegate Podman with `doas`"
        Install `doas` (`pkg install doas`) and allow your user or group to run `podman` and `podman-compose` in `/usr/local/etc/doas.conf`:

        ```
        permit nopass keepenv :wheel as root cmd podman
        permit nopass keepenv :wheel as root cmd podman-compose
        ```

    ### 2. Mount `fdescfs` & Enable Podman

    ```bash
    mount -t fdescfs fdesc /dev/fd
    echo 'fdesc /dev/fd fdescfs rw 0 0' >> /etc/fstab

    sysrc podman_enable=YES
    service podman start
    ```

    ### 3. Configure `pf` (Default NAT Bridge Mode Only)

    `pf` is only required for Podman's default CNI bridge mode with port forwarding (`-p`). If you plan to use `--network=host` or direct LAN bridges (`cni-epair`), you can skip this step and see [Networking & VLANs](networking.md).

    Find your external interface name first:

    ```bash
    route -n get default | awk '/interface:/{print $2}'
    ```

    Load `pf` from `/boot/loader.conf` (not `kld_list`, so `net.pf.filter_local=1` applies at boot) and add CNI anchors to `/etc/pf.conf` (replace `em0` with your interface):

    ```bash
    kldload pf
    echo 'pf_load="YES"' >> /boot/loader.conf
    sysctl net.pf.filter_local=1
    echo 'net.pf.filter_local=1' >> /etc/sysctl.conf
    ```

    ```
    ext_if="em0"

    # Podman container networking
    rdr-anchor "cni-rdr/*"
    nat-anchor "cni-rdr/*"
    table <cni-nat>
    nat on $ext_if inet from <cni-nat> to any -> ($ext_if)
    nat on $ext_if inet from 10.88.0.0/16 to any -> ($ext_if)
    ```

    ```bash
    sysrc pf_enable=YES
    service pf restart
    ```

    ### 4. Run Your First Container

    Create the host config directory first (FreeBSD Podman does not auto-create bind-mount paths) and start **Tautulli** with `--restart always` so `/usr/local/etc/rc.d/podman` starts it on reboot (`unless-stopped` is ignored on FreeBSD):

    ```bash
    mkdir -p /containers/tautulli
    podman run -d --name tautulli \
      --restart always \
      -p 8181:8181 \
      -e PUID=1000 -e PGID=1000 \
      -v /containers/tautulli:/config \
      ghcr.io/daemonless/tautulli:latest
    ```

    Or with **`compose.yaml`** (`podman-compose up -d`):

    ```yaml
    services:
      tautulli:
        image: ghcr.io/daemonless/tautulli:latest
        container_name: tautulli
        restart: always
        environment:
          - PUID=1000
          - PGID=1000
        volumes:
          - /containers/tautulli:/config
        ports:
          - 8181:8181
    ```

    Check status and logs:

    ```bash
    podman ps
    podman logs -f tautulli
    ```

    !!! warning "`localhost:8181` times out from the host itself"
        `pf` `rdr` rules in `cni-rdr/*` do not hairpin host loopback traffic. Open `http://<server-ip>:8181` from another machine on your LAN, or probe the container's CNI IP directly from the host (`podman inspect -f '{{.NetworkSettings.IPAddress}}' tautulli`).

    For **.NET apps** (Radarr, Sonarr, Jellyfin) or **PostgreSQL**, pass the required `allow.*` annotation (see [Jail Permissions](jail-permissions.md)):

    ```bash
    mkdir -p /containers/radarr
    podman run -d --name radarr \
      --restart always \
      -p 7878:7878 \
      --annotation 'org.freebsd.jail.allow.mlock=true' \
      -e PUID=1000 -e PGID=1000 \
      -v /containers/radarr:/config \
      ghcr.io/daemonless/radarr:latest
    ```

=== ":appjail-appjail: AppJail"

    !!! note "OCI-Focused Setup"
        This setup covers running OCI containers with AppJail and Director. For general FreeBSD jail management, see the [AppJail Handbook](https://appjail.readthedocs.io), `appjail-tutorial(7)`, and `director(1)`.

    !!! warning "Configure ZFS Before First Run"
        If you plan to use ZFS for AppJail, set `ENABLE_ZFS=1` in `/usr/local/etc/appjail/appjail.conf` before creating your first jail. See [ZFS Storage](zfs.md).

    ### 1. Install Packages

    ```bash
    pkg install -y appjail sysutils/py-director
    ```

    ??? note "Optional: Delegate AppJail & Director with `doas`"
        To run `appjail`, `appjail-config`, and `appjail-director` without switching to root, create an `appjail` group and add rules to `/usr/local/etc/doas.conf`:

        ```bash
        pw groupadd -n appjail
        pw groupmod -n appjail -m "$USER"
        ```

        ```
        permit nopass keepenv :appjail as root cmd appjail
        permit nopass keepenv :appjail as root cmd appjail-config
        permit nopass keepenv :appjail as root cmd appjail-director
        ```

        Note that `keepenv` keeps Director state under `$HOME/.director`—if you mix `doas`, root shells, and `cron`, run `appjail-director` consistently under the same `$HOME` (or as root). See [Trusted Users on AppJail Handbook](https://appjail.readthedocs.io/en/latest/trusted-users/).

    ### 2. Enable Networking & Boot Auto-Start

    Point `EXT_IF` to your external interface in `/usr/local/etc/appjail/appjail.conf` (check yours with `route -n get default | awk '/interface:/{print $2}'`):

    ```
    EXT_IF=em0
    ```

    Enable IP forwarding and add AppJail's `pf` anchors (only required for Virtual Networks / NAT; bridge-only and IP alias jails do not require `pf`—see [Networking & VLANs](networking.md)):

    ```bash
    sysrc gateway_enable="YES"
    sysctl net.inet.ip.forwarding=1
    sysrc pf_enable="YES"
    sysrc pflog_enable="YES"
    cat << "EOF" >> /etc/pf.conf
    nat-anchor "appjail-nat/jail/*"
    nat-anchor "appjail-nat/network/*"
    rdr-anchor "appjail-rdr/*"
    EOF
    service pf restart
    service pflog restart
    ```

    Enable AppJail at boot (jails with `boot` enabled start automatically on reboot):

    ```bash
    sysrc appjail_enable=YES
    ```

    ### 3. Run Your First Container (`appjail oci run`)

    ```bash
    mkdir -p /containers/tautulli
    appjail oci run \
      -Pd \
      -u root \
      -o overwrite=force \
      -o virtualnet=":<random> default" \
      -o nat \
      -o expose="8181:8181" \
      -o container="boot args:--pull" \
      -o fstab="/containers/tautulli /config" \
      -e PUID=1000 \
      -e PGID=1000 \
      ghcr.io/daemonless/tautulli:latest tautulli
    ```

    Enable boot auto-start for the jail and inspect status and logs:

    ```bash
    appjail jail boot on tautulli
    appjail jail list -j tautulli
    appjail logs tail jails/tautulli/container/$(date +%F).log -f
    ```

    Open `http://<server-ip>:8181` from another machine on your LAN (like Podman, `pf` `rdr` rules in `appjail-rdr/*` do not hairpin host `localhost` connections—probe the jail's `NETWORK_IP4` directly from the host).

    ### 4. Declarative Deployments with AppJail Director

    Every Daemonless image page generates a ready-to-download AppJail Director bundle (`appjail-director.yml`, `Makejail`, `.env`, and `template.conf` when jail parameters like `allow.mlock` are needed). Ensure `/containers/tautulli` exists (`mkdir -p /containers/tautulli`) if you skipped Step 3:

    **`appjail-director.yml`**

    ```yaml
    options:
      - virtualnet: ':<random> default'
      - nat:
    services:
      tautulli:
        name: tautulli
        options:
          - expose: '8181:8181'
          - container: 'args:--pull'
        oci:
          user: root
          environment:
            - PUID: 1000
            - PGID: 1000
        volumes:
          - config: /config
    volumes:
      config:
        device: '/containers/tautulli'
    ```

    **`Makejail`**

    ```
    ARG tag=latest

    OPTION overwrite=force
    OPTION container=boot
    OPTION from=ghcr.io/daemonless/tautulli:${tag}
    ```

    **`.env`**

    ```
    DIRECTOR_PROJECT=tautulli
    ```

    Bring the project up:

    ```bash
    appjail-director up
    appjail-director info
    ```

    For ZFS storage, `pf`-free VNET bridges, container DNS (`appjail-dns` + `dnsmasq`), and jail parameters (`template.conf`), see [ZFS Storage](zfs.md), [Networking & VLANs](networking.md), and [Jail Permissions](jail-permissions.md).

=== ":fjord-fjord: fjord"

    **[fjord](https://fjord.daemonless.io)** is the fastest way to run Daemonless images on FreeBSD. It inspects your host, configures `pf`, networking, and ZFS storage, and installs single apps or multi-service stacks on either **Podman** or **AppJail**.

    ### 1. Install and Enable fjord

    ```bash
    pkg install sysutils/fjord
    sysrc fjordd_enable=YES
    service fjordd start
    ```

    ### 2. Complete the Setup Wizard

    Open `http://<server-ip>:3567` in your browser. The built-in setup wizard:

    *   Verifies host prerequisites (`fdescfs`, `pf`, `ocijail`, CNI plugins, or AppJail).
    *   Detects your ZFS pool and configures container storage and `/containers`.
    *   Sets up bridge or LAN-bridged networking so containers can get their own LAN IP on your existing bridge.

    ### 3. Deploy Your First App

    1.  Open the **App Store** in the fjord web UI and search for **Tautulli** (or any image in the fleet).
    2.  Review the pre-filled paths, ports, and `PUID`/`PGID` values.
    3.  Click **Install**. fjord pulls the image, applies required jail parameters (`allow.mlock`, `allow.sysvipc`, etc.) automatically, and verifies the app comes up healthy.

    **Recommended next installs in fjord:**

    *   **[Reverse Proxy](../reverse-proxy/index.md)** — Automatic `*.home.lan` HTTPS names for every stack you deploy.
    *   **[Package Cache](../pkg-cache/index.md)** — Local `pkg`/`apt`/`dnf` cache to speed up host, jail, and VM updates.

    See the [fjord documentation](https://fjord.daemonless.io) for CLI usage, automated reverse-proxy hostnames, and one-click upgrades with rollback.

=== ":bastille-bastille: Bastille"

    !!! warning "Experimental Support"
        Bastille's OCI support is **experimental** in Daemonless. Each image page includes generated Bastille instructions, but we do not run automated CI tests against Bastille the way we do for Podman and AppJail.

    Bastille's OCI jail support and `bastille up` compose workflow are under active upstream development and may require a newer Bastille release than what is currently in FreeBSD quarterly ports. Both shared-host networking (`inherit`) and VNET are supported upstream for OCI jails.

    *   See the [Bastille OCI Jail documentation](https://bastille.readthedocs.io/en/master/chapters/jail-types.html#oci-jail) and [`bastille up` reference](https://bastille.readthedocs.io/en/master/chapters/subcommands/up.html) for host setup and networking options.
    *   If you want a fully CI-tested runtime today, use **Podman**, **AppJail**, or **fjord**.
    *   If Bastille is your runtime of choice, patches and feedback to improve our Bastille templates are very welcome.

---

## Next Steps

- [Available Images](../images/index.md) — Browse the full image catalog
- [Permissions (PUID/PGID)](permissions.md) — Map host file ownership cleanly
- [Jail Permissions (`allow.*`)](jail-permissions.md) — Configure `allow.mlock`, `allow.sysvipc`, and more
- [Networking & VLANs](networking.md) — Bridge, Virtual Networks, VNET, and container DNS
- [ZFS Storage](zfs.md) — Copy-on-write engine storage and per-app `/containers` snapshots
- [Updates & Maintenance](operations.md) — Upgrades, backups, pruning, and logs
- [Troubleshooting](troubleshooting.md) — Common FreeBSD host and runtime fixes

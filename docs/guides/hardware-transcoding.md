---
title: "Hardware Transcoding (VAAPI) on FreeBSD Containers"
description: "Enable Intel iGPU hardware video transcoding in FreeBSD containers across Podman, AppJail, and fjord: DRM driver setup, devfs rules for /dev/dri, and app config."
---

# Hardware Transcoding (VAAPI)

Intel iGPUs can transcode video in hardware on FreeBSD via VAAPI. Media images (Jellyfin, Emby, Immich) ship `ffmpeg` with VAAPI support and the Intel iHD media driver (`libva-intel-media-driver`), so the only work is on the host: load the GPU driver and expose the render node to the container.

Measured on an Intel N150 (Twin Lake): 1080p30 H.264 → HEVC at ~90 fps (3× realtime) using ~2% of the CPU time a software encode needs—where the same box cannot even software-encode 1080p30 HEVC in realtime.

## 1. Host: DRM Driver and Firmware

Install the DRM kernel module and the GPU firmware matching your Intel iGPU generation (below uses Alder Lake / Tiger Lake as examples—replace with your `gpu-firmware-intel-kmod-<gen>` or `gpu-firmware-intel-kmod`), then load it:

```bash
pkg install drm-latest-kmod gpu-firmware-intel-kmod-alderlake gpu-firmware-intel-kmod-tigerlake
kldload i915kms
```

!!! danger "Install firmware before loading the module"
    Loading `i915kms` without the matching GuC/HuC firmware packages present can panic the machine. Install the firmware first, and only add `i915kms` to `kld_list` in `/etc/rc.conf` once a manual load has proven stable.

Newer chips (e.g. Twin Lake / N150, PCI ID `0x46d4`) need `drm-latest-kmod`; `drm-66-kmod` does not recognize them. Verify the load with `ls /dev/dri/`—you should see `renderD128`.

## 2. Expose the Render Node

=== ":podman-podman: Podman"

    Normally you pass the device via `--device /dev/dri/renderD128` or `devices:` in `compose.yaml`, **but see the workaround below for current FreeBSD Podman**:

    !!! warning "Podman devfs bug — host workaround required"
        Current Podman on FreeBSD unhides the device node inside the container's devfs but not its parent `drm` directory, so the node stays unreachable. Until fixed upstream, use Option A or Option B below. `mode 0666` is required because daemonless images drop to the non-root `bsd` user, whereas Podman's own device rule creates the node root-only (`0600`).

    **Option A — extend devfs ruleset 4 (recommended for dedicated hosts)**

    !!! danger "Remove `devices:` from compose when using Option A"
        Do **not** combine ruleset 4 with `--device` or `devices:`. Podman applies its per-device rule *after* the mount ruleset and resets the node to root-only `0600`, silently breaking VAAPI for the non-root `bsd` user. With ruleset 4 updated below, drop `devices:` completely.

    Podman mounts every container's `/dev` with ruleset 4 (`devfsrules_jail`). Extending it survives container recreation and reboots:

    ```bash
    devfs rule -s 4 add path drm unhide
    devfs rule -s 4 add path dri unhide
    devfs rule -s 4 add path 'dri/*' unhide
    devfs rule -s 4 add path 'drm/*' unhide mode 0666
    ```

    Persist in `/etc/devfs.rules` (restate the defaults, because the rc loader clears a ruleset before re-adding it):

    ```
    [devfsrules_jail=4]
    add include $devfsrules_hide_all
    add include $devfsrules_unhide_basic
    add include $devfsrules_unhide_login
    add path fuse unhide
    add path zfs unhide
    add path drm unhide
    add path dri unhide
    add path 'dri/*' unhide
    add path 'drm/*' unhide mode 0666
    ```

    **Option B — per-start rule application (opt-in, for shared hosts)**

    Keeps GPU access scoped to containers that pass `--device /dev/dri/renderD128`, at the cost of re-running after every container recreation or reboot:

    ```bash
    ROOT=$(podman mount <container>)
    devfs -m "$ROOT/dev" rule apply path drm unhide
    devfs -m "$ROOT/dev" rule apply path 'drm/*' unhide mode 0666
    devfs -m "$ROOT/dev" rule apply path dri unhide
    devfs -m "$ROOT/dev" rule apply path 'dri/*' unhide
    podman unmount <container>
    ```

=== ":appjail-appjail: AppJail"

    **Option A — `appjail-director.yml` `device:` rules (recommended)**

    Use AppJail's per-jail `device:` options so they compose cleanly with AppJail's dynamic `appjail-devfs` ruleset (including DHCP `bpf` rules):

    ```yaml
    services:
      jellyfin:
        options:
          - device: 'path drm unhide'
          - device: "path 'drm/*' unhide mode 0666"
          - device: 'path dri unhide'
          - device: "path 'dri/*' unhide"
    ```

    **Option B — static `/etc/devfs.rules` ruleset (classic `jail.conf` or static-ruleset jails)**

    Add a dedicated ruleset to `/etc/devfs.rules` and run `service devfs restart`:

    ```
    [devfsrules_jails_gpu=61182]
    add include $devfsrules_hide_all
    add include $devfsrules_unhide_basic
    add include $devfsrules_unhide_login
    add path 'bpf*' unhide
    add path drm unhide
    add path dri unhide
    add path 'dri/*' unhide
    add path 'drm/*' unhide mode 0666
    ```

    Set `devfs_ruleset = 61182` in `jail.conf` (or `devfs_ruleset: 61182` in `template.conf` only when the jail does **not** use `device:` or `dhcp` dynamic `appjail-devfs` rules).

=== ":fjord-fjord: fjord"

    Configure the host DRM driver (Step 1) and the devfs rules for your chosen engine (Podman Option A or AppJail Option A above). Once `/dev/dri/renderD128` is exposed to the engine, media stacks deployed through fjord can enable VAAPI immediately.

## 3. Configure the Application

| App | Setting |
|-----|---------|
| Jellyfin | Dashboard → Playback → Transcoding → Hardware acceleration: **VAAPI**, device `/dev/dri/renderD128` |
| Immich | Administration → Settings → Video Transcoding → Hardware Acceleration: **VAAPI** |

Use **VAAPI**, not QSV—the QSV stack is Linux-only.

## 4. Verify

Run `vainfo` inside the container (on images that ship `libva-utils`):

=== ":podman-podman: Podman"

    ```bash
    podman exec <container> vainfo --display drm --device /dev/dri/renderD128
    ```

=== ":appjail-appjail: AppJail"

    ```bash
    appjail cmd jexec <jail> vainfo --display drm --device /dev/dri/renderD128
    ```

=== ":fjord-fjord: fjord"

    Open the container's **Console** in fjord (or run the Podman/AppJail command above) and execute:

    ```bash
    vainfo --display drm --device /dev/dri/renderD128
    ```

A working stack prints the iHD driver version and a list of `VAProfile…/VAEntrypoint…` lines; `VAEntrypointEncSliceLP` entries are the low-power hardware encoders. If `vainfo` fails to open the device, re-check the devfs rules and node permissions (`ls -la /dev/drm/` inside the container).

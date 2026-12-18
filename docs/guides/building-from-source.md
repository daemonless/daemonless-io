---
title: "Building from Source: Self-Host Daemonless Images Without Pulling Pre-Built Binaries"
description: "Audit and build Daemonless FreeBSD container images yourself from official FreeBSD Project base images and pkg.FreeBSD.org using dbuild, Podman, and Skopeo."
---

# Building from Source

Every Daemonless repository commits its rendered `Containerfile`, `Containerfile.pkg`, and `root/` scripts in plain text. While pre-built `ghcr.io/daemonless/*` images publish signed [SBOMs and Sigstore attestations](../sbom.md), you never have to trust our builds: you can audit the repositories and build the entire layer chain yourself straight from the **FreeBSD Project's official OCI runtime** and signed `pkg.FreeBSD.org` repositories.

## 1. How the Trust Chain Works

Every image in the catalog has a short parent chain (see [Image Architecture](../architecture.md) for any image's exact parent):

```mermaid
flowchart LR
    F["freebsd-runtime\n(FreeBSD Project)"] --> C["base-core"]
    C --> E["base-exec / base-rcd"]
    E --> I["optional intermediate\n(arr-base, nginx-base)"]
    I --> A["app image\n(traefik, radarr, postgres, ...)"]
```

- **`freebsd-runtime`**: Official OCI userland published by the FreeBSD Project (`download.freebsd.org` and `ghcr.io/freebsd/freebsd-runtime`).
- **`base-core`**: Configures `/etc/pkg/FreeBSD.conf` against official `pkg.FreeBSD.org` keys (`/usr/share/keys/pkgbase-15` and `/usr/share/keys/pkg`), verifies [`pkg-slim`](pkg-slim.md) by SHA-256, and creates the `bsd` (`1000:1000`) user.
- **`base-exec` / `base-rcd`**: Adds `/init` + [`dsu`](https://github.com/daemonless/dsu) (verified by SHA-256 and compiled inside the builder stage) or [`rcd(8)`](https://github.com/bapt/freebsd-rcd).
- **App image**: Installs the service from official FreeBSD packages (`:pkg` / `:pkg-latest`) or upstream release archives (`:latest`).

---

## 2. Prerequisites & Zero-GHCR Bootstrap

Install the container build suite on a FreeBSD 15+ host:

```bash
pkg install podman-suite sysutils/py-dbuild ocijail jq security/trivy git-lite
```

`podman-suite` provides **`podman`**, **`buildah`**, and **`skopeo`**. (If you only plan to build with plain `podman build`, `py-dbuild` and `trivy` are optional.)

### Optional: Load `freebsd-runtime` Directly from `download.freebsd.org`

By default, `base-core` starts `FROM ghcr.io/freebsd/freebsd-runtime:15.1`. If you prefer not to pull anything from GitHub Container Registry (`ghcr.io`) at all, download the official FreeBSD release OCI archive, verify its SHA-256 checksum, and load it directly into local storage with `skopeo`:

```bash
BASE_URL="https://download.freebsd.org/releases/OCI-IMAGES/15.1-RELEASE/amd64/Latest"
fetch "${BASE_URL}/FreeBSD-15.1-RELEASE-amd64-container-image-runtime.txz"
fetch "${BASE_URL}/CHECKSUM.SHA256"
grep "container-image-runtime.txz" CHECKSUM.SHA256 | sha256 -c

doas skopeo copy \
  oci-archive:FreeBSD-15.1-RELEASE-amd64-container-image-runtime.txz \
  containers-storage:ghcr.io/freebsd/freebsd-runtime:15.1
```

---

## 3. Build the Chain Locally

Clone only the repositories in your app's parent chain. The example below builds **Traefik** (`:pkg` track: `base-core` → `base-exec` → `traefik`) and audits the plain `Containerfile`s before running anything:

```bash
mkdir -p ~/daemonless-src && cd ~/daemonless-src
git clone https://github.com/daemonless/base-core.git
git clone https://github.com/daemonless/base-exec.git
git clone https://github.com/daemonless/traefik.git

# Inspect what will run before building
less base-core/Containerfile base-exec/Containerfile traefik/Containerfile.pkg
```

Choose either **`dbuild`** (stamps OCI version labels, runs integration tests, and embeds SBOMs) or plain **`podman build --pull=never`**:

=== "dbuild (Recommended)"

    `dbuild build` invokes `podman build` without `--pull`, so once a parent tag exists in local storage, downstream `FROM` lines resolve your local build without contacting `ghcr.io/daemonless`:

    ```bash
    # 1. Build base-core and tag locally for downstream FROM resolution
    cd ~/daemonless-src/base-core
    dbuild build --variant 15.1-pkg
    doas podman tag \
      ghcr.io/daemonless/base-core:build-15.1-pkg \
      ghcr.io/daemonless/base-core:15.1-pkg

    # 2. Build base-exec on top of your local base-core
    cd ~/daemonless-src/base-exec
    dbuild build --variant 15.1
    doas podman tag \
      ghcr.io/daemonless/base-exec:build-15.1 \
      ghcr.io/daemonless/base-exec:15.1

    # 3. Build, test, embed SBOM, and promote the app
    cd ~/daemonless-src/traefik
    dbuild build --variant pkg
    dbuild test --variant pkg
    dbuild sbom --variant pkg --embed
    dbuild promote --variant pkg
    ```

    !!! note "Why `podman tag` on `base-core` and `base-exec`?"
        Multi-architecture repos (`amd64` + `aarch64`) tag `:15.1-pkg-amd64` during `dbuild promote` because CI assembles the bare `:15.1-pkg` manifest list in the registry. Tagging `:build-15.1-pkg` directly as `:15.1-pkg` makes local `amd64` `FROM` lines resolve straight from local storage.

=== "podman build (--pull=never)"

    Because rendered `Containerfile` and `Containerfile.pkg` files are checked into git, you can build the chain with stock `podman` alone. Passing `--pull=never` guarantees Podman fails immediately instead of ever pulling a missing parent from `ghcr.io/daemonless/*`:

    ```bash
    # Pull only FreeBSD's official base once if you skipped the download.freebsd.org step:
    # doas podman pull ghcr.io/freebsd/freebsd-runtime:15.1

    # 1. Build base-core
    doas podman build --pull=never --network=host \
      --build-arg FREEBSD_RELEASE=15.1 \
      --build-arg PKG_BRANCH=quarterly \
      -t ghcr.io/daemonless/base-core:15.1-pkg \
      ~/daemonless-src/base-core

    # 2. Build base-exec
    doas podman build --pull=never --network=host \
      --build-arg BASE_VERSION=15.1-pkg \
      -t ghcr.io/daemonless/base-exec:15.1 \
      ~/daemonless-src/base-exec

    # 3. Build traefik (:pkg variant from FreeBSD packages)
    doas podman build --pull=never --network=host \
      -f ~/daemonless-src/traefik/Containerfile.pkg \
      --build-arg BASE_VERSION=15.1 \
      -t localhost/traefik:pkg \
      ~/daemonless-src/traefik
    ```

!!! info "Intermediate parents and `:pkg` vs. `:latest` tracks"
    - **Intermediate parents:** If your target app inherits from an intermediate image (such as `arr-base` for Radarr/Sonarr or `nginx-base` for Nextcloud/Vaultwarden—check [Image Architecture](../architecture.md)), clone and build that repo between `base-exec`/`base-rcd` and the app.
    - **`:pkg` vs. `:latest`:** `:pkg` (Quarterly) and `:pkg-latest` (Latest) variants install straight from official FreeBSD package repositories. A small number of `:latest` upstream-track web apps copy static UI assets built in CI—see [Linux Pre-Build Artifacts](dbuild/linux-pre-build.md) if building those `:latest` variants offline.

---

## 4. Push to Your Private Registry or Other Hosts

If you build on the same FreeBSD host where you run containers, no push is needed—Podman and AppJail share `/var/db/containers/storage` and can run your local tag immediately.

To distribute self-built images across multiple FreeBSD hosts via a private registry (such as [`zot`](../images/zot.md), Harbor, or Forgejo) or offline archives:

### Push with `dbuild`

`dbuild push` tags and pushes the variant tag, aliases, and versioned tag together:

```bash
doas podman login registry.example.com
cd ~/daemonless-src/traefik
dbuild --registry registry.example.com/containers push --variant pkg
```

### Copy or Export with `skopeo` and `podman`

```bash
# Copy directly from local storage to your private registry
doas skopeo copy \
  containers-storage:ghcr.io/daemonless/traefik:pkg \
  docker://registry.example.com/containers/traefik:pkg

# Or export a single .tar OCI archive for air-gapped hosts
doas skopeo copy \
  containers-storage:ghcr.io/daemonless/traefik:pkg \
  oci-archive:traefik-pkg.tar

# Import on another FreeBSD host (available to both Podman and AppJail)
doas skopeo copy \
  oci-archive:traefik-pkg.tar \
  containers-storage:localhost/traefik:pkg
```

Verify the remote manifest and labels in your registry with `skopeo inspect` (unlike `podman manifest inspect`, `skopeo inspect` handles single-architecture `freebsd/amd64` manifests cleanly):

```bash
skopeo inspect docker://registry.example.com/containers/traefik:pkg
```

Finally, update `image:` in your `compose.yaml` (or `FROM` in your AppJail `Makejail`) to point at `registry.example.com/containers/traefik:pkg` or `localhost/traefik:pkg`.

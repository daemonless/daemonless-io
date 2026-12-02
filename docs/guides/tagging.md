---
title: "Image Tagging: The Triple-Track Strategy for FreeBSD Containers"
description: "Understand the Daemonless tagging system. Choose between upstream binaries, FreeBSD quarterly packages, or latest packages to match your stability needs."
---

# Image Tagging System

Daemonless uses a "Triple-Track" tagging system to meet different user risk profiles.

## Tag Overview

| Tag | Source | Use Case | Version Tags |
|-----|--------|----------|--------------|
| `:latest` | Upstream binaries/source | Fastest updates, bypasses ports tree | `:1.2.3` |
| `:pkg` | FreeBSD Quarterly repos | Stability, production-ready, audited | `:1.2.3_x_y-pkg` |
| `:pkg-latest` | FreeBSD Latest repos | Middle ground, newer features via ports | `:1.2.3-pkg-latest` |

## How It Works

Every build generates both a **floating tag** (e.g., `:pkg`) and a **static versioned tag** (e.g., `:1.2.3-pkg`).

```mermaid
flowchart LR
    subgraph upstream["Upstream Track"]
        latest[":latest"]
        ver[":1.2.3"]
    end

    subgraph quarterly["Quarterly Track"]
        pkg[":pkg"]
        pkg_ver[":1.2.3-pkg"]
    end

    subgraph bleeding["Latest Track"]
        pkg_latest[":pkg-latest"]
        pkg_latest_ver[":1.2.3-pkg-latest"]
    end

    latest --> ver
    pkg --> pkg_ver
    pkg_latest --> pkg_latest_ver
```

## Choosing a Tag

### `:latest` - Upstream Track

- **Source**: Direct from upstream (GitHub releases, official binaries)
- **Best for**: Users who want the newest features immediately
- **Update frequency**: As soon as upstream releases
- **FreeBSD base**: Quarterly packages (stable)

```bash
podman run ghcr.io/daemonless/radarr:latest
```

### `:pkg` - Quarterly Track

- **Source**: FreeBSD Quarterly package repository
- **Best for**: Production environments, stability-focused users
- **Update frequency**: Quarterly (with security patches)
- **Audit**: Packages are reviewed and tested by FreeBSD ports maintainers

```bash
podman run ghcr.io/daemonless/radarr:pkg
```

### `:pkg-latest` - Latest Track

- **Source**: FreeBSD Latest package repository
- **Best for**: Users who want ports-tree features without waiting for quarterly
- **Update frequency**: Rolling, as ports are committed
- **Trade-off**: Faster updates, but less testing than quarterly

```bash
podman run ghcr.io/daemonless/radarr:pkg-latest
```

## Fallback Behavior

If an upstream version (`:latest`) requires complex patching not yet in the ports tree, it aliases to `:pkg-latest` to ensure a working container.

```mermaid
flowchart TD
    A[Build :latest] --> B{Upstream builds?}
    B -->|Yes| C[Push :latest]
    B -->|No| D[Alias to :pkg-latest]
    D --> E[Push :latest as alias]
```

## Version Pinning

For reproducible deployments, pin to a specific version:

```bash
# Pin to exact upstream version
podman run ghcr.io/daemonless/radarr:6.0.4.10291

# Pin to exact package version
podman run ghcr.io/daemonless/radarr:6.0.4.10291-pkg

# Pin to exact pkg-latest version
podman run ghcr.io/daemonless/radarr:6.0.4.10291-pkg-latest
```

## Base Image Tags

Daemonless provides modular base images (`base-core`, `base-exec`, `base-rcd`) alongside the legacy `base` image:

| Image | Purpose |
|-------|---------|
| `ghcr.io/daemonless/base-core` | Minimal FreeBSD rootfs, `pkg-slim`, `dsu`, and common tools |
| `ghcr.io/daemonless/base-exec` | Single-process apps (`/init` drops to `bsd` and `exec`s `CMD`) |
| `ghcr.io/daemonless/base-rcd` | Multi-service images managed by `rcd(8)` |
| `ghcr.io/daemonless/base` | Legacy s6 base image (deprecated for new images) |

Each base image uses a similar FreeBSD version and package-track tagging scheme:

| Tag | Description |
|-----|-------------|
| `:15.1` | FreeBSD 15.1 with Quarterly packages (stable default) |
| `:15.1-quarterly` | Alias for `:15.1` |
| `:15.1-latest` | FreeBSD 15.1 with Latest packages |
| `:latest` | Points to the default release tag |

## Recommendations

| Environment | Recommended Tag |
|-------------|-----------------|
| Production | `:pkg` |
| Staging | `:pkg-latest` |
| Development | `:latest` |
| CI/Testing | `:pkg` (reproducibility) |

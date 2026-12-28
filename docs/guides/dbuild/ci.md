---
title: "CI/CD Integration: Native FreeBSD Builds on GitHub Actions"
description: "How Daemonless builds FreeBSD OCI images using dbuild. Automate native builds, cumulative integration tests, and registry publishing inside QEMU VMs."
---

# CI/CD Integration

`dbuild` is designed to run identically on local machines and CI runners, ensuring that "if it builds locally, it builds in CI."

## The Build Farm Challenge

> **The Challenge**: How to build native FreeBSD images without maintaining a private, physical build farm?

**The Solution**: Daemonless uses GitHub Actions with `vmactions/freebsd-vm` to run native FreeBSD 15 environments inside Ubuntu runners via QEMU/KVM. This provides a real FreeBSD kernel, native tooling (`pkg`, `podman`, `buildah`), and a consistent environment for building complex native components like Python wheels.

---

## `dbuild ci-run` Pipeline

`ci-run` is the single entry point for automated pipelines. It executes the following sequence:

```mermaid
graph TD
    A[Source Code] --> B[dbuild build]
    B --> C[dbuild test]
    C -->|Pass| D{PR?}
    C -->|Fail| E[Abort]
    D -->|No| F["dbuild sbom (--embed --format all)"]
    D -->|Yes| G[Done]
    F --> H[dbuild push]
    H --> G
```

1. **Build**: Builds all variants; exits immediately on failure.
2. **Test**: Runs [Container Integration Tests (CIT)](cit.md) for all variants.
3. **PR Check**: If a Pull Request is detected, the pipeline stops (skips SBOM and push).
4. **SBOM**: Generates CycloneDX and SPDX SBOMs (`--format all`) and embeds them into `/usr/share/sbom/` inside the image (`--embed`) before pushing.
5. **Push**: Tags and pushes images (with embedded SBOMs) to the registry and mirrors to Docker Hub (`ci-run` does not call `dbuild manifest`).

### Example GitHub Action Step

```yaml
- name: Run CI Pipeline
  uses: vmactions/freebsd-vm@v1
  with:
    release: "15.1-zfs"
    usesh: true
    run: |
      pkg install -y sysutils/py-dbuild
      dbuild ci-run
```

---

## Skip Directives

Control CI behavior by adding these tags to your commit messages:

| Directive | Effect |
|-----------|--------|
| `[skip test]` | Skip the entire testing phase |
| `[skip push]` | Build and test, but do not push to any registry |
| `[skip push:dockerhub]` | Push to GHCR, but skip the Docker Hub mirror |
| `[skip sbom]` | Skip CycloneDX SBOM generation |

---

## Linux Pre-Build Artifacts

Some images require assets built with toolchains unavailable on FreeBSD (e.g. SWC for JavaScript frontends). These are built on a Linux runner first and passed into the FreeBSD build as a GitHub Actions artifact.

See the [Linux Pre-Build guide](linux-pre-build.md) for the full implementation pattern.

---

## Debugging Failed Runs

When a build fails in CI and the job log is not enough, re-running with debug logging keeps the FreeBSD VM open over VNC with a one-time password encrypted to your GitHub SSH keys. See [Debugging a Failed CI Build](debugging-ci.md).

---

## Preflight Checks

Run `dbuild ci-test-env` to verify a CI runner is ready. It validates:

- Availability of required tools (`podman`, `buildah`, etc.).
- Podman runtime connectivity (expects `ocijail`).
- Networking configuration (PF and IP forwarding).
- Jail annotation support (mlock and sysvipc).

Returns exit code `0` if all required checks pass.

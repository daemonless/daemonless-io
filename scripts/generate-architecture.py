#!/usr/bin/env python3
"""
Generate docs/architecture.md from the image repos' Containerfile templates.

Each image's parent is the daemonless image its runtime stage (the last FROM)
starts from; builder stages don't count. WIP images are left out.

Usage:
    python3 scripts/generate-architecture.py            # writes docs/architecture.md
    python3 scripts/generate-architecture.py --stdout   # print instead
    REPOS_DIR=~/src/daemonless python3 scripts/generate-architecture.py
"""

import json
import os
import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).parent.parent
# fetch_repos.py clones the image repos next to this one
REPOS_DIR = Path(os.environ.get("REPOS_DIR", REPO_ROOT.parent)).expanduser()
OUTPUT = REPO_ROOT / "docs" / "architecture.md"
EXCLUDED_IMAGES = {"base-manifest-test"}

# The base layer, in the order the page describes it.
BASES = {
    "base-core": "FreeBSD userland and pkg. No init: tool images and the other bases start here.",
    "base-exec": "One process per container. `/init` runs the setup scripts, then execs the app as `bsd`. Podman, AppJail or Kubernetes restart it.",
    "base-rcd": "Several services in one container, supervised by [rcd(8)](https://github.com/bapt/freebsd-rcd).",
    "base": "The original s6 base. Kept for images built outside daemonless; new images don't use it.",
}

# Images that are mainly parents for other images.
INTERMEDIATES = {
    "arr-base": ".NET runtime for the *arr apps",
    "nginx-base": "nginx in front of an app (rcd runs both)",
    "nginx": "nginx serving static sites",
    "postgres": "PostgreSQL",
    "node": "Node.js toolchain",
    "python": "Python toolchain",
}

FROM_RE = re.compile(r"^FROM\s+(\S+)", re.MULTILINE)
DAEMONLESS_RE = re.compile(r"^ghcr\.io/daemonless/([^:@\s]+)")


def runtime_parent(repo: Path) -> str | None:
    """The daemonless image the last stage of the main template starts from."""
    for name in ("Containerfile.j2", "Containerfile.pkg.j2", "Containerfile", "Containerfile.pkg"):
        f = repo / name
        if f.is_file():
            text = f.read_text()
            break
    else:
        return None
    froms = FROM_RE.findall(text)
    if not froms:
        return None
    m = DAEMONLESS_RE.match(froms[-1])
    return m.group(1) if m else None


def is_wip(repo: Path) -> bool:
    return any(
        'io.daemonless.wip="true"' in f.read_text()
        for f in repo.glob("Containerfile*")
        if f.is_file()
    )


def published_images() -> set[str] | None:
    """Return the set of published image names from docs/images/*.md or daemonless-versions.json."""
    docs_images = REPO_ROOT / "docs" / "images"
    if docs_images.is_dir():
        pages = {p.stem for p in docs_images.glob("*.md") if p.name != "index.md"}
        if pages:
            return pages
    versions_file = REPO_ROOT / "daemonless-versions.json"
    if versions_file.is_file():
        services = json.loads(versions_file.read_text(encoding="utf-8")).get("services", {})
        return set(services) | set(BASES) | set(INTERMEDIATES)
    return None


def discover() -> dict[str, str | None]:
    """{image: parent} for every published image repo (has compose.yaml and a template)."""
    published = published_images()
    images = {}
    for repo in sorted(REPOS_DIR.iterdir()):
        if repo.name in EXCLUDED_IMAGES:
            continue
        if published is not None and repo.name not in published:
            continue
        if not repo.is_dir() or not (repo / "compose.yaml").is_file():
            continue
        if not any(repo.glob("Containerfile*")) or is_wip(repo):
            continue
        images[repo.name] = runtime_parent(repo)
    return images


def children(images: dict, parent: str) -> list[str]:
    return sorted(n for n, p in images.items() if p == parent and n != parent)


def is_parent(images: dict, name: str) -> bool:
    return name in BASES or name in INTERMEDIATES or bool(children(images, name))


def link(name: str) -> str:
    # generate_docs.py writes the image pages first; not every image gets one
    if (REPO_ROOT / "docs" / "images" / f"{name}.md").is_file():
        return f"[{name}](images/{name}.md)"
    return name


def groups(images: dict, node: str, depth: int = 0) -> list[tuple[str, int, list[str]]]:
    """(parent, depth, apps) depth-first, so each parent follows the one it is built on."""
    kids = children(images, node)
    parents = [k for k in kids if is_parent(images, k)]
    # bases first, then intermediates, then apps that are parents themselves
    order = [*BASES, *INTERMEDIATES]
    parents.sort(key=lambda k: (order.index(k) if k in order else len(order), k))
    apps = [k for k in kids if not is_parent(images, k)]
    out = [(node, depth, apps)] if apps else []
    for parent in parents:
        out += groups(images, parent, depth + 1)
    return out


def mermaid(images: dict) -> str:
    nodes = [b for b in BASES if b in images] + [i for i in INTERMEDIATES if i in images]
    lines = [
        "```mermaid",
        "flowchart LR",
    ]
    if "base-core" in images:
        lines.append('    freebsd_runtime["freebsd-runtime<br/><small>FreeBSD official</small>"]')
    for n in nodes:
        apps = [c for c in children(images, n) if not is_parent(images, c)]
        label = f"{n}<br/><small>{len(apps)} images</small>" if apps else n
        lines.append(f'    {n.replace("-", "_")}["{label}"]')
    if "base-core" in images:
        lines.append("    freebsd_runtime --> base_core")
    for n in nodes:
        p = images.get(n)
        if p in nodes:
            lines.append(f'    {p.replace("-", "_")} --> {n.replace("-", "_")}')
    lines += [
        "    classDef upstreamStyle fill:#2c3e50,stroke:#333,color:#fff",
        "    classDef baseStyle fill:#ab2b28,stroke:#333,color:#fff",
        "    classDef intermediateStyle fill:#d35400,stroke:#333,color:#fff",
    ]
    if "base-core" in images:
        lines.append("    class freebsd_runtime upstreamStyle")
    lines += [
        "    class " + ",".join(b.replace("-", "_") for b in BASES if b in images) + " baseStyle",
        "    class " + ",".join(i.replace("-", "_") for i in INTERMEDIATES if i in images) + " intermediateStyle",
        "```",
    ]
    return "\n".join(lines)


def built_on_label(images: dict, name: str) -> str:
    if name == "base-core":
        return "freebsd-runtime (FreeBSD official)"
    return images.get(name) or "-"


def generate_page(images: dict) -> str:
    base_rows = "\n".join(
        f"| **{b}** | {built_on_label(images, b)} | {desc} |" for b, desc in BASES.items() if b in images
    )
    inter_rows = "\n".join(
        f"| **{i}** | {images.get(i) or '-'} | {desc} |" for i, desc in INTERMEDIATES.items() if i in images
    )
    # roots are images whose runtime stage starts from something outside daemonless
    roots = sorted(n for n, p in images.items() if p not in images)
    sections = []
    for parent, depth, apps in (g for root in roots for g in groups(images, root)):
        # md_in_html keeps the heading and links markdown; .by-parent / .image-chips
        # (stylesheets/extra.css) indent by --depth and lay the links out as chips
        sections.append(
            f'<div class="by-parent" style="--depth: {depth}" markdown>\n\n'
            f"### {link(parent)} ({len(apps)})\n\n"
            + " ".join(link(a) for a in apps)
            + "\n{ .image-chips }\n\n</div>"
        )
    groups_md = "\n\n".join(sections)

    return f"""---
title: "Architecture: How Daemonless Container Images Are Built"
description: "The base images daemonless containers are built on: base-exec for one process per container, base-rcd for multi-service appliances, and the images that inherit from them."
---

<!-- Generated by scripts/generate-architecture.py; edit the script, not this file. -->

# Architecture

How daemonless container images are layered.

## Image Layers

{mermaid(images)}

## Base Layer

Everything starts from **freebsd-runtime** ([`ghcr.io/freebsd/freebsd-runtime`](https://github.com/orgs/freebsd/packages/container/package/freebsd-runtime)),
the official FreeBSD OCI userland published by the FreeBSD Project (also
available as release archives on `download.freebsd.org`). **base-core**
builds on top of it with `pkg`, CA certificates, locales, and the `bsd`
user (`1000:1000`). See [Building from Source](guides/building-from-source.md)
if you want to load `freebsd-runtime` directly instead of pulling from GHCR.

| Image | Built on | What it gives you |
|-------|----------|-------------------|
{base_rows}

**base-exec** is the default. The app is the container's command (`CMD`),
so its exit is the container's exit, and the runtime does the restarting,
stopping, health checks and logs. Appliances that bundle several services
(an app behind nginx, an app with its own database) use **base-rcd**, where
rcd starts the services in order and restarts any that crash.

Both run the same setup before the app starts: PUID/PGID remap the `bsd`
user, then the scripts in `/daemonless/init.d` and your own in
`/daemonless/custom.d`. See [Development](guides/development.md) for how an
image is put together.

## Intermediate Layers

| Image | Built on | Purpose |
|-------|----------|---------|
{inter_rows}

## Build Order

When an image changes, the images built on it are rebuilt:

1. **base-core** changes: rebuild everything
2. **base-exec** or **base-rcd** changes: rebuild the images on it
3. An intermediate image changes: rebuild its children only

## Images by Parent

Each parent is indented under the image it is built on.

{groups_md}
"""


def main():
    images = discover()
    page = generate_page(images)
    if "--stdout" in sys.argv:
        print(page)
        return
    OUTPUT.write_text(page)
    print(f"Wrote {OUTPUT} ({len(images)} images)")


if __name__ == "__main__":
    main()

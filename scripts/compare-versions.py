#!/usr/bin/env python3
"""
Compare daemonless-versions.json against what's actually published on ghcr.io.

Per-arch and label-based. The deployed version of every image is read from its
OCI `org.opencontainers.image.version` label, per architecture, by walking the
manifest list -- never parsed from tag names. Upstream targets come from
daemonless-versions.json:

  schema_version 2 : `pkg`/`pkg-latest` are {arch: version}; compared arch-for-arch.
  schema_version 1 : `pkg`/`pkg-latest` are scalars (amd64); compared against amd64.
  `upstream` (a binary release version) is always scalar and applies to every
  published arch.

Comparing each arch against the same arch means FreeBSD's aarch64 pkg lag (its
builder routinely trails amd64 on PORTREVISION bumps) no longer false-flags an
image as outdated, while a genuine per-arch miss still does.

Output JSON (contract consumed by version-status.mkdocs.j2 + the Discord notify):
  outdated   : [{name, updates: [{tag, arch, available, deployed}]}]
  current    : [name, ...]
  errors     : [{name, error}]
  warnings   : [{name, tag, reason}]
  deployed   : {name: {tag: display_version}}     # display = amd64 (or first) arch
  base_names : {name: base_repo}
  summary    : {current_count, outdated_count, error_count, warning_count}
"""

import hashlib
import json
import os
import random
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

VERSIONS_FILE = Path(__file__).parent.parent / "daemonless-versions.json"
ORG = "daemonless"

# OCI reports FreeBSD arm64 as "arm64"; FreeBSD pkg repos call it "aarch64".
# daemonless-versions.json uses the pkg spelling, so normalise everything to it.
OCI_TO_PKG = {"amd64": "amd64", "arm64": "aarch64", "riscv64": "riscv64"}


def pull_token_denied(package, org=ORG):
    """True when ghcr.io refuses an anonymous pull token (package not published yet)."""
    url = f"https://ghcr.io/token?scope=repository:{org}/{package}:pull&service=ghcr.io"
    try:
        with urllib.request.urlopen(url, timeout=15):
            return False
    except urllib.error.HTTPError as e:
        return e.code == 403
    except (urllib.error.URLError, OSError, TimeoutError):
        return False


def _skopeo(args, tries=5):
    """Run skopeo and return (stdout_bytes, transient_failure).

    Only "manifest unknown" means a tag is genuinely absent on ghcr.io. Any
    other failure (503, EOF, rate limit, timeout) is retried with jittered
    exponential backoff so a brief registry blip does not false-flag live images.
    """
    cmd = ["skopeo", *args]
    err = ""
    for attempt in range(tries):
        try:
            r = subprocess.run(cmd, capture_output=True, timeout=45, check=False)
        except subprocess.TimeoutExpired:
            err = "timeout after 45s"
        else:
            if r.returncode == 0:
                return r.stdout, False
            err = r.stderr.decode("utf-8", errors="replace").strip()
            if "manifest unknown" in err:
                return b"", False
        if attempt + 1 < tries:
            time.sleep((2 ** attempt) + random.uniform(0.0, 1.0))
    print(f"[warn] {' '.join(cmd)} failed after {tries} tries: {err[-300:]}", file=sys.stderr)
    return b"", True


# --------------------------------------------------------------------------
# deployed: OCI version label, per arch, from the manifest list. No tag parsing.
# --------------------------------------------------------------------------
_deployed_cache = {}
_digest_cache = {}


def deployed_versions(repo, tag):
    """({pkg_arch: version}, transient_failure) from each per-arch OCI version label.

    Empty dict with transient_failure=False means the tag doesn't exist on ghcr
    (or carries no version label).
    """
    key = (repo, tag)
    if key in _deployed_cache:
        return _deployed_cache[key], False

    base = f"ghcr.io/{ORG}/{repo}"
    result = {}

    def label_of(ref, arch=None):
        override = ["--override-os", "freebsd"]
        if arch:
            override.extend(["--override-arch", arch])
        out_bytes, failed = _skopeo(["inspect", *override, f"docker://{ref}"])
        if not out_bytes:
            return None, None, failed
        try:
            cfg = json.loads(out_bytes)
        except json.JSONDecodeError:
            return None, None, failed
        return (
            cfg.get("Architecture"),
            (cfg.get("Labels") or {}).get("org.opencontainers.image.version"),
            False,
        )

    raw_bytes, failed = _skopeo(["inspect", "--raw", f"docker://{base}:{tag}"])
    if not raw_bytes:
        if not failed:
            _digest_cache[key] = ""
            _deployed_cache[key] = {}
        return {}, failed

    _digest_cache[key] = f"sha256:{hashlib.sha256(raw_bytes).hexdigest()}"
    try:
        raw = json.loads(raw_bytes)
    except json.JSONDecodeError:
        return {}, False

    any_failed = False
    if "manifests" in raw:  # multi-arch manifest list -> read each per-arch image's label
        for m in raw.get("manifests") or []:
            plat = m.get("platform", {})
            arch = plat.get("architecture")
            if plat.get("os") != "freebsd" or arch not in OCI_TO_PKG:
                continue  # skip attestations / non-freebsd entries
            _, ver, sub_failed = label_of(f"{base}@{m['digest']}", arch=arch)
            any_failed = any_failed or sub_failed
            if ver:
                result[OCI_TO_PKG[arch]] = ver
    else:  # single-arch OCI image manifest
        arch, ver, sub_failed = label_of(f"{base}:{tag}")
        any_failed = any_failed or sub_failed
        if arch in OCI_TO_PKG and ver:
            result[OCI_TO_PKG[arch]] = ver

    if not any_failed:
        _deployed_cache[key] = result
    return result, any_failed


# --------------------------------------------------------------------------
# manifest digest, for telling a real tag alias from a version coincidence
# --------------------------------------------------------------------------
def tag_digest(repo, tag):
    """Manifest digest of ghcr.io/<org>/<repo>:<tag>, or "" if it doesn't resolve.

    Hashes the raw manifest/index bytes so multi-arch FreeBSD indices (and
    arm64-only indices like zensical:pkg-latest) never fail host OS/arch
    instance selection on Linux or amd64 runners.
    """
    key = (repo, tag)
    if key not in _digest_cache:
        raw_bytes, failed = _skopeo(["inspect", "--raw", f"docker://ghcr.io/{ORG}/{repo}:{tag}"])
        if raw_bytes:
            _digest_cache[key] = f"sha256:{hashlib.sha256(raw_bytes).hexdigest()}"
        elif not failed:
            _digest_cache[key] = ""
        else:
            return ""
    return _digest_cache[key]


def aliases_pkg_build(repo, binary_tag, variant, display):
    """True iff `binary_tag` is the very same image as a pkg tag.

    Some images pin :latest to their pkg build (emby), so the binary `upstream`
    version says nothing about them. Identity has to come from the manifest
    digest: an upstream-binary :latest frequently happens to carry the same
    version string as :pkg-latest -- the port packaged the release we last
    built -- and treating that coincidence as an alias hides every later
    update, silently and permanently.
    """
    mine = tag_digest(repo, binary_tag)
    if mine:
        for bt in ("pkg", "pkg-latest"):
            for cand in registry_tags(variant, bt):
                if tag_digest(repo, cand) == mine:
                    return True
        return False

    # No digest (older skopeo, registry hiccup): fall back to the version-string
    # guess. It can hide an update, but assuming "distinct" instead reports every
    # real alias as outdated -- jellyfin against upstream v12.1 when we ship the
    # 10.11 port. Quiet is the safer way to be wrong here.
    return display.get("latest") in [
        v for v in (display.get("pkg"), display.get("pkg-latest")) if v
    ]


# --------------------------------------------------------------------------
# version comparison (FreeBSD X.Y.Z_PORTREVISION aware)
# --------------------------------------------------------------------------
def normalize_version(v):
    if not v:
        return ""
    return v.lstrip("v").replace(",", "_")


def parse_version_tuple(v):
    v = normalize_version(v)
    revision = 0
    if "_" in v:
        v, rev = v.rsplit("_", 1)
        if rev.isdigit():
            revision = int(rev)
    parts = []
    for part in re.split(r"[.\-]", v):
        parts.append(int(part) if part.isdigit() else part)
    return (parts, revision)


def is_newer(available, deployed):
    """True iff `available` is strictly newer than `deployed`.

    Equal, deployed-ahead, or not confidently orderable -> not outdated (quiet).
    """
    a, d = normalize_version(available), normalize_version(deployed)
    if not a or a == d:
        return False
    try:
        return parse_version_tuple(a) > parse_version_tuple(d)
    except TypeError:
        return False


# --------------------------------------------------------------------------
# upstream target normalisation + registry-tag derivation
# --------------------------------------------------------------------------
def upstream_map(entry, is_binary, deployed_arches):
    """Normalise a versions.json entry to {arch: version}.

    - dict            -> schema-2 per-arch pkg target, used as-is.
    - scalar + binary -> a release version; applies to every published arch.
    - scalar + pkg    -> schema-1 amd64-only target.
    """
    if isinstance(entry, dict):
        return dict(entry)
    if is_binary:
        return {arch: entry for arch in deployed_arches}
    return {"amd64": entry}


def registry_tags(variant, build_type):
    """Ordered candidate registry tags for a (variant, build_type); the first
    that resolves on ghcr wins. We don't assume a "-pkg" suffix: for a
    multi-version image's base pkg flavor we also try the bare variant tag,
    because some images publish it that way (cnpg-postgres "17"/"17-standard",
    not "17-pkg") while others alias to "17-pkg". Non-base flavors
    (pkg-latest, pkg-krb, ...) keep their explicit suffix so we never mistake
    them for the base tag.
    """
    if build_type == "upstream":
        return [f"{variant}-latest"] if variant else ["latest"]
    if not variant:
        return [build_type]  # plain image: "pkg" / "pkg-latest"
    tags = [f"{variant}-{build_type}"]
    if build_type == "pkg":
        tags.append(variant)  # base flavor may be published as the bare tag
    return tags


def check_service(name, versions):
    """Compare one (expanded) service against ghcr. Pure per-image work so it
    can run in a thread pool -- each call only does independent skopeo reads."""
    base = versions.get("_base_name", name)
    variant = versions.get("_variant")
    broken = versions.get("_broken", [])

    # Build types to check: every non-meta key except `upstream`, which is
    # tracked under the `latest` display tag.
    checks = [
        (bt, bt, False)
        for bt in versions
        if not bt.startswith("_") and bt not in ("upstream", "type")
    ]
    if "upstream" in versions:
        checks.append(("latest", "upstream", True))

    display, deployed_arches, updates, warns, saw_any = {}, {}, [], [], False
    transient_error = False
    for tag_key, entry_key, is_binary in checks:
        dep, resolved_tag = {}, None
        for cand in registry_tags(variant, entry_key):
            dep, failed = deployed_versions(base, cand)
            transient_error = transient_error or failed
            if dep:
                resolved_tag = cand
                break
        if not dep:
            continue  # this variant/arch isn't published
        saw_any = True
        deployed_arches[tag_key] = dict(dep)
        display[tag_key] = dep.get("amd64") or next(iter(dep.values()))

        if tag_key in broken:
            warns.append({"name": name, "tag": tag_key, "reason": "build broken"})
            continue

        # A `latest` that is literally the pkg image tracks the FreeBSD package,
        # not the binary `upstream` -- skip that comparison; the pkg tag's own
        # check covers it. Decided by manifest digest, never by version string.
        if is_binary and aliases_pkg_build(base, resolved_tag, variant, display):
            continue

        up = upstream_map(versions[entry_key], is_binary, list(dep))
        for arch in sorted(dep):
            target = up.get(arch)
            if target and is_newer(target, dep[arch]):
                updates.append(
                    {"tag": tag_key, "arch": arch,
                     "available": target, "deployed": dep[arch]}
                )

    return {"name": name, "base": base, "display": display,
            "deployed_arches": deployed_arches,
            "updates": updates, "warnings": warns,
            "saw_any": saw_any, "transient_error": transient_error}


# --------------------------------------------------------------------------
def main():
    data = json.loads(VERSIONS_FILE.read_text())
    services = data.get("services", {})
    workers = int(os.environ.get("COMPARE_WORKERS", "8"))

    # Skip repositories whose package has never been published on ghcr.io yet
    # (matching generate_docs.py's unpublished() gate so PR-only repos do not
    # surface as false status-page errors before their first release).
    service_names = sorted(services)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        unpublished = {
            name
            for name, denied in zip(service_names, pool.map(pull_token_denied, service_names))
            if denied
        }
    for name in sorted(unpublished):
        print(f"Skipped {name}: not published on ghcr.io yet", file=sys.stderr)

    # Expand multi-version services into per-variant entries (postgres-14, ...),
    # tracking the base repo so the renderer can group + link them.
    expanded = {}
    for name, versions in services.items():
        if name in unpublished:
            continue
        if versions.get("type") == "multi-version":
            for vid, vv in versions.get("variants", {}).items():
                expanded[f"{name}-{vid}"] = {"_base_name": name, "_variant": vid, **vv}
            base = {
                k: v
                for k, v in versions.items()
                if k not in ("type", "variants", "default", "upstream")
                and not k.startswith("_")
            }
            if base:
                entry = base.copy()
                if "upstream" in versions:
                    entry["upstream"] = versions["upstream"]
                expanded[name] = entry
        else:
            expanded[name] = versions

    # Each service is independent I/O (skopeo reads) -> run them concurrently.
    # ThreadPoolExecutor.map preserves input order, so output stays deterministic.
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(lambda kv: check_service(*kv), sorted(expanded.items())))

    outdated, current, errors, warnings = [], [], [], []
    deployed_all, deployed_arches_all, base_names = {}, {}, {}
    for r in results:
        name = r["name"]
        base_names[name] = r["base"]
        warnings.extend(r["warnings"])
        if not r["saw_any"]:
            msg = (
                "Failed to query ghcr.io after retries (transient registry error)"
                if r.get("transient_error")
                else "No published tags found on ghcr.io"
            )
            errors.append({"name": name, "error": msg})
            continue
        deployed_all[name] = r["display"]
        deployed_arches_all[name] = r["deployed_arches"]
        if r["updates"]:
            outdated.append({"name": name, "updates": r["updates"]})
        else:
            current.append(name)

    total_tags = sum(len(v) for v in deployed_all.values())
    outdated_tag_set = {(item["name"], u["tag"]) for item in outdated for u in item["updates"]}
    outdated_tags = len(outdated_tag_set)
    amd64_outdated = len({(item["name"], u["tag"]) for item in outdated for u in item["updates"] if u["arch"] == "amd64"})
    aarch64_outdated = len({(item["name"], u["tag"]) for item in outdated for u in item["updates"] if u["arch"] == "aarch64"})

    print(json.dumps({
        "schema_version": data.get("schema_version", 1),
        "outdated": outdated,
        "current": current,
        "errors": errors,
        "warnings": warnings,
        "deployed": deployed_all,
        "deployed_arches": deployed_arches_all,
        "base_names": base_names,
        "summary": {
            "current_count": total_tags - outdated_tags,
            "outdated_count": outdated_tags,
            "outdated_amd64": amd64_outdated,
            "outdated_aarch64": aarch64_outdated,
            "error_count": len(errors),
            "warning_count": len(warnings),
        },
    }, indent=2))

    sys.exit(1 if outdated else 0)


if __name__ == "__main__":
    main()

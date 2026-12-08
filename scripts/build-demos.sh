#!/bin/sh
set -eu

SITE_DIR="${1:-site}"
RP_SRC="${RP_SRC:-../reverse-proxy-src}"
PKGCACHE_SRC="${PKGCACHE_SRC:-../pkg-cache}"

if [ ! -d "$RP_SRC/ui" ] || [ ! -f "$RP_SRC/go.mod" ]; then
    echo "error: RP_SRC ($RP_SRC) does not look like a daemonless/reverse-proxy-src checkout" >&2
    exit 1
fi

if [ ! -f "$PKGCACHE_SRC/scripts/build-demo.sh" ]; then
    echo "error: PKGCACHE_SRC ($PKGCACHE_SRC) is missing scripts/build-demo.sh" >&2
    exit 1
fi

RP_ABS="$(cd "$RP_SRC" && pwd)"
PKGCACHE_ABS="$(cd "$PKGCACHE_SRC" && pwd)"
mkdir -p "$SITE_DIR"
SITE_ABS="$(cd "$SITE_DIR" && pwd)"

RP_OUT="$SITE_ABS/reverse-proxy/demo"
PKGCACHE_OUT="$SITE_ABS/pkg-cache/demo"

if [ ! -d "$RP_ABS/ui/node_modules" ]; then
    npm --prefix "$RP_ABS/ui" ci
fi

npm --prefix "$RP_ABS/ui" run build:demo

# ui/embed.go embeds all:dist at Go compile time; provide a placeholder when
# running against a fresh checkout that has not run a production UI build.
CLEAN_STUB=0
if [ ! -f "$RP_ABS/ui/dist/index.html" ]; then
    mkdir -p "$RP_ABS/ui/dist"
    : > "$RP_ABS/ui/dist/index.html"
    CLEAN_STUB=1
fi
cleanup() {
    if [ "$CLEAN_STUB" = "1" ]; then
        rm -f "$RP_ABS/ui/dist/index.html"
        rmdir "$RP_ABS/ui/dist" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM

go -C "$RP_ABS" test ./internal/server \
    -run '^TestDemoFixtures$' \
    -count=1 \
    -args -demo-fixtures="$RP_ABS/ui/dist-demo/demo-fixtures.json"

rm -rf "$RP_OUT"
mkdir -p "$RP_OUT"
cp -R "$RP_ABS/ui/dist-demo/." "$RP_OUT/"

sh "$PKGCACHE_ABS/scripts/build-demo.sh" "$PKGCACHE_OUT"

test -f "$RP_OUT/index.html"
test -f "$RP_OUT/demo-fixtures.json"
test -f "$PKGCACHE_OUT/index.html"
test -f "$PKGCACHE_OUT/stats.json"
echo "Built interactive appliance demos at $RP_OUT and $PKGCACHE_OUT"

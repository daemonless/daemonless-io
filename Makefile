# Makefile for daemonless.io documentation

PYTHON = python3
SCRIPTS_DIR = scripts
RP_SRC ?= ../reverse-proxy-src
PKGCACHE_SRC ?= ../pkg-cache

# Zensical SSG
ZENSICAL = zensical
ZEN_CONFIG = zensical.toml
# Zensical 0.0.30 opens many files via pygments; raise the fd limit to the max
# the host allows. Soft->hard works locally and on CI runners (where a fixed
# 200000 exceeds the hard limit and errors). Never fail the recipe over it.
ZEN_ULIMIT = ulimit -n $$(ulimit -Hn) 2>/dev/null || true;

.PHONY: all fetch generate generate-images generate-guides generate-architecture generate-policy build build-demos clean serve status help

# Default target: Generate everything and build the site
all: generate build

help:
	@echo "Usage: make [target]"
	@echo ""
	@echo "Targets:"
	@echo "  fetch          Clone/update all image repositories (uses GitHub API + git)"
	@echo "  generate       Run all documentation generators"
	@echo "  build          Build the static site using Zensical"
	@echo "  serve          Preview the build at :8001"
	@echo "  clean          Remove all build artifacts"
	@echo "  status         Show git status of the docs repo"

# Fetch/Update all image repositories
# This ensures we have the latest compose.yaml files for generation
fetch:
	@echo "==> Fetching image repositories..."
	$(PYTHON) $(SCRIPTS_DIR)/fetch_repos.py

# Generate all dynamic documentation
generate: generate-guides generate-images generate-architecture generate-policy

# Generate image documentation from compose.yaml in sub-repos
generate-images:
	@echo "==> Generating image documentation..."
	@curl -sL https://raw.githubusercontent.com/daemonless/daemonless/main/daemonless-versions.json \
		-o daemonless-versions.json 2>/dev/null || true
	$(PYTHON) $(SCRIPTS_DIR)/generate_docs.py

# Generate dbuild guides from dbuild source using Jinja2 templates
generate-guides:
	@echo "==> Generating dbuild guides..."
	$(PYTHON) $(SCRIPTS_DIR)/dbuild_guide.py

# Generate architecture documentation
generate-architecture:
	@echo "==> Generating architecture documentation..."
	$(PYTHON) $(SCRIPTS_DIR)/generate-architecture.py

# Generate the LLM policy page from LLM_POLICY.md in daemonless/daemonless
generate-policy:
	@echo "==> Generating LLM policy page..."
	$(PYTHON) $(SCRIPTS_DIR)/fetch_policy.py

# Build the static site with Zensical and validate rendered HTML
build:
	@echo "==> Building site with Zensical..."
	$(ZEN_ULIMIT) $(ZENSICAL) build -f $(ZEN_CONFIG)
	@$(PYTHON) $(SCRIPTS_DIR)/check-rendered.py site

# Build interactive Reverse Proxy and Package Cache browser demos into site/
build-demos:
	@echo "==> Building interactive appliance demos..."
	RP_SRC="$(RP_SRC)" PKGCACHE_SRC="$(PKGCACHE_SRC)" sh $(SCRIPTS_DIR)/build-demos.sh site
	@$(PYTHON) $(SCRIPTS_DIR)/check-rendered.py site

# Preview the Zensical build at :8001
serve: build
	@echo "==> Serving site/ at http://0.0.0.0:8001"
	python3 -m http.server -d site --bind 0.0.0.0 8001

# Cleanup
clean:
	@echo "==> Cleaning up..."
	rm -rf site/


status:
	git status

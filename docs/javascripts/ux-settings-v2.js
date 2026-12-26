// Catalog Scope/Category/Slug Filtering, Live Deployment Customizer, and Status Helpers
// Instant-navigation safe via Zensical's document$ observable.
(function () {
  const FLEET_VIEW_STORAGE_KEY = "daemonless-fleet-view";
  const DEPLOY_PREFS_KEY = "daemonless:deploy-prefs";
  const DEPLOY_PORT_PREFIX = "daemonless:port:";
  const DEPLOY_VOL_PREFIX = "daemonless:volpaths:";

  const DEFAULT_PREFS = {
    configRoot: "/containers",
    registry: "ghcr.io/daemonless",
    iface: "em0",
    puid: "1000",
    pgid: "1000",
    tz: "UTC",
  };

  const REGISTRY_OPTIONS = [
    { value: "ghcr.io/daemonless", label: "GHCR (ghcr.io)" },
    { value: "docker.io/daemonless", label: "Docker Hub (docker.io)" },
  ];

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  let _tzCache = null;
  let _localTz = null;

  function detectLocalTimezone() {
    if (_localTz !== null) return _localTz;
    try {
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      _localTz = tz && typeof tz === "string" ? tz : "";
    } catch (_) {
      _localTz = "";
    }
    return _localTz;
  }

  function timezoneOptions() {
    if (_tzCache) return _tzCache;
    const local = detectLocalTimezone();
    const seen = new Set();
    const out = [];
    const add = (tz) => {
      if (tz && !seen.has(tz)) {
        seen.add(tz);
        out.push(tz);
      }
    };
    if (local) add(local);
    add("UTC");
    try {
      if (typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function") {
        Intl.supportedValuesOf("timeZone").forEach(add);
      }
    } catch (_) {}
    _tzCache = out;
    return _tzCache;
  }

  const SCOPE_LABELS = {
    apps: "Applications",
    stacks: "Multi-Service Stacks",
    appliances: "Network Appliances",
    base: "Base & CLI Images",
    all: "All Images",
  };

  let expandedParents = new Set();

  const fold = (s) => (s || "").toLowerCase().replace(/[-_\s]+/g, "");

  function matchesFoldedQuery(haystack, rawQuery) {
    if (!rawQuery) return true;
    const h = fold(haystack);
    const tokens = rawQuery.trim().split(/\s+/).map(fold).filter(Boolean);
    return tokens.every((t) => h.includes(t));
  }

  // ── 1. Live Deployment Customizer (on /images/<app>/) ──────────────────────
  function readDeployPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(DEPLOY_PREFS_KEY) || "{}");
      return Object.assign({}, DEFAULT_PREFS, saved);
    } catch (_) {
      return Object.assign({}, DEFAULT_PREFS);
    }
  }

  function writeDeployPrefs(prefs) {
    try {
      localStorage.setItem(DEPLOY_PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {}
  }

  function readAppPort(app, fallback) {
    if (!fallback) return "";
    try {
      return localStorage.getItem(DEPLOY_PORT_PREFIX + app) || fallback;
    } catch (_) {
      return fallback;
    }
  }

  function writeAppPort(app, val, fallback) {
    try {
      if (!val || val === fallback) localStorage.removeItem(DEPLOY_PORT_PREFIX + app);
      else localStorage.setItem(DEPLOY_PORT_PREFIX + app, val);
    } catch (_) {}
  }

  function readVolPaths(app) {
    if (!app) return {};
    try {
      return JSON.parse(localStorage.getItem(DEPLOY_VOL_PREFIX + app) || "{}");
    } catch (_) {
      return {};
    }
  }

  function writeVolPath(app, orig, val) {
    if (!app || !orig) return;
    try {
      const map = readVolPaths(app);
      const clean = (val || "").replace(/^\/+|\/+$/g, "");
      if (!clean || clean === orig) delete map[orig];
      else map[orig] = clean;
      if (Object.keys(map).length) localStorage.setItem(DEPLOY_VOL_PREFIX + app, JSON.stringify(map));
      else localStorage.removeItem(DEPLOY_VOL_PREFIX + app);
    } catch (_) {}
  }

  function clearVolPaths(app) {
    if (!app) return;
    try {
      localStorage.removeItem(DEPLOY_VOL_PREFIX + app);
    } catch (_) {}
  }

  function deploymentElements(details) {
    if (details && details.dataset.scope === "page") {
      const article = details.closest("article") || document.querySelector("article");
      return article ? [article] : [];
    }
    const out = [];
    const heading = document.getElementById("deployment");
    let cur = heading ? heading.nextElementSibling : details;
    while (cur && cur.tagName !== "H2") {
      out.push(cur);
      cur = cur.nextElementSibling;
    }
    return out;
  }

  function detectTokensInRoots(roots, details) {
    const found = {
      hasIface: false,
      hasConfigRoot: false,
      hasRegistry: false,
      hasUid: false,
      hasTz: false,
    };
    const defaultRegistry = (details && details.dataset.defaultRegistry) || "ghcr.io/daemonless";
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (!root || root === details) continue;
      const codes = root.querySelectorAll("code");
      for (let j = 0; j < codes.length; j++) {
        if (details && details.contains(codes[j])) continue;
        const txt = codes[j].textContent || "";
        if (!found.hasIface && /(^|[\s="',:/(])em0(?=[\s"'.,:/);]|$)/.test(txt)) found.hasIface = true;
        if (!found.hasConfigRoot && /\/containers(?=\/|[:'"\s]|$)/.test(txt)) found.hasConfigRoot = true;
        if (!found.hasRegistry && txt.includes(defaultRegistry)) found.hasRegistry = true;
        if (!found.hasUid && /\b(?:PUID|PGID)\b/.test(txt)) found.hasUid = true;
        if (!found.hasTz && /\bTZ(?:=|\s*:\s*|=")(?:Etc\/)?UTC\b/.test(txt)) found.hasTz = true;
      }
    }
    return found;
  }

  function detectDeployHasUid(details) {
    return detectTokensInRoots(deploymentElements(details), details).hasUid;
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function makeInlineVar(kind, orig, key) {
    const titles = {
      registry: "Click to switch registry (ghcr.io/daemonless ↔ docker.io/daemonless)",
      configRoot: "Click to edit container root path",
      volPath: "Click to edit volume subpath",
      iface: "Click to edit network interface (e.g. em0, ix0, vtnet0)",
      puid: "Click to edit PUID",
      pgid: "Click to edit PGID",
      tz: "Click to edit timezone",
      port: "Click to edit host port",
    };
    const span = document.createElement("span");
    span.className = "dl-inline-var" + (kind === "registry" ? " dl-inline-registry" : "");
    span.dataset.dlVar = kind;
    span.dataset.dlOrig = orig;
    if (key) span.dataset.dlKey = key;
    span.setAttribute("role", "button");
    span.setAttribute("tabindex", "0");
    span.setAttribute("title", titles[kind] || "Click to edit");
    span.textContent = orig;
    return span;
  }

  function splitWithToken(textNodes, regex, buildNodes) {
    const out = [];
    textNodes.forEach((node) => {
      if (node.nodeType !== 3) {
        out.push(node);
        return;
      }
      const text = node.nodeValue;
      regex.lastIndex = 0;
      let last = 0;
      let m;
      let matched = false;
      while ((m = regex.exec(text))) {
        matched = true;
        if (m.index > last) out.push(document.createTextNode(text.slice(last, m.index)));
        buildNodes(m).forEach((n) => out.push(n));
        last = m.index + m[0].length;
        if (m[0].length === 0) regex.lastIndex++;
      }
      if (!matched) {
        out.push(node);
      } else if (last < text.length) {
        out.push(document.createTextNode(text.slice(last)));
      }
    });
    return out;
  }

  function decorateCodeBlock(codeEl, meta) {
    const walker = document.createTreeWalker(codeEl, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) {
      if (n.parentElement && n.parentElement.closest(".dl-inline-var")) continue;
      if (n.parentElement && n.parentElement.closest("a[id^='__codelineno-']")) continue;
      if (n.nodeValue) textNodes.push(n);
    }

    const regRe = meta.defaultRegistry ? new RegExp(escapeRegExp(meta.defaultRegistry), "g") : null;
    const rootRe = /\/containers(?:\/([^:'"\s]+))?(?=\/|[:'"\s]|$)/g;
    const ifaceRe = /(^|[\s="',:/(])(em0)(?=[\s"'.,:/);]|$)/g;
    const puidRe = meta.hasUid ? /(\bPUID(?:=|\s*:\s*|="))(1000)\b/g : null;
    const pgidRe = meta.hasUid ? /(\bPGID(?:=|\s*:\s*|="))(1000)\b/g : null;
    const tzRe = /(\bTZ(?:=|\s*:\s*|="))((?:Etc\/)?UTC)\b/g;
    const dp = meta.defaultPort ? escapeRegExp(meta.defaultPort) : "";
    const portMapRe = dp ? new RegExp("(^|\\s|-p\\s+|[\"']|-\\s+)(" + dp + ")(:" + dp + "(?=\\b|[\"']|\\s|/tcp|/udp))", "g") : null;
    const portEqRe = dp ? new RegExp("(:)(" + dp + ")(=" + dp + "\\b)", "g") : null;
    const portEnvRe = dp ? new RegExp("(\\b(?:WEB|HOST|HTTP|HTTPS|APP)_PORT=)(" + dp + ")\\b", "g") : null;

    textNodes.forEach((tn) => {
      let pieces = [tn];
      if (regRe) {
        pieces = splitWithToken(pieces, regRe, (m) => [makeInlineVar("registry", m[0])]);
      }
      pieces = splitWithToken(pieces, rootRe, (m) => {
        const res = [makeInlineVar("configRoot", "/containers")];
        if (m[1]) {
          res.push(document.createTextNode("/"));
          res.push(makeInlineVar("volPath", m[1], m[1]));
        }
        return res;
      });
      pieces = splitWithToken(pieces, ifaceRe, (m) => {
        const res = [];
        if (m[1]) res.push(document.createTextNode(m[1]));
        res.push(makeInlineVar("iface", m[2]));
        return res;
      });
      if (puidRe) {
        pieces = splitWithToken(pieces, puidRe, (m) => [
          document.createTextNode(m[1]),
          makeInlineVar("puid", m[2]),
        ]);
      }
      if (pgidRe) {
        pieces = splitWithToken(pieces, pgidRe, (m) => [
          document.createTextNode(m[1]),
          makeInlineVar("pgid", m[2]),
        ]);
      }
      pieces = splitWithToken(pieces, tzRe, (m) => [
        document.createTextNode(m[1]),
        makeInlineVar("tz", m[2]),
      ]);
      if (portMapRe) {
        pieces = splitWithToken(pieces, portMapRe, (m) => [
          document.createTextNode(m[1]),
          makeInlineVar("port", m[2]),
          document.createTextNode(m[3]),
        ]);
      }
      if (portEqRe) {
        pieces = splitWithToken(pieces, portEqRe, (m) => [
          document.createTextNode(m[1]),
          makeInlineVar("port", m[2]),
          document.createTextNode(m[3]),
        ]);
      }
      if (portEnvRe) {
        pieces = splitWithToken(pieces, portEnvRe, (m) => [
          document.createTextNode(m[1]),
          makeInlineVar("port", m[2]),
        ]);
      }

      if (pieces.length === 1 && pieces[0] === tn) return;
      const frag = document.createDocumentFragment();
      pieces.forEach((p) => frag.appendChild(p));
      if (tn.parentNode) tn.parentNode.replaceChild(frag, tn);
    });

    // Handle Pygments split-span .env blocks (e.g. <span>PUID</span><span>=</span><span>1000</span>)
    const spans = Array.from(codeEl.querySelectorAll("span"));
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (sp.classList.contains("dl-inline-var")) continue;
      const key = sp.textContent;
      let kind = null;
      let expected = null;
      if (meta.hasUid && key === "PUID") { kind = "puid"; expected = ["1000"]; }
      else if (meta.hasUid && key === "PGID") { kind = "pgid"; expected = ["1000"]; }
      else if (key === "TZ") { kind = "tz"; expected = ["UTC", "Etc/UTC"]; }
      else if (meta.defaultPort && /^(?:WEB|HOST|HTTP|HTTPS|APP)_PORT$/.test(key)) { kind = "port"; expected = [meta.defaultPort]; }
      if (!kind) continue;

      let next = sp.nextSibling;
      while (next && next.textContent.trim() === "") next = next.nextSibling;
      if (!next || !next.textContent.includes("=")) continue;
      let valNode = next.nextSibling;
      while (valNode && valNode.textContent.trim() === "") valNode = valNode.nextSibling;
      if (!valNode || (valNode.nodeType === 1 && valNode.querySelector(".dl-inline-var"))) continue;
      if (valNode.nodeType === 1 && valNode.classList.contains("dl-inline-var")) continue;

      const raw = valNode.textContent;
      const quoted = raw.startsWith('"') && raw.endsWith('"');
      const inner = quoted ? raw.slice(1, -1) : raw;
      if (!expected.includes(inner)) continue;

      const frag = document.createDocumentFragment();
      if (quoted) frag.appendChild(document.createTextNode('"'));
      frag.appendChild(makeInlineVar(kind, inner));
      if (quoted) frag.appendChild(document.createTextNode('"'));
      if (valNode.nodeType === 1) {
        valNode.textContent = "";
        valNode.appendChild(frag);
      } else if (valNode.parentNode) {
        valNode.parentNode.replaceChild(frag, valNode);
      }
    }
  }

  function applyDeployCustomizations(details) {
    const app = details.dataset.app || "";
    const defaultRegistry = details.dataset.defaultRegistry || "ghcr.io/daemonless";
    const defaultPort = details.dataset.defaultPort || "";
    const hasUid = detectDeployHasUid(details);
    const prefs = readDeployPrefs();
    const port = readAppPort(app, defaultPort);
    const volPaths = readVolPaths(app);

    const cleanRoot = (prefs.configRoot || "/containers").replace(/\/+$/, "") || "/containers";
    const cleanReg = (prefs.registry || defaultRegistry).replace(/\/+$/, "") || defaultRegistry;
    const cleanIface = (prefs.iface || "em0").trim() || "em0";
    const tzVal = (prefs.tz || "").trim();

    const cfg = {
      defaultRegistry,
      registry: cleanReg,
      configRoot: cleanRoot,
      iface: cleanIface,
      hasUid,
      puid: (prefs.puid || "1000").trim() || "1000",
      pgid: (prefs.pgid || "1000").trim() || "1000",
      tz: tzVal || "UTC",
      defaultPort,
      port: (port || defaultPort).trim() || defaultPort,
      volPaths,
    };

    const hasVolChanges = Object.keys(volPaths).length > 0;
    const isModified =
      cfg.configRoot !== "/containers" ||
      cfg.registry !== defaultRegistry ||
      cfg.iface !== "em0" ||
      (hasUid && (cfg.puid !== "1000" || cfg.pgid !== "1000")) ||
      (cfg.tz !== "UTC" && cfg.tz !== "Etc/UTC") ||
      (defaultPort && cfg.port !== defaultPort) ||
      hasVolChanges;

    details.classList.toggle("is-modified", Boolean(isModified));

    const containers = deploymentElements(details);
    containers.forEach((root) => {
      if (root === details) return;
      root.querySelectorAll("code").forEach((codeEl) => {
        if (details.contains(codeEl)) return;
        decorateCodeBlock(codeEl, { defaultRegistry, defaultPort, hasUid });
        codeEl.querySelectorAll(".dl-inline-var").forEach((el) => {
          if (el.classList.contains("is-editing")) return;
          const kind = el.dataset.dlVar;
          const orig = el.dataset.dlOrig || "";
          let nextVal = orig;
          if (kind === "registry") nextVal = cfg.registry;
          else if (kind === "configRoot") nextVal = cfg.configRoot;
          else if (kind === "volPath") nextVal = cfg.volPaths[el.dataset.dlKey] || orig;
          else if (kind === "iface") nextVal = cfg.iface;
          else if (kind === "puid") nextVal = cfg.puid;
          else if (kind === "pgid") nextVal = cfg.pgid;
          else if (kind === "tz") nextVal = cfg.tz === "UTC" ? orig : cfg.tz;
          else if (kind === "port") nextVal = cfg.port;
          if (el.textContent !== nextVal) el.textContent = nextVal;
          el.classList.toggle("is-customized", nextVal !== orig);
        });
      });
    });
  }

  function syncCustomizerInputs(details) {
    const app = details.dataset.app || "";
    const defaultRegistry = details.dataset.defaultRegistry || "ghcr.io/daemonless";
    const defaultPort = details.dataset.defaultPort || "";
    const prefs = readDeployPrefs();
    const port = readAppPort(app, defaultPort);
    details.querySelectorAll("input[data-cust-field], select[data-cust-field]").forEach((inp) => {
      const k = inp.dataset.custField;
      if (k === "port") inp.value = port;
      else if (k === "registry") inp.value = prefs.registry || defaultRegistry;
      else inp.value = prefs[k] || DEFAULT_PREFS[k] || "";
    });
  }

  function toggleInlineRegistry() {
    const details = document.querySelector("details.deploy-customizer");
    if (!details) return;
    const defaultRegistry = details.dataset.defaultRegistry || "ghcr.io/daemonless";
    const prefs = readDeployPrefs();
    const current = (prefs.registry || defaultRegistry).replace(/\/+$/, "") || defaultRegistry;
    const nextReg = current === "docker.io/daemonless" ? defaultRegistry : "docker.io/daemonless";
    prefs.registry = nextReg;
    writeDeployPrefs(prefs);
    syncCustomizerInputs(details);
    applyDeployCustomizations(details);
  }

  function startInlineEdit(span) {
    const details = document.querySelector("details.deploy-customizer");
    if (!details || span.classList.contains("is-editing")) return;

    const kind = span.dataset.dlVar;
    if (kind === "registry") {
      toggleInlineRegistry();
      return;
    }

    const app = details.dataset.app || "";
    const defaultPort = details.dataset.defaultPort || "";
    const orig = span.dataset.dlOrig || "";
    const prev = span.textContent;

    span.classList.add("is-editing");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "dl-inline-input";
    input.value = prev;
    if (kind === "puid" || kind === "pgid" || kind === "port") {
      input.setAttribute("inputmode", "numeric");
    }
    const resize = () => {
      input.size = Math.max(4, input.value.length + 1);
    };
    resize();

    const saveValue = (val) => {
      const trimmed = val.trim();
      if (kind === "volPath") {
        writeVolPath(app, span.dataset.dlKey || orig, trimmed);
      } else if (kind === "port") {
        writeAppPort(app, trimmed, defaultPort);
      } else {
        const next = readDeployPrefs();
        next[kind] = trimmed || DEFAULT_PREFS[kind] || orig;
        writeDeployPrefs(next);
      }
      syncCustomizerInputs(details);
      applyDeployCustomizations(details);
    };

    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const val = commit ? input.value : prev;
      span.classList.remove("is-editing");
      span.textContent = val.trim() || orig;
      if (commit) {
        saveValue(val);
      } else {
        applyDeployCustomizations(details);
      }
    };

    input.addEventListener("input", () => {
      resize();
      saveValue(input.value);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));

    span.textContent = "";
    span.appendChild(input);
    input.focus();
    input.select();
  }

  function ensurePageCustomizer() {
    let details = document.querySelector("details.deploy-customizer");
    if (details) return details;
    // Skip catalog index, status, homepage, and appliance hero landing pages.
    if (
      document.getElementById("fleet-grid") ||
      document.querySelector(".status-table-wrap") ||
      document.querySelector(".hero, .rp-hero") ||
      location.pathname === "/" ||
      location.pathname === "/index.html"
    ) {
      return null;
    }
    const article = document.querySelector("article.md-content__inner, article");
    if (!article) return null;
    const tokens = detectTokensInRoots([article], null);
    if (!tokens.hasIface && !tokens.hasConfigRoot && !tokens.hasRegistry && !tokens.hasUid && !tokens.hasTz) {
      return null;
    }
    details = document.createElement("details");
    details.className = "deploy-customizer";
    details.dataset.scope = "page";
    details.dataset.defaultRegistry = "ghcr.io/daemonless";
    details.innerHTML =
      '<summary>Customize Examples</summary>' +
      '<div class="deploy-customizer__body"></div>';
    const h1 = article.querySelector("h1");
    if (h1 && h1.nextSibling) {
      h1.parentNode.insertBefore(details, h1.nextSibling);
    } else if (h1) {
      h1.parentNode.appendChild(details);
    } else {
      article.insertBefore(details, article.firstChild);
    }
    return details;
  }

  function initDeployCustomizer() {
    const details = ensurePageCustomizer();
    if (!details) return;
    if (details._bound) {
      applyDeployCustomizations(details);
      return;
    }
    details._bound = true;

    const isPageScope = details.dataset.scope === "page";
    const app = details.dataset.app || "";
    const defaultRegistry = details.dataset.defaultRegistry || "ghcr.io/daemonless";
    const defaultPort = details.dataset.defaultPort || "";
    const tokens = detectTokensInRoots(deploymentElements(details), details);
    const hasUid = tokens.hasUid;
    const hasIface = tokens.hasIface;
    const prefs = readDeployPrefs();
    const port = readAppPort(app, defaultPort);

    const summary = details.querySelector("summary");
    if (summary) {
      const parts = [];
      if (hasIface) parts.push("Interface");
      if (!isPageScope || tokens.hasConfigRoot) parts.push("Paths");
      if (hasUid) parts.push("UID");
      if (defaultPort) parts.push("Ports");
      if (parts.length === 0) summary.textContent = "Customize Examples";
      else if (parts.length === 1) summary.textContent = "Customize " + parts[0];
      else summary.textContent = "Customize " + parts.slice(0, -1).join(", ") + " & " + parts[parts.length - 1];
    }

    const body = details.querySelector(".deploy-customizer__body");
    if (!body) return;

    const regOpts = REGISTRY_OPTIONS.slice();
    [defaultRegistry, prefs.registry].forEach((val) => {
      if (val && !regOpts.some((o) => o.value === val)) {
        regOpts.push({ value: val, label: val });
      }
    });

    const fields = [];
    if (hasIface) {
      fields.push({ id: "iface", label: "Network Interface", type: "text", value: prefs.iface, placeholder: "em0" });
    }
    if (!isPageScope || tokens.hasConfigRoot) {
      fields.push({ id: "configRoot", label: "Config Root", type: "text", value: prefs.configRoot, placeholder: "/containers" });
    }
    if (!isPageScope || tokens.hasRegistry) {
      fields.push({ id: "registry", label: "Registry", type: "select", value: prefs.registry || defaultRegistry, options: regOpts });
    }
    if (!isPageScope || tokens.hasTz) {
      fields.push({ id: "tz", label: "Timezone", type: "tz", value: prefs.tz, placeholder: "UTC" });
    }
    if (hasUid) {
      fields.push(
        { id: "puid", label: "PUID", type: "text", value: prefs.puid, placeholder: "1000", inputmode: "numeric" },
        { id: "pgid", label: "PGID", type: "text", value: prefs.pgid, placeholder: "1000", inputmode: "numeric" }
      );
    }
    if (defaultPort) {
      fields.push({ id: "port", label: "Host Port", type: "text", value: port, placeholder: defaultPort, inputmode: "numeric" });
    }

    body.innerHTML =
      '<div class="deploy-customizer__grid">' +
      fields.map((f) => {
        if (f.type === "select") {
          return (
            '<label class="deploy-customizer__field">' +
            '<span>' + f.label + '</span>' +
            '<select data-cust-field="' + f.id + '">' +
            f.options.map((o) =>
              '<option value="' + escapeHtml(o.value) + '"' + (o.value === f.value ? " selected" : "") + '>' + escapeHtml(o.label) + '</option>'
            ).join("") +
            '</select>' +
            '</label>'
          );
        }
        if (f.type === "tz") {
          return (
            '<div class="deploy-customizer__field deploy-customizer__field--tz">' +
            '<label for="dl-cust-tz">' + f.label + '</label>' +
            '<div class="deploy-tz-combo">' +
            '<input id="dl-cust-tz" type="text" data-cust-field="tz" value="' + escapeHtml(f.value) + '" placeholder="' + escapeHtml(f.placeholder) + '"' +
            ' autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dl-tz-menu">' +
            '<ul id="dl-tz-menu" class="deploy-tz-menu" role="listbox" hidden></ul>' +
            '</div>' +
            '</div>'
          );
        }
        return (
          '<label class="deploy-customizer__field">' +
          '<span>' + f.label + '</span>' +
          '<input type="text" data-cust-field="' + f.id + '" value="' + escapeHtml(f.value) + '" placeholder="' + escapeHtml(f.placeholder) + '"' +
          (f.inputmode ? ' inputmode="' + f.inputmode + '"' : "") + '>' +
          '</label>'
        );
      }).join("") +
      '</div>' +
      '<div class="deploy-customizer__actions">' +
      '<span class="deploy-customizer__hint">Click any underlined value in the snippets below to edit inline, or customize above.</span>' +
      '<button type="button" class="deploy-customizer__reset">Reset defaults</button>' +
      '</div>';

    const onFieldUpdate = (e) => {
      const inp = e.target.closest("input[data-cust-field], select[data-cust-field]");
      if (!inp) return;
      const key = inp.dataset.custField;
      if (key === "tz") return;
      if (key === "port") {
        writeAppPort(app, inp.value.trim(), defaultPort);
      } else {
        const next = readDeployPrefs();
        next[key] = inp.value;
        writeDeployPrefs(next);
      }
      applyDeployCustomizations(details);
    };

    body.addEventListener("input", onFieldUpdate);
    body.addEventListener("change", onFieldUpdate);

    const tzInput = body.querySelector('input[data-cust-field="tz"]');
    const tzMenu = body.querySelector("#dl-tz-menu");
    if (tzInput && tzMenu) {
      bindTimezoneCombo(details, tzInput, tzMenu);
    }

    body.querySelector(".deploy-customizer__reset").addEventListener("click", () => {
      writeDeployPrefs(DEFAULT_PREFS);
      writeAppPort(app, "", defaultPort);
      clearVolPaths(app);
      syncCustomizerInputs(details);
      applyDeployCustomizations(details);
    });

    applyDeployCustomizations(details);
  }

  function bindTimezoneCombo(details, input, menu) {
    const allZones = timezoneOptions();
    const localTz = detectLocalTimezone();
    const zoneByLower = new Map();
    allZones.forEach((tz) => zoneByLower.set(tz.toLowerCase(), tz));

    let isOpen = false;
    let activeIdx = -1;
    let filtered = [];
    let hasTyped = false;

    const norm = (s) => (s || "").toLowerCase().replace(/[\s_]+/g, "");

    const filterZones = (query) => {
      const q = norm(query);
      if (!q) return allZones.slice(0, 120);
      const starts = [];
      const contains = [];
      for (let i = 0; i < allZones.length; i++) {
        const tz = allZones[i];
        const n = norm(tz);
        if (n.startsWith(q)) starts.push(tz);
        else if (n.includes(q)) contains.push(tz);
      }
      return starts.concat(contains).slice(0, 80);
    };

    const commitZone = (tz) => {
      const next = readDeployPrefs();
      next.tz = tz;
      writeDeployPrefs(next);
      input.value = tz;
      applyDeployCustomizations(details);
    };

    const closeMenu = () => {
      if (!isOpen) return;
      isOpen = false;
      activeIdx = -1;
      menu.hidden = true;
      input.setAttribute("aria-expanded", "false");
    };

    const setActive = (idx) => {
      const items = menu.querySelectorAll("li[data-tz]");
      if (!items.length) {
        activeIdx = -1;
        return;
      }
      activeIdx = ((idx % items.length) + items.length) % items.length;
      items.forEach((el, i) => {
        const on = i === activeIdx;
        el.classList.toggle("is-active", on);
        el.setAttribute("aria-selected", on ? "true" : "false");
        if (on) el.scrollIntoView({ block: "nearest" });
      });
    };

    const renderMenu = (query) => {
      filtered = filterZones(query);
      const current = (readDeployPrefs().tz || DEFAULT_PREFS.tz).toLowerCase();
      if (!filtered.length) {
        menu.innerHTML = '<li class="deploy-tz-empty" role="option" aria-disabled="true">No matching timezone</li>';
        activeIdx = -1;
      } else {
        menu.innerHTML = filtered
          .map((tz) => {
            const isSel = tz.toLowerCase() === current;
            const badge = localTz && tz === localTz ? '<span class="deploy-tz-badge">local</span>' : "";
            return (
              '<li role="option" data-tz="' + escapeHtml(tz) + '"' +
              ' class="' + (isSel ? "is-selected" : "") + '"' +
              ' aria-selected="' + (isSel ? "true" : "false") + '">' +
              '<span>' + escapeHtml(tz) + '</span>' + badge +
              '</li>'
            );
          })
          .join("");
        const selIdx = filtered.findIndex((tz) => tz.toLowerCase() === current);
        activeIdx = selIdx >= 0 ? selIdx : 0;
        const items = menu.querySelectorAll("li[data-tz]");
        if (items[activeIdx]) items[activeIdx].classList.add("is-active");
      }
      isOpen = true;
      menu.hidden = false;
      input.setAttribute("aria-expanded", "true");
    };

    input.addEventListener("focus", () => {
      hasTyped = false;
      input.select();
      renderMenu("");
    });

    input.addEventListener("click", () => {
      if (!isOpen) {
        hasTyped = false;
        renderMenu("");
      }
    });

    input.addEventListener("input", () => {
      hasTyped = true;
      renderMenu(input.value);
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        if (!isOpen) renderMenu(hasTyped ? input.value : "");
        else setActive(activeIdx + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        if (!isOpen) renderMenu(hasTyped ? input.value : "");
        else setActive(activeIdx - 1);
      } else if (e.key === "Enter") {
        if (!isOpen) return;
        e.preventDefault();
        const exact = zoneByLower.get(input.value.trim().toLowerCase());
        const pick = (activeIdx >= 0 && filtered[activeIdx]) || exact;
        if (pick) commitZone(pick);
        else input.value = readDeployPrefs().tz || DEFAULT_PREFS.tz;
        closeMenu();
        input.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        input.value = readDeployPrefs().tz || DEFAULT_PREFS.tz;
        closeMenu();
        input.blur();
      }
    });

    menu.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-tz]");
      if (!li) return;
      e.preventDefault();
      commitZone(li.dataset.tz);
      closeMenu();
      input.blur();
    });

    input.addEventListener("blur", () => {
      const raw = input.value.trim();
      const exact = zoneByLower.get(raw.toLowerCase());
      if (exact) {
        commitZone(exact);
      } else {
        input.value = readDeployPrefs().tz || DEFAULT_PREFS.tz;
      }
      closeMenu();
    });
  }

  document.addEventListener("click", (e) => {
    const varEl = e.target.closest(".dl-inline-var");
    if (!varEl || varEl.classList.contains("is-editing")) return;
    if (window.getSelection && window.getSelection().toString()) return;
    e.preventDefault();
    startInlineEdit(varEl);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const varEl = e.target.closest(".dl-inline-var");
    if (!varEl || varEl.classList.contains("is-editing")) return;
    e.preventDefault();
    startInlineEdit(varEl);
  });

  document.addEventListener("daemonless:choices-updated", () => {
    const details = document.querySelector("details.deploy-customizer");
    if (details && details._bound) applyDeployCustomizations(details);
  });

  // ── 2. Catalog Scope, Category, Folding, Slug Search & URL Sync ────────────
  function setFleetView(view) {
    const cardsView = document.getElementById("fleet-cards-view");
    const tableView = document.getElementById("fleet-table-view");
    if (!cardsView || !tableView) return;

    const isTable = view === "table";
    cardsView.hidden = isTable;
    tableView.hidden = !isTable;

    document.querySelectorAll(".fleet-view-btn").forEach((btn) => {
      const active = btn.dataset.view === (isTable ? "table" : "cards");
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    try {
      localStorage.setItem(FLEET_VIEW_STORAGE_KEY, isTable ? "table" : "cards");
    } catch (_) {}
  }

  function itemEligibleInScope(scopesStr, partOf, scopeFilter, hasQuery) {
    const scopes = (scopesStr || "").split(/\s+/).filter(Boolean);
    if (partOf) {
      if (scopeFilter === "all") return true;
      if (hasQuery) return scopes.includes(scopeFilter);
      if (expandedParents.has(partOf)) {
        return scopeFilter === "apps" || scopeFilter === "stacks";
      }
      return false;
    }
    return scopes.includes(scopeFilter);
  }

  function syncCatalogUrl(scopeFilter, categoryFilter, rawQuery) {
    if (!document.getElementById("fleet-active-grid")) return;
    const params = new URLSearchParams(window.location.search);
    if (scopeFilter && scopeFilter !== "all") params.set("scope", scopeFilter);
    else params.delete("scope");
    if (categoryFilter && categoryFilter !== "all") params.set("category", categoryFilter);
    else params.delete("category");
    if (rawQuery) params.set("q", rawQuery);
    else params.delete("q");
    const qs = params.toString();
    const nextUrl = window.location.pathname + (qs ? "?" + qs : "") + window.location.hash;
    if (nextUrl !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(null, "", nextUrl);
    }
  }

  function updateCategoryCountsForScope(activeGrid, scopeFilter, hasQuery) {
    const catBar = document.getElementById("fleet-category-bar");
    if (!catBar || !activeGrid) return;

    if (scopeFilter === "base") {
      catBar.hidden = true;
      return;
    }
    catBar.hidden = false;

    const counts = {};
    let totalInScope = 0;
    activeGrid.querySelectorAll(".fleet-card").forEach((card) => {
      if (!itemEligibleInScope(card.dataset.scopes, card.dataset.partOf || "", scopeFilter, hasQuery)) return;
      totalInScope++;
      const c = card.dataset.category || "";
      counts[c] = (counts[c] || 0) + 1;
    });

    const activeTab = catBar.querySelector(".fleet-cat-tab.active");
    if (activeTab && activeTab.dataset.category !== "all" && !(counts[activeTab.dataset.category] > 0)) {
      catBar.querySelectorAll(".fleet-cat-tab").forEach((tab) => {
        const isAll = tab.dataset.category === "all";
        tab.classList.toggle("active", isAll);
        tab.setAttribute("aria-pressed", isAll ? "true" : "false");
      });
    }

    catBar.querySelectorAll(".fleet-cat-tab").forEach((tab) => {
      const cat = tab.dataset.category;
      const badge = tab.querySelector(".fleet-cat-count");
      if (cat === "all") {
        if (badge) badge.textContent = String(totalInScope);
        tab.hidden = false;
      } else {
        const n = counts[cat] || 0;
        if (badge) badge.textContent = String(n);
        tab.hidden = n === 0 && !tab.classList.contains("active");
      }
    });
  }

  function updateExpandButtons(scopeFilter) {
    document.querySelectorAll(".fleet-expand-btn[data-expand-parent]").forEach((btn) => {
      btn.hidden = scopeFilter === "all";
      const parent = btn.dataset.expandParent;
      const open = expandedParents.has(parent);
      const count = btn.dataset.count || "";
      const noun = btn.dataset.noun || "parts";
      btn.classList.toggle("is-open", open);
      btn.setAttribute("aria-expanded", open ? "true" : "false");
      btn.textContent = (open ? "Hide " : "+") + count + " " + noun + (open ? " ▴" : " ▾");
    });
  }

  function updateTableFilters(syncUrl = true) {
    const input = document.getElementById("image-search");
    const rawQuery = input ? input.value.trim() : "";
    const hasQuery = rawQuery.length > 0;

    const scopeBtn = document.querySelector(".fleet-scope-btn.active");
    const scopeFilter = scopeBtn ? scopeBtn.dataset.scope : "all";

    const statusChip = document.querySelector(".status-chip.active");
    const statusFilter = statusChip ? statusChip.dataset.filter : "all";
    const archChip = document.querySelector(".arch-chip.active");
    const archFilter = archChip ? archChip.dataset.arch : "all";

    const activeGrid = document.getElementById("fleet-active-grid");
    if (activeGrid) {
      updateCategoryCountsForScope(activeGrid, scopeFilter, hasQuery);
      updateExpandButtons(scopeFilter);
    }

    const catTab = document.querySelector(".fleet-cat-tab.active");
    const categoryFilter = scopeFilter === "base" ? "all" : (catTab ? catTab.dataset.category : "all");

    // 1. Update Card View (on /images/)
    let activeCardMatches = 0;
    let scopeTotal = 0;
    if (activeGrid) {
      activeGrid.querySelectorAll(".fleet-card").forEach((card) => {
        const scopeOk = itemEligibleInScope(card.dataset.scopes, card.dataset.partOf || "", scopeFilter, hasQuery);
        if (scopeOk) scopeTotal++;
        const catMatch = categoryFilter === "all" || card.dataset.category === categoryFilter;
        const textMatch = matchesFoldedQuery(card.dataset.search || card.textContent, rawQuery);
        const show = scopeOk && catMatch && textMatch;
        card.hidden = !show;
        if (show) activeCardMatches++;
      });
    }

    const depSection = document.getElementById("fleet-deprecated-cards-section");
    const depGrid = document.getElementById("fleet-deprecated-grid");
    let depCardMatches = 0;
    if (depGrid) {
      depGrid.querySelectorAll(".fleet-card").forEach((card) => {
        const scopeOk = (card.dataset.scopes || "apps all").split(/\s+/).includes(scopeFilter);
        const catMatch = categoryFilter === "all" || card.dataset.category === categoryFilter;
        const textMatch = matchesFoldedQuery(card.dataset.search || card.textContent, rawQuery);
        const show = scopeOk && catMatch && textMatch;
        card.hidden = !show;
        if (show) depCardMatches++;
      });
      if (depSection) depSection.hidden = depCardMatches === 0;
    }

    // 2. Update Table View (both /images/ and /status/)
    document.querySelectorAll(".md-content table").forEach((table) => {
      const isCatalogTable = Boolean(table.closest("#fleet-table-view"));
      const isStatusTable = Boolean(table.closest(".status-table-wrap"));
      if (!isCatalogTable && !isStatusTable) return;

      let matchCount = 0;
      table.querySelectorAll("tbody tr").forEach((row) => {
        if (isCatalogTable) {
          const meta = row.querySelector(".fleet-row-meta");
          const scopesStr = meta ? meta.dataset.scopes : "apps all";
          const partOf = meta ? (meta.dataset.partOf || "") : "";
          const cat = meta ? meta.dataset.category : "";
          const scopeOk = itemEligibleInScope(scopesStr, partOf, scopeFilter, hasQuery);
          const catMatch = categoryFilter === "all" || cat === categoryFilter;
          const searchStr = (meta ? meta.dataset.search : "") + " " + row.textContent;
          const textMatch = matchesFoldedQuery(searchStr, rawQuery);
          const show = scopeOk && catMatch && textMatch;
          row.style.display = show ? "" : "none";
          if (show) matchCount++;
          return;
        }

        const meta = row.querySelector(".row-meta");
        const hasMeta = Boolean(meta);
        const isOutdated = hasMeta ? meta.classList.contains("status-outdated") : Boolean(row.querySelector(".outdated"));
        const hasAmd64 = hasMeta ? meta.classList.contains("has-amd64") : true;
        const hasArm64 = hasMeta ? meta.classList.contains("has-arm64") : true;
        const outdatedAmd64 = hasMeta ? meta.classList.contains("outdated-amd64") : isOutdated;
        const outdatedArm64 = hasMeta ? meta.classList.contains("outdated-arm64") : isOutdated;

        let statusMatch = true;
        if (statusFilter === "outdated") {
          if (archFilter === "amd64") statusMatch = outdatedAmd64;
          else if (archFilter === "arm64") statusMatch = outdatedArm64;
          else statusMatch = isOutdated;
        } else if (statusFilter === "current") {
          if (archFilter === "amd64") statusMatch = hasAmd64 && !outdatedAmd64;
          else if (archFilter === "arm64") statusMatch = hasArm64 && !outdatedArm64;
          else statusMatch = !isOutdated;
        }

        let archMatch = true;
        if (statusFilter === "all" && archFilter !== "all") {
          if (archFilter === "amd64") archMatch = hasAmd64;
          else if (archFilter === "arm64") archMatch = hasArm64;
        }

        const searchStr = (meta ? meta.dataset.search || "" : "") + " " + row.textContent;
        const textMatch = matchesFoldedQuery(searchStr, rawQuery);
        const show = statusMatch && archMatch && textMatch;
        row.style.display = show ? "" : "none";
        if (show) matchCount++;
      });

      const header = table.previousElementSibling;
      const isFiltering = hasQuery || statusFilter !== "all" || archFilter !== "all" || categoryFilter !== "all" || scopeFilter !== "all";
      if (matchCount === 0 && isFiltering) {
        table.style.display = "none";
        if (header && (header.tagName.startsWith("H") || header.tagName === "P")) {
          header.style.display = "none";
          const prev = header.previousElementSibling;
          if (prev && prev.tagName.startsWith("H")) prev.style.display = "none";
        }
      } else {
        table.style.display = "";
        if (header && (header.tagName.startsWith("H") || header.tagName === "P")) {
          header.style.display = "";
          const prev = header.previousElementSibling;
          if (prev && prev.tagName.startsWith("H")) prev.style.display = "";
        }
      }

      if (isStatusTable) {
        const statusWrap = table.closest(".status-table-wrap");
        if (statusWrap) {
          let statusEmpty = statusWrap.querySelector("#status-empty-state");
          if (!statusEmpty) {
            statusEmpty = document.createElement("div");
            statusEmpty.id = "status-empty-state";
            statusEmpty.className = "fleet-empty-state";
            statusEmpty.hidden = true;
            statusEmpty.innerHTML = "<p></p>";
            statusWrap.appendChild(statusEmpty);
          }
          if (matchCount === 0 && isFiltering) {
            const msg = statusFilter === "outdated" && !hasQuery
              ? "All images are up to date."
              : "No matching images.";
            const p = statusEmpty.querySelector("p");
            if (p) p.textContent = msg;
            statusEmpty.hidden = false;
          } else {
            statusEmpty.hidden = true;
          }
        }
      }
    });

    // 3. Update Toolbar Heading, Count & Empty State (on /images/)
    const headingEl = document.getElementById("fleet-heading");
    const countEl = document.getElementById("fleet-count");
    const emptyEl = document.getElementById("fleet-empty-state");
    if (headingEl && countEl && activeGrid) {
      headingEl.textContent = categoryFilter === "all" ? (SCOPE_LABELS[scopeFilter] || "All Images") : categoryFilter;
      if (hasQuery || categoryFilter !== "all") {
        countEl.textContent = "Showing " + activeCardMatches + " of " + scopeTotal + " FreeBSD OCI images";
      } else {
        countEl.textContent = activeCardMatches + " FreeBSD OCI images";
      }
      if (emptyEl) {
        const emptyTitleEl = document.getElementById("fleet-empty-title");
        if (emptyTitleEl) {
          const trimmed = (rawQuery || "").trim();
          emptyTitleEl.textContent = trimmed
            ? 'No packaged image matches "' + trimmed + '" yet.'
            : "No images match your current scope and category filters.";
        }
        emptyEl.hidden = (activeCardMatches + depCardMatches) > 0;
      }
      if (syncUrl) syncCatalogUrl(scopeFilter, categoryFilter, rawQuery);
    }
  }

  function initFleetCatalog() {
    const cardsView = document.getElementById("fleet-cards-view");
    if (!cardsView) return;

    expandedParents = new Set();

    let savedView = "cards";
    try {
      savedView = localStorage.getItem(FLEET_VIEW_STORAGE_KEY) || "cards";
    } catch (_) {}
    setFleetView(savedView === "table" ? "table" : "cards");

    const params = new URLSearchParams(window.location.search);
    const urlScope = params.get("scope") || "all";
    const urlCat = params.get("category") || "all";
    const urlQuery = params.get("q") || "";

    const input = document.getElementById("image-search");
    if (input) input.value = urlQuery;

    const validScopes = Array.from(document.querySelectorAll(".fleet-scope-btn")).map((b) => b.dataset.scope);
    const activeScope = validScopes.includes(urlScope) ? urlScope : "all";
    document.querySelectorAll(".fleet-scope-btn").forEach((btn) => {
      const active = btn.dataset.scope === activeScope;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    const validCats = Array.from(document.querySelectorAll(".fleet-cat-tab")).map((t) => t.dataset.category);
    const activeCat = validCats.includes(urlCat) ? urlCat : "all";
    document.querySelectorAll(".fleet-cat-tab").forEach((tab) => {
      const active = tab.dataset.category === activeCat;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-pressed", active ? "true" : "false");
    });

    updateTableFilters(params.has("scope"));
  }

  // ── 3. Status Timestamp Humanizer ──────────────────────────────────────────
  function humanizeLastCheck() {
    const el = document.getElementById("last-check");
    if (!el || el.dataset.humanized) return;
    const then = new Date(el.getAttribute("datetime"));
    if (isNaN(then)) return;
    const mins = Math.round((Date.now() - then.getTime()) / 60000);
    let rel;
    if (mins < 1) rel = "just now";
    else if (mins < 60) rel = mins + " min ago";
    else if (mins < 1440) rel = Math.round(mins / 60) + " h ago";
    else rel = Math.round(mins / 1440) + " d ago";
    el.dataset.humanized = "1";
    el.textContent = rel + " (" + el.textContent.trim() + ")";
  }

  // ── 4. Document-Level Delegated Listeners (bound once) ─────────────────────
  document.addEventListener("input", (e) => {
    if (e.target && e.target.id === "image-search") {
      updateTableFilters(true);
    }
  });

  document.addEventListener("click", (e) => {
    const expandBtn = e.target.closest(".fleet-expand-btn[data-expand-parent]");
    if (expandBtn) {
      e.preventDefault();
      e.stopPropagation();
      const parent = expandBtn.dataset.expandParent;
      if (expandedParents.has(parent)) expandedParents.delete(parent);
      else expandedParents.add(parent);
      updateTableFilters(false);
      return;
    }

    const scopeBtn = e.target.closest(".fleet-scope-btn");
    if (scopeBtn) {
      document.querySelectorAll(".fleet-scope-btn").forEach((b) => {
        const active = b === scopeBtn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      updateTableFilters(true);
      return;
    }

    const viewBtn = e.target.closest(".fleet-view-btn");
    if (viewBtn) {
      setFleetView(viewBtn.dataset.view);
      return;
    }

    const catTab = e.target.closest(".fleet-cat-tab");
    if (catTab) {
      document.querySelectorAll(".fleet-cat-tab").forEach((tab) => {
        const active = tab === catTab;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-pressed", active ? "true" : "false");
      });
      updateTableFilters(true);
      return;
    }

    const resetBtn = e.target.closest("#fleet-reset-filters");
    if (resetBtn) {
      expandedParents.clear();
      const input = document.getElementById("image-search");
      if (input) input.value = "";
      document.querySelectorAll(".fleet-scope-btn").forEach((b) => {
        const active = b.dataset.scope === "all";
        b.classList.toggle("active", active);
        b.setAttribute("aria-pressed", active ? "true" : "false");
      });
      document.querySelectorAll(".fleet-cat-tab").forEach((tab) => {
        const active = tab.dataset.category === "all";
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-pressed", active ? "true" : "false");
      });
      updateTableFilters(true);
      return;
    }

    const statusChip = e.target.closest(".status-chip");
    if (statusChip) {
      document.querySelectorAll(".status-chip").forEach((c) => c.classList.toggle("active", c === statusChip));
      updateTableFilters(false);
      return;
    }

    const archChip = e.target.closest(".arch-chip");
    if (archChip) {
      document.querySelectorAll(".arch-chip").forEach((c) => c.classList.toggle("active", c === archChip));
      updateTableFilters(false);
    }
  });

  function onPageReady() {
    initFleetCatalog();
    initDeployCustomizer();
    humanizeLastCheck();
  }

  if (typeof document$ !== "undefined") {
    document$.subscribe(onPageReady);
  } else if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", onPageReady);
  } else {
    onPageReady();
  }
})();

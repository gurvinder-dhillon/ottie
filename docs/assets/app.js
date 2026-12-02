(function () {
  const NAV_SECTIONS = [
    {
      title: "Overview",
      tier: "Hub",
      items: [
        { title: "Documentation Hub", path: "index.html", keywords: "home overview audience paths start" }
      ]
    },
    {
      title: "Strategy & Market",
      tier: "Evergreen",
      items: [
        { title: "Product Vision", path: "strategy/product-vision.html", keywords: "vision mission personas non-goals why now" },
        { title: "MOAT & Positioning", path: "strategy/moat-and-positioning.html", keywords: "moat uipath power automate browser-use competitive" },
        { title: "Usage & Extensibility", path: "strategy/usage-and-extensibility.html", keywords: "usage journeys sap plugin temporal airflow adk" },
        { title: "GTM & Community", path: "strategy/gtm-and-community.html", keywords: "market contributions adoption investors open source" }
      ]
    },
    {
      title: "Product",
      tier: "Stable",
      items: [
        { title: "Features & Capabilities", path: "product/features-and-capabilities.html", keywords: "CAP features sdk locators self-healing queues vault hitl" }
      ]
    },
    {
      title: "Architecture",
      tier: "Living",
      items: [
        { title: "System Architecture", path: "architecture/system-architecture.html", keywords: "two-plane kernel control plane journal mcp healing" },
        { title: "Plugin & SDK Design", path: "architecture/plugin-and-sdk-design.html", keywords: "definePlugin DriverProvider UiNode json-rpc stdio sap python typescript sdk" },
        { title: "Reference Libraries", path: "architecture/reference-libraries.html", keywords: "playwright agent-desktop cua terminator platynui pyjab licenses" },
        { title: "Threat Model", path: "architecture/threat-model.html", keywords: "security secrets mcp prompt injection plugins redaction" },
        { title: "ADR-001: Core Runtime", path: "architecture/adr/ADR-001-core-runtime-and-plugins.html", keywords: "adr typescript playwright model latency python" },
        { title: "ADR-002: Repo Structure", path: "architecture/adr/ADR-002-initial-repo-structure.html", keywords: "adr monorepo folder structure packages plugins fixtures" },
        { title: "ADR-003: Plugin Model", path: "architecture/adr/ADR-003-single-plugin-model.html", keywords: "adr plugin definePlugin stdio in-process disposal hooks" },
        { title: "ADR-004: Step Contract", path: "architecture/adr/ADR-004-step-execution-contract.html", keywords: "adr durable journal at-least-once idempotency check resume" },
        { title: "ADR-005: Lockfile Format", path: "architecture/adr/ADR-005-lockfile-format.html", keywords: "adr lockfile fingerprint healing keys merge" },
        { title: "ADR-006: Replaceable Services", path: "architecture/adr/ADR-006-replaceable-services.html", keywords: "adr plugin services registry activities packs ecosystem cordis workflow temporal airflow" }
      ]
    },
    {
      title: "SDLC & Delivery",
      tier: "Internal",
      items: [
        { title: "SDLC Hub & Governance", path: "sdlc/index.html", keywords: "sdlc github issues milestones labels traceability workflow" },
        { title: "Testing & Proof", path: "sdlc/testing-and-proof.html", keywords: "testing definition of done proof ci tck fixtures evals" },
        { title: "Phased Roadmap & Tasks", path: "sdlc/roadmap.html", keywords: "phases tasks gate spikes PH0 PH1 PH2 PH3 PH4 exit tests" },
        { title: "PRD Template", path: "sdlc/requirements/_template-prd.html", keywords: "prd requirement template FR NFR proof plan" }
      ]
    },
    {
      title: "Research",
      tier: "Archive",
      items: [
        { title: "Code-First RPA Blueprint", path: "research/code-first-rpa-blueprint.html", keywords: "research landscape uipath robocorp sources build fork" }
      ]
    }
  ];

  const root = document.body.getAttribute("data-root") || ".";
  const currentPath = document.body.getAttribute("data-page") || "";

  function rel(p) {
    if (root === "." || root === "") return p;
    return root.replace(/\/$/, "") + "/" + p;
  }

  // Theme initialization
  const savedTheme = localStorage.getItem("tw-docs-theme");
  if (savedTheme === "dark" || (!savedTheme && window.matchMedia("(prefers-color-scheme: dark)").matches)) {
    document.documentElement.setAttribute("data-theme", "dark");
  }

  // Render Topbar
  const topbar = document.createElement("header");
  topbar.className = "topbar";
  topbar.innerHTML = `
    <div class="topbar-left">
      <button class="btn-icon mobile-menu-btn" id="tw-menu-btn" aria-label="Toggle menu">☰</button>
      <a class="brand" href="${rel("index.html")}">
        <span class="brand-mark">T</span>
        <span>Taskwright</span>
        <span class="brand-tag">Docs</span>
      </a>
    </div>
    <div class="topbar-actions">
      <button class="btn-icon" id="tw-search-btn" title="Search docs (Cmd/Ctrl+K)">🔍 Search <kbd style="opacity:.65;font-size:11px">⌘K</kbd></button>
      <button class="btn-icon" id="tw-print-btn" title="Print or Save as PDF">🖨 PDF</button>
      <button class="btn-icon" id="tw-theme-btn" title="Toggle theme">◐ Theme</button>
    </div>
  `;

  // Render Sidebar
  const sidebar = document.createElement("aside");
  sidebar.className = "sidebar";
  sidebar.id = "tw-sidebar";
  sidebar.innerHTML = NAV_SECTIONS.map(sec => `
    <div class="nav-group">
      <div class="nav-group-title">
        <span>${sec.title}</span>
        <span class="nav-tier-pill">${sec.tier}</span>
      </div>
      ${sec.items.map(item => `
        <a class="nav-link ${item.path === currentPath ? "active" : ""}" href="${rel(item.path)}">${item.title}</a>
      `).join("")}
    </div>
  `).join("");

  // Wrap existing <main class="content">
  const content = document.querySelector("main.content");
  if (content) {
    const layout = document.createElement("div");
    layout.className = "layout";
    const mainWrap = document.createElement("div");
    mainWrap.className = "main-wrap";

    // Auto-build right TOC from h2/h3
    const tocRail = document.createElement("aside");
    tocRail.className = "toc-rail";
    const headings = Array.from(content.querySelectorAll("h2, h3"));
    if (headings.length > 0) {
      headings.forEach((h, i) => {
        if (!h.id) {
          h.id = "sec-" + i + "-" + h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
        }
      });
      tocRail.innerHTML = `
        <div class="toc-title">On this page</div>
        <ul class="toc-list">
          ${headings.map(h => `
            <li><a href="#${h.id}" class="${h.tagName === "H3" ? "toc-h3" : ""}">${h.textContent}</a></li>
          `).join("")}
        </ul>
      `;
    }

    content.parentNode.insertBefore(layout, content);
    layout.appendChild(sidebar);
    mainWrap.appendChild(content);
    mainWrap.appendChild(tocRail);
    layout.appendChild(mainWrap);
    document.body.insertBefore(topbar, layout);
  }

  // Search Modal
  const allItems = NAV_SECTIONS.flatMap(s => s.items.map(i => ({ ...i, group: s.title })));
  const backdrop = document.createElement("div");
  backdrop.className = "search-backdrop";
  backdrop.innerHTML = `
    <div class="search-modal">
      <input class="search-input" id="tw-search-input" type="text" placeholder="Jump to any Taskwright doc (e.g., moat, sap, plugin, roadmap, ADR)..." />
      <div class="search-results" id="tw-search-results"></div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const searchInput = document.getElementById("tw-search-input");
  const searchResults = document.getElementById("tw-search-results");

  function renderSearch(q) {
    const query = (q || "").trim().toLowerCase();
    const matches = allItems.filter(i =>
      !query ||
      i.title.toLowerCase().includes(query) ||
      i.group.toLowerCase().includes(query) ||
      i.keywords.toLowerCase().includes(query)
    );
    searchResults.innerHTML = matches.length
      ? matches.map(i => `
          <a class="search-item" href="${rel(i.path)}">
            <div class="search-item-title">${i.title}</div>
            <div class="search-item-sub">${i.group} · ${i.path}</div>
          </a>
        `).join("")
      : `<div style="padding:16px;color:var(--text-subtle);font-size:13px;">No matching documents.</div>`;
  }

  function openSearch() {
    backdrop.classList.add("open");
    renderSearch("");
    setTimeout(() => searchInput.focus(), 20);
  }
  function closeSearch() { backdrop.classList.remove("open"); }

  document.getElementById("tw-search-btn")?.addEventListener("click", openSearch);
  backdrop.addEventListener("click", e => { if (e.target === backdrop) closeSearch(); });
  searchInput?.addEventListener("input", e => renderSearch(e.target.value));
  document.addEventListener("keydown", e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openSearch();
    } else if (e.key === "Escape") {
      closeSearch();
    }
  });

  // Theme & Print & Mobile menu
  document.getElementById("tw-theme-btn")?.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("tw-docs-theme", next);
  });
  document.getElementById("tw-print-btn")?.addEventListener("click", () => window.print());
  document.getElementById("tw-menu-btn")?.addEventListener("click", () => {
    sidebar.classList.toggle("open");
  });

  // Copy buttons on code blocks
  document.querySelectorAll("pre").forEach(pre => {
    const btn = document.createElement("button");
    btn.className = "copy-btn";
    btn.textContent = "Copy";
    btn.addEventListener("click", () => {
      navigator.clipboard?.writeText(pre.innerText.replace(/^Copy\n?/, "")).then(() => {
        btn.textContent = "Copied";
        setTimeout(() => (btn.textContent = "Copy"), 1400);
      });
    });
    pre.appendChild(btn);
  });

  // Optional Mermaid rendering if diagrams exist
  if (document.querySelector(".mermaid")) {
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js";
    script.onload = () => {
      const isDark = document.documentElement.getAttribute("data-theme") === "dark";
      window.mermaid.initialize({
        startOnLoad: true,
        theme: isDark ? "dark" : "default",
        securityLevel: "loose",
        flowchart: { curve: "basis" }
      });
      window.mermaid.run();
    };
    document.head.appendChild(script);
  }
})();

import { withMermaid } from "vitepress-plugin-mermaid";

export default withMermaid({
  title: "Ottie Docs",
  description:
    "Open-source, code-first, AI-native RPA — architecture, ADRs, roadmap and delivery docs.",
  ignoreDeadLinks: false,
  lastUpdated: false,
  themeConfig: {
    siteTitle: "Ottie Docs",
    search: {
      provider: "local",
    },
    nav: [
      { text: "Strategy", link: "/strategy/product-vision" },
      { text: "Architecture", link: "/architecture/system-architecture" },
      { text: "ADRs", link: "/architecture/adr/ADR-001-core-runtime-and-plugins" },
      { text: "Roadmap", link: "/sdlc/roadmap" },
    ],
    socialLinks: [
      { icon: "github", link: "https://github.com/gurvinder-dhillon/ottie" },
    ],
    sidebar: [
      {
        text: "Overview",
        items: [{ text: "Documentation Hub", link: "/" }],
      },
      {
        text: "Strategy & Market",
        items: [
          { text: "Product Vision", link: "/strategy/product-vision" },
          { text: "MOAT & Positioning", link: "/strategy/moat-and-positioning" },
          { text: "Usage & Extensibility", link: "/strategy/usage-and-extensibility" },
          { text: "GTM & Community", link: "/strategy/gtm-and-community" },
        ],
      },
      {
        text: "Product",
        items: [
          { text: "Features & Capabilities", link: "/product/features-and-capabilities" },
        ],
      },
      {
        text: "Architecture",
        items: [
          { text: "System Architecture", link: "/architecture/system-architecture" },
          { text: "Plugin & SDK Design", link: "/architecture/plugin-and-sdk-design" },
          { text: "Reference Libraries", link: "/architecture/reference-libraries" },
          { text: "Desktop Capability Matrix", link: "/architecture/desktop-capability-matrix" },
          { text: "Threat Model", link: "/architecture/threat-model" },
          {
            text: "ADR-001: Core Runtime",
            link: "/architecture/adr/ADR-001-core-runtime-and-plugins",
          },
          {
            text: "ADR-002: Repo Structure",
            link: "/architecture/adr/ADR-002-initial-repo-structure",
          },
          {
            text: "ADR-003: Plugin Model",
            link: "/architecture/adr/ADR-003-single-plugin-model",
          },
          {
            text: "ADR-004: Step Contract",
            link: "/architecture/adr/ADR-004-step-execution-contract",
          },
          {
            text: "ADR-005: Lockfile Format",
            link: "/architecture/adr/ADR-005-lockfile-format",
          },
          {
            text: "ADR-006: Replaceable Services",
            link: "/architecture/adr/ADR-006-replaceable-services",
          },
          {
            text: "ADR-007: Scale-Out & Operations",
            link: "/architecture/adr/ADR-007-scale-out-and-operations",
          },
          { text: "ADR-008: Rename to Ottie", link: "/architecture/adr/ADR-008-rename-to-ottie" },
        ],
      },
      {
        text: "Guides",
        items: [
          { text: "Install Ottie", link: "/guides/install" },
          { text: "From Playwright to Ottie", link: "/guides/from-playwright" },
          { text: "Library mode and UiPath", link: "/guides/library-mode" },
          { text: "AI steps and model providers", link: "/guides/ai-steps" },
          { text: "Use from your orchestrator", link: "/guides/orchestrators" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "TypeScript SDK API", link: "/reference/sdk" },
          { text: "Trace Bundle Format", link: "/reference/trace-bundle" },
          { text: "Release Supply Chain", link: "/reference/supply-chain" },
        ],
      },
      {
        text: "SDLC & Delivery",
        items: [
          { text: "SDLC Hub & Governance", link: "/sdlc/" },
          { text: "Testing & Proof", link: "/sdlc/testing-and-proof" },
          { text: "Phased Roadmap & Tasks", link: "/sdlc/roadmap" },
          { text: "Releasing", link: "/sdlc/releasing" },
          { text: "PRD Template", link: "/sdlc/requirements/_template-prd" },
        ],
      },
      {
        text: "Research",
        items: [
          {
            text: "Code-First RPA Blueprint",
            link: "/research/code-first-rpa-blueprint",
          },
        ],
      },
    ],
    outline: [2, 3],
  },
  mermaid: {},
});

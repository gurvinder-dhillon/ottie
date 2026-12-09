import { withMermaid } from "vitepress-plugin-mermaid";
import { writeLlmsFiles } from "./llms.mjs";

// Two audiences, two sidebars: people who use Ottie (Getting started, Concepts, Coding agents, Guides, Reference) and people who
// build it (Project: strategy, architecture, ADRs, delivery). check-docs.mjs reads every `link:` in these lists.

const docsSidebar = [
  {
    text: "Getting started",
    items: [
      { text: "Introduction", link: "/getting-started/introduction" },
      { text: "Installation", link: "/getting-started/installation" },
      { text: "Quickstart", link: "/getting-started/quickstart" },
    ],
  },
  {
    text: "Core concepts",
    items: [
      { text: "Overview", link: "/concepts/" },
      { text: "Flows and steps", link: "/concepts/flows-and-steps" },
      { text: "Pages, apps and locators", link: "/concepts/targets-and-locators" },
      { text: "Secrets", link: "/concepts/secrets" },
      { text: "Healing and lockfiles", link: "/concepts/healing" },
      { text: "Runs and traces", link: "/concepts/runs-and-traces" },
      { text: "Plugins and configuration", link: "/concepts/plugins-and-configuration" },
    ],
  },
  {
    text: "Coding agents",
    items: [
      { text: "Ottie and coding agents", link: "/agents/" },
      { text: "MCP server", link: "/agents/mcp" },
      { text: "Agent skills", link: "/agents/skills" },
    ],
  },
  {
    text: "Guides",
    items: [
      { text: "Automate a website", link: "/guides/web" },
      { text: "Automate a desktop app", link: "/guides/desktop" },
      { text: "Automate a Java app", link: "/guides/java" },
      { text: "APIs, documents, Excel, email", link: "/guides/apis-and-data" },
      { text: "AI steps and model providers", link: "/guides/ai-steps" },
      { text: "Manage secrets", link: "/guides/secrets" },
      { text: "Test your flows", link: "/guides/testing" },
      { text: "Debug and repair a run", link: "/guides/debugging" },
      { text: "Survive UI changes", link: "/guides/healing" },
      { text: "Run in production", link: "/guides/production" },
      { text: "Write flows in Python", link: "/guides/python" },
      { text: "From Playwright to Ottie", link: "/guides/from-playwright" },
      { text: "Library mode and UiPath", link: "/guides/library-mode" },
      { text: "Use from your orchestrator", link: "/guides/orchestrators" },
    ],
  },
  {
    text: "Reference",
    items: [
      { text: "CLI", link: "/reference/cli" },
      { text: "Configuration", link: "/reference/configuration" },
      { text: "Environment variables", link: "/reference/environment-variables" },
      { text: "TypeScript SDK API", link: "/reference/sdk" },
      { text: "Python SDK API", link: "/reference/python" },
      { text: "Trace bundle format", link: "/reference/trace-bundle" },
      { text: "Release supply chain", link: "/reference/supply-chain" },
    ],
  },
];

const projectSidebar = [
  {
    text: "Project",
    items: [{ text: "Overview", link: "/project/" }],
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
    items: [{ text: "Features & Capabilities", link: "/product/features-and-capabilities" }],
  },
  {
    text: "Architecture",
    items: [
      { text: "System Architecture", link: "/architecture/system-architecture" },
      { text: "Plugin & SDK Design", link: "/architecture/plugin-and-sdk-design" },
      { text: "Reference Libraries", link: "/architecture/reference-libraries" },
      { text: "Desktop Capability Matrix", link: "/architecture/desktop-capability-matrix" },
      { text: "Threat Model", link: "/architecture/threat-model" },
      { text: "ADR-001: Core Runtime", link: "/architecture/adr/ADR-001-core-runtime-and-plugins" },
      { text: "ADR-002: Repo Structure", link: "/architecture/adr/ADR-002-initial-repo-structure" },
      { text: "ADR-003: Plugin Model", link: "/architecture/adr/ADR-003-single-plugin-model" },
      { text: "ADR-004: Step Contract", link: "/architecture/adr/ADR-004-step-execution-contract" },
      { text: "ADR-005: Lockfile Format", link: "/architecture/adr/ADR-005-lockfile-format" },
      { text: "ADR-006: Replaceable Services", link: "/architecture/adr/ADR-006-replaceable-services" },
      { text: "ADR-007: Scale-Out & Operations", link: "/architecture/adr/ADR-007-scale-out-and-operations" },
      { text: "ADR-008: Rename to Ottie", link: "/architecture/adr/ADR-008-rename-to-ottie" },
      { text: "ADR-009: Function-Style Steps", link: "/architecture/adr/ADR-009-function-style-steps" },
    ],
  },
  {
    text: "SDLC & Delivery",
    items: [
      { text: "SDLC Hub & Governance", link: "/sdlc/" },
      { text: "Testing & Proof", link: "/sdlc/testing-and-proof" },
      { text: "Releasing", link: "/sdlc/releasing" },
      { text: "Phased Roadmap & Tasks", link: "/sdlc/roadmap" },
      { text: "PRD Template", link: "/sdlc/requirements/_template-prd" },
    ],
  },
  {
    text: "Research",
    items: [{ text: "Code-First RPA Blueprint", link: "/research/code-first-rpa-blueprint" }],
  },
];

export default withMermaid({
  title: "Ottie",
  description:
    "Open-source RPA your coding agent builds and maintains: a code-first alternative to UiPath, Automation Anywhere and Power Automate, for web, desktop, APIs, documents, Excel and email.",
  ignoreDeadLinks: false,
  // llms.txt, llms-full.txt and the Markdown of each user page, for coding agents (PH1-T46).
  buildEnd: (site) => writeLlmsFiles(site.srcDir, site.outDir),
  lastUpdated: false,
  themeConfig: {
    siteTitle: "Ottie",
    search: {
      provider: "local",
    },
    nav: [
      { text: "Docs", link: "/getting-started/introduction", activeMatch: "^/(getting-started|concepts)/" },
      { text: "Coding agents", link: "/agents/", activeMatch: "^/agents/" },
      { text: "Guides", link: "/guides/web", activeMatch: "^/guides/" },
      { text: "Reference", link: "/reference/cli", activeMatch: "^/reference/" },
      { text: "Project", link: "/project/", activeMatch: "^/(project|strategy|product|architecture|sdlc|research)/" },
    ],
    socialLinks: [{ icon: "github", link: "https://github.com/gurvinder-dhillon/ottie" }],
    sidebar: {
      "/project/": projectSidebar,
      "/strategy/": projectSidebar,
      "/product/": projectSidebar,
      "/architecture/": projectSidebar,
      "/sdlc/": projectSidebar,
      "/research/": projectSidebar,
      "/": docsSidebar,
    },
    outline: [2, 3],
    footer: {
      message: "Released under the Apache-2.0 licence. Pre-alpha: interfaces may still change.",
    },
  },
  mermaid: {},
});

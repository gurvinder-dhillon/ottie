# Security Policy

## Reporting a Vulnerability

**Do not report security vulnerabilities through public GitHub issues.**

Please use GitHub's private vulnerability reporting feature (**Security → Advisories → Report a vulnerability**) on `gurvinder-dhillon/taskwright`.

Include:

- Description of the issue and affected package(s) or plugin(s)
- Steps to reproduce or a minimal proof of concept
- Any suggested mitigation

We aim to acknowledge reports within 3 business days and coordinate a fix before public disclosure.

## Security Model & Scope

Taskwright's threat model is documented in `docs/architecture/threat-model.html`. Key invariants:

- **Secrets below the model:** Flows hold secret references only; secrets are injected at the driver and masked from logs, traces, snapshots, and lockfiles.
- **Trusted plugins:** Out-of-process stdio plugins execute with the worker's OS permissions and must be explicitly pinned in configuration.
- **No silent production lockfile rewrites:** Healed locators in production never overwrite committed lockfiles without review.
- **Permissive core dependencies:** Core packages only use permissive licences (Apache-2.0, MIT, BSD, ISC).

# Security Policy

## Supported Versions

We actively maintain the latest version on the `main` branch. Security fixes are applied there first.

| Version | Supported |
| ------- | --------- |
| `main` and the latest `v*` tag | Yes |
| Older tags | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you find a vulnerability in Orbitron, report it privately:

1. **[Open a GitHub Private Vulnerability Report](../../security/advisories/new)** — this is the preferred channel and keeps disclosure private until a fix is released.
2. Alternatively, contact the repository owner directly via their [GitHub profile](https://github.com/bugrasurucu).
3. Include a description of the vulnerability, steps to reproduce, and potential impact.
4. Allow reasonable time (up to 90 days) for the issue to be assessed and patched before public disclosure.

You will get an acknowledgement within a few days and updates until a fix is released.

## Security Best Practices

- Never commit secrets, API keys, or credentials to the repository.
- Use the provided `.env.example` as a template; keep your `.env` file local and out of version control.
- Keep dependencies up to date and review Dependabot alerts regularly.

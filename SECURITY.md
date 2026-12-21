# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report potential issues privately via GitHub Security Advisories (**Security → Report a vulnerability**). Include:

- A clear description of the issue and its potential impact.
- Minimal reproduction steps or a proof of concept.
- Affected version and environment details.

## Built-in Safety Practices

- **Repository Hygiene Gate**: run `npm run check:hygiene` (and CI with `--no-local-blocklist`) to catch accidental API keys, private keys, JWT literals, private IPv4 ranges, and private collaboration URLs before committing.
- **Controlled Write Safety**: write-operation test cases are gated by risk classification (`A1`–`A4`), explicit operator confirmation, post-action state readback, and automatic restoration.
- **Report Sanitization**: exported HTML reports escape untrusted output, inline screenshots without external CDN links, and redact sensitive numeric identifiers.

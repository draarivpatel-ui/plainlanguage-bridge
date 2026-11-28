# Security policy

## Reporting a vulnerability

Use the private GitHub Security Advisory form at [Report a vulnerability](https://github.com/draarivpatel-ui/plainlanguage-bridge/security/advisories/new). Do not open a public issue, pull request or discussion with exploit details.

Never include a live secret, token, cookie, private key, victim hostname or proprietary payload in a report. Use synthetic values and redacted transcripts.

## Supported versions

| Version | Status |
| --- | --- |
| latest `main` | Supported |

Security fixes are applied to the latest state of the default branch.

## Scope

This policy covers the static PlainLanguage Bridge browser application, including notice extraction, readability analysis, source grounding, translation output, privacy redaction, local model adapter boundaries, report rendering and browser persistence.

In scope:

- A cross-site scripting or HTML injection path through notice text, extracted content, translated output, source sentences or report output.
- A privacy redaction or local-model boundary flaw that sends unredacted personal data to a model endpoint or misrepresents where text was processed.
- A source-grounding or serialization flaw that bypasses validation, fabricates evidence in exported output, or executes attacker-controlled code.
- A report export or print escaping flaw that makes generated output execute a formula or script when opened.
- A browser persistence flaw that sends notice data off the device without the documented local processing boundary.

Out of scope:

- Browser vulnerabilities, operating system compromise or physical access to the machine.
- Damage caused by modified copies of the static application that do not come from this repository.
- The accuracy limits of readability, translation or local-model output, unless a report shows a specific validation, grounding or output integrity failure.

## Coordinated disclosure

- Acknowledgment: within 3 business days.
- Initial triage: within 14 calendar days.
- Fix or mitigation target: within 90 calendar days for confirmed reports.
- Coordinated public disclosure: up to 90 days by default, adjusted by mutual agreement when exploitation or user risk requires a different date.

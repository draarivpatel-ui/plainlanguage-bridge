# PlainLanguage Bridge Devpost Submission

## Elevator pitch

PlainLanguage Bridge turns dense school and community notices into plain English or Spanish, then ties every action, date, document and contact back to the exact source sentence. It is privacy-first: the rule-based baseline runs locally, personal details can be redacted before analysis, and unverifiable claims are quarantined instead of presented as fact.

## Links

- Live Demo: https://aariv.xyz/plainlanguage-bridge/
- Repository: https://github.com/draarivpatel-ui/plainlanguage-bridge

## 60-second judge demo script

1. **0-8 s:** Open the live demo. Point to the `English` and `Español` buttons and the persistent warning, "Check the original notice before acting."
2. **8-20 s:** In `Sample notice`, choose `Library Teen Coding Workshop Registration`, click `Load sample`, keep `Offline Rule-Based Baseline: No AI Model Connected` selected, and click `Simplify notice`.
3. **20-35 s:** In `Plain-language reading`, point to the `Engine` badge, the grounded-item count, and the `What to do`, `Dates and deadlines`, `Documents`, and `Contacts` sections.
4. **35-43 s:** Click a `Source S#` badge. The matching sentence is highlighted in `Original notice, numbered`, showing that the checklist is grounded rather than free-floating text.
5. **43-50 s:** Point to `Missing or uncertain`: this sample states that the notice does not say whether it costs money. Explain that claims failing quote, date, number, URL, or negation checks move to `Unverified / Cannot Verify From Source`.
6. **50-56 s:** Click `Try the privacy check`; the `Personal details found` panel appears. Click `Redact Detected Personal Details` and point out the masked redaction tokens before analysis.
7. **56-60 s:** Click `Run self-test` and point to the eight in-page checks covering redaction, grounding, malformed output, loopback refusal, empty input, sample parity, and language parity.

## Inspiration

Families can miss a deadline, required form, or free service because an official notice is long, formal, or available only in one language. The project started from a simple question: what if a reading aid never asked families to trust a summary unless it could show exactly where each claim came from?

## What it does

PlainLanguage Bridge accepts a pasted public notice and produces a short plain-language summary, an action checklist, dates and deadlines, required documents, contacts, and a missing-or-uncertain panel. Every item carries a `Source S#` badge that highlights the exact sentence in the numbered original. The interface and one-page printable summary work in English and Spanish.

The default offline rule-based baseline runs entirely in the page. Optional on-device browser model and local Ollama paths are clearly labelled, and a failed model run shows an error rather than silently falling back. The personal-details gate can redact emails, phone numbers, IDs, addresses, dates of birth, and names before analysis. The grounding verifier quarantines claims whose quotes, numbers, dates, emails, URLs, or negation do not match the cited source sentence.

## How we built it

The app is a zero-dependency static site written with ES modules, strict CSP headers, system fonts, and no build step. `js/baseline-extractor.mjs` performs the offline extraction, `js/grounding.mjs` verifies source support, `js/pii-guard.mjs` scans and redacts personal details, `js/i18n.mjs` carries the English and Spanish interface strings, and `js/ai-adapter.mjs` isolates the optional browser-model and loopback-Ollama adapters. The printable summary is generated as a separate one-page sheet.

## Challenges

The hardest problem was preventing plausible but unsupported text from becoming a checklist item. The verifier checks quotes and critical tokens, handles whole dates, URL paths, weekdays, months, negation, and Spanish forms, and moves failures to a quarantine panel. Other challenges included distinguishing personal details from public office contacts, keeping prohibited instructions from becoming affirmative actions, making citation highlighting keyboard-accessible, and fitting a faithful summary on one printed page.

## Accomplishments

The project ships a working zero-install baseline, bilingual UI text, eight purpose-written sample notices, sentence-level citation highlighting, a privacy redaction flow, strict local-only networking rules, and a printable output path. The repository includes a 433-test unit suite, an eight-check in-page self-test, and a 143-check browser audit described in the README, all aimed at keeping claims honest and reproducible.

## What we learned

A reading aid can be useful without pretending to understand everything. Explicitly showing missing information, source sentences, engine identity, and unverifiable claims is more trustworthy than a polished summary alone. We also learned that small details such as date reconstruction, negation scope, public office contact handling, and print layout determine whether a civic tool is safe to use.

## What's next

Run the optional local-model path against real locally hosted models using synthetic notices, conduct moderated user testing with families and school staff, expand the rule-based baseline beyond English notices, add more notice types, and measure whether readers find deadlines and required forms faster than with the original documents.

## AI-assistance disclosure

The author used AI coding assistance to draft and edit implementation and documentation artifacts. The author reviewed the final code and text, and the verification claims are limited to the automated checks and scope documented in the repository.

## Exact local test command

```bash
npm test
```

`npm test` expands to `node --test --test-concurrency=1 tests/*.test.mjs`. The repository also documents `node scripts/verify-test-counts.mjs` for README count verification and `node tests/browser-audit.mjs` for the headless-browser audit.

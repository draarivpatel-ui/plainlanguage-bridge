# PlainLanguage Bridge

A privacy-first reading aid that turns dense public school and community notices into plain English or Spanish, and ties every claim it shows to the exact sentence in the original notice.

- **Live Demo:** [https://aariv.xyz/plainlanguage-bridge/](https://aariv.xyz/plainlanguage-bridge/)
- **Repository:** [https://github.com/draarivpatel-ui/plainlanguage-bridge](https://github.com/draarivpatel-ui/plainlanguage-bridge)
- **Devpost submission draft:** [`DEVPOST_SUBMISSION.md`](DEVPOST_SUBMISSION.md)

Families often miss a deadline, a form or a free service because an official notice is long, formal, or only in one language. PlainLanguage Bridge reads a pasted notice and returns:

1. A short plain-language summary.
2. An action checklist: what to do, dates and deadlines, documents, and contacts.
3. A missing or uncertain panel that names what the notice does not say (deadline, cost, contact, who can take part, location) and any claim that could not be matched to the source.
4. A one-page printable summary in English or Spanish.

Every item carries a `Source S#` badge. Clicking it highlights that sentence in the numbered original. The banner `Check the original notice before acting. Simplifications are reading aids, not official district or legal advice.` stays on screen and on paper.

## Quick start

No install, no build, no dependencies. Node 20 or newer to serve the page and run the unit tests; Node 22 or newer for the browser audit, which uses the built-in `WebSocket`.

```
node scripts/serve.mjs
```

Then open http://127.0.0.1:8740/ . The server binds to 127.0.0.1 only. Opening `index.html` straight from the file system shows a notice asking for the server, because browsers do not load ES modules from `file://`.

## Reading engines and what each one really is

The badge on every result comes from the result itself, not from the control that was picked.

| Engine | What runs | Where data goes |
| --- | --- | --- |
| Offline Rule-Based Baseline: No AI Model Connected | Fixed keyword and pattern rules in `js/baseline-extractor.mjs`. No model of any kind. | Nowhere. It runs in the page. |
| On-device browser AI | Chrome's built-in model through the Prompt API (`LanguageModel`), used only when the browser reports it available. A model download needs an explicit choice. | Stays in the browser on this device. |
| Local Ollama model | Any model the user runs with Ollama, called at `http://127.0.0.1:11434` or `http://localhost:11434` after the user clicks Connect Local Model. | Transport is restricted to loopback. Any other host, port, scheme, path, user name or lookalike host is refused before a request is made, the page CSP allows only those two origins, and cloud-tagged or remote-proxied model names are refused. Users should still verify that their own Ollama configuration does not proxy generation to a remote host. |

The baseline is the default so the page works with nothing installed. It is labelled as rule-based everywhere, in both languages, and it never claims to be AI. It cannot translate free text: in Spanish it writes Spanish labels and dates around the notice's original sentences and says so on screen.

A failed, unreachable or malformed model run shows an error and nothing else. There is no silent fallback to the baseline.

## Safeguards

**Personal details gate** (`js/pii-guard.mjs`). Before any analysis the page scans for emails, phone numbers, dates of birth (only with birth context, so deadlines are not flagged), student, account and case IDs, street addresses, and labelled names. Each finding is listed with a masked preview. Personal ones are pre-checked; office phones, help-desk emails and public pickup addresses are left unchecked because the reader needs them. `Redact Detected Personal Details` replaces checked items with `[REDACTED_EMAIL]`, `[REDACTED_PHONE]`, `[REDACTED_ID]`, `[REDACTED_ADDRESS]`, `[REDACTED_DOB]` or `[REDACTED_NAME]`. Analysis is blocked while any checked item remains, consent is keyed to the exact matched value and type rather than its position, and the text is scanned again immediately before redaction and before model dispatch. The automated scan is a safety aid, not proof that a notice is free of personal details. The model engines also refuse text that still holds unreviewed personal details. A reader who deliberately unchecks a detail they judge to be public can still send it to a local model; that choice is theirs. The redacted text is the one string that is displayed, numbered, sent and verified.

**Grounding verifier** (`js/grounding.mjs`). Model output and baseline output go through the same check. Every action, deadline, document and contact must cite a sentence number and quote at least 3 words that appear in that sentence. Every number, complete currency amount, month, weekday, exact email and exact web address including its path in the claim must also appear in the cited sentence. Complete month, day and year dates must match as a whole rather than borrowing a year from elsewhere, every month and day pair must match a date in that sentence, and negated or prohibited instructions cannot be reversed into affirmative claims (Spanish month, weekday and negation forms are included). This means "August 12" cannot be assembled from "grades 6 through 12" and "August 4". A claim that fails is moved to `Unverified / Cannot Verify From Source` with its reason and is never shown as fact. A correct quote cited to the wrong sentence is re-anchored and marked as corrected.

**What the verifier does not do.** It checks quotes and critical tokens, not meaning. A model sentence that quotes the notice correctly but draws a wrong conclusion from it can pass. Summary lines must cite real sentences and pass the token check, but they do not need a quote. The baseline's topic line only names a subject that the cited sentence literally mentions, and is left out when no topic is found.

**Missing information** rules run on the source notice in every mode, so a confident model summary cannot hide a missing deadline or contact.

**Strict output parsing.** Model output is read with a 512 KB cap while the timeout stays active through the whole body, then parsed as one complete JSON value. Output that is not a JSON object, wraps the object in an array or prose, has a malformed fence, has a section that is not a list, has runaway item counts, or has no content is refused whole. Only known fields are copied.

**Page security.** Every node is built with `createElement` and `textContent`; pasted markup is shown as text. The CSP is `default-src 'none'` with `script-src 'self'`, `style-src 'self'`, Trusted Types required, and `connect-src` limited to the page and the two loopback Ollama origins. No CDNs, web fonts, analytics, cookies or accounts.

## Evaluation set

`js/samples.mjs` holds 8 public-domain-style notices written for this project: school immunization and enrollment, a weather and bus update, a free and reduced meals flyer, a library teen coding workshop, a science fair safety checklist, an immunization clinic consent notice, a course selection timeline, and a flood preparation flyer. Every place, school and office is invented, phone numbers use the 555-01xx fiction range and emails use example.org. Each sample lists the deadlines, contacts, documents and missing details a correct reading must find, and the test suite checks the baseline against them in both languages. Tests also mutate a sample's date and contact to prove the output follows the text rather than a stored answer.

## Verification

```
node --test --test-concurrency=1 tests/*.test.mjs
node scripts/verify-test-counts.mjs
node tests/browser-audit.mjs
```

The unit suite has 433 tests: ai-adapter 77, baseline 46, grounding 134, hygiene 43, i18n 18, pii-guard 53, samples 59, selftest 3. The page self-test runs 8 checks.

`scripts/verify-test-counts.mjs` runs each suite on its own with the TAP reporter and fails unless every suite reports pass equal to tests with zero fail, cancelled, skipped and todo, and the totals match the sentence above.

`tests/browser-audit.mjs` runs 143 checks. It drives the real page in headless Chrome with real pointer and keyboard input: all 8 samples in English and Spanish, one-page print checks for all 16 combinations, the privacy gate, citation highlighting, the language switch, hostile markup, loopback refusal, a stress notice that hits every print cap in both languages, reduced motion, keyboard focus, 44 px touch targets and overflow at 390 px. It fails on any console error, page exception, failed request or external request. 20 checks marked `[mocked model]` inject a stand-in `LanguageModel` that returns grounded claims plus invented ones, to prove in a real browser that the AI badge, model name, quarantine panel, model notes, stale-language notice, print disclosure and malformed-output error all work. Those checks exercise the page, not a real model, and their screenshot stays out of `docs/evidence/`. Chrome runs with a new empty profile in a folder made with `mkdtemp`, and only that folder is removed. Screenshots and PDFs go to that temp folder unless `--update-artifacts` is passed, which refreshes `docs/evidence/`: desktop, mobile and privacy-gate screenshots in English and Spanish, and the one-page print PDFs `print-en.pdf` and `print-es.pdf`.

## Honest limits

- The on-device and Ollama paths have only run against mocked runtimes (unit tests and the `[mocked model]` browser checks). They have not yet been run against a real model.
- The baseline rules read English notices only.
- The baseline is a set of rules. It finds structure well on notices like the samples, but it does not understand meaning and its plain-English rewrite only swaps a fixed list of formal phrases.
- The reading-level number is a Flesch-Kincaid estimate of the original English notice, not a measure of understanding. No before and after comparison is claimed.
- No user testing results, partnerships or outcome numbers are claimed here.
- Aariv’s remaining pre-submission steps are to capture a real local-model run on synthetic notices and to finish the Ethics Lab video and one-page submission. This README does not claim that either has happened.

## License

MIT

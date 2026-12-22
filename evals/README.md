# Offline fixtures and model evaluations

These scripts are for development. Use only fictional fixtures. The decision and scan
runners use the current process's `MODEL_API_KEY` or prompt with echo disabled.
They report aggregate numbers and discard model answer text. Each model receives
one probe first. HTTP 400, 403, 404, and 422 on the probe mark the model unavailable
and skip its remaining items. Its diagnostic is capped at 200 characters and
key-shaped text is redacted. HTTP 401 and 402 stop the run. HTTP 429 and 5xx retry
the same item up to twice after 1 s and 3 s, within the model deadline.

Decisions have a 2.5 s call timeout and a 90 s deadline per model. Scans have a
20 s call timeout and a 240 s deadline per model. Both run up to four calls at
once after the probe. Latency and calls over 5 s use successful attempts only.
Tables show failed attempts, estimated cost per 1,000 calls from reported costs,
and cost coverage as cost-reporting calls over attempted calls. JSON includes
retry counts and failure reasons.

```sh
npx tsx evals/run-decisions.ts --selftest
npx tsx evals/run-scans.ts --selftest
npx tsx evals/generate-cards.ts /tmp/insignar-fictional-cards
```

Screenshot each generated card and name the image after its HTML file, such
as `card-01.png`. Put the images in a separate directory. The scan runner
reports the fraction of cards with name, email, and phone all correct as
`contactExact`. It normalizes name whitespace and Unicode NFC, compares phone
digits and the leading plus, and ignores case in email and website. Both the
answers and expectations pass through the app's card cleaner. Website comparisons
also ignore `http://`, `https://`, `www.`, and trailing slashes. Hard images
with stems like `card-01-hard` reuse their clean expectations and appear in
separate and combined metrics. If any card has a hard image, every card needs one.
An invented field is a non-null cleaned answer for a field absent from the card.
The ranking excludes invented Latin transliterations from the total. Invalid responses count
as misses in both runners. Decision Brier score uses the confidence that
the chosen answer is correct, over valid responses.

The following commands make paid OpenRouter calls. Replace `provider/model`
with one or more model IDs that support the relevant endpoint. Scan chat
models may use `@none`, `@minimal`, or `@low` to select reasoning effort
(default `none`). Prefix extraction models with `extract:` to use the decisions
endpoint. They report Latin transliteration as unsupported. Both runners accept
`--out results.json` to save aggregate results after each model and on a 401 or 402 stop.

```sh
npx tsx evals/run-decisions.ts provider/model
npx tsx evals/run-scans.ts /tmp/insignar-fictional-images evals/cards/expected.json provider/model
```

# AskBetter 0.12.0 release review

The starting point was the main branch after v0.11.2. It already included retries for transient failures, model retirement recovery, usage estimates and a first pass at a smaller model list. The baseline passed 46 tests.

## Changes and rationale

| Priority | Finding | Change |
| --- | --- | --- |
| High | A delayed rewrite could replace a newer draft or a different selection. | Check the original text before applying. Keep Discard available during refinement and regeneration, and lock the variant and editor until the reply arrives. Exclude password and read-only fields from Phrase Better. |
| High | The fallback list could offer expensive models, including Opus. | Limit each provider to one balanced and one fast choice. Keep the same tier on upgrades when available. Replace old flagship settings on extension update and enforce the filter before sending. |
| High | Replacing an API key could reuse the previous account’s models. | Verify and list models in one request. Save the matching choices with the key and ignore stale responses. A replacement with no compatible models leaves the previous key intact. |
| Medium | Repeated instructions and JSON for a single edit added overhead. | Shorten the shared instructions and use plain text for single rewrites. Keep structured output for two or three suggestions, plus the existing repair path. |
| Medium | The first-run popup exceeded the [Chrome popup height limit](https://developer.chrome.com/docs/extensions/reference/api/action/#popup). | Move connection status into the header. Group provider and preset controls. Display the active shortcut or a link to assign it. |
| Medium | Dropdowns duplicated code, accumulated listeners and lacked keyboard navigation. | Share one implementation. Support arrows, Home, End, Enter, Space and Escape. Add short transitions that respect reduced motion. |
| Medium | Settings loaded the chart library on every visit and showed fixed rate limits. | Load bundled Chart.js only for nonempty reports. Replace stale quota numbers with a model guide. |

## Provider review

| Provider | Balanced choice | Faster choice | Request behavior |
| --- | --- | --- | --- |
| Anthropic | [Sonnet 5.6](https://platform.claude.com/docs/en/models/sonnet-5-6/overview) | [Haiku 5.5](https://platform.claude.com/docs/en/models/haiku-5-5/overview) | Use the [2026-10-21 Messages API version](https://platform.claude.com/docs/en/api/versioning) and low effort. Preserve structured output if only effort is rejected. |
| Google | [Helium](https://aistudio.google.com/docs/whats-new-gemini-helium) or Flash | [Flash-Lite](https://aistudio.google.com/docs/whats-new-gemini-3.6) | Keep stateless generateContent calls. Use minimal thinking on Helium and 3.5 Flash-Lite. |
| OpenAI | [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) or Mini | [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) or Nano | Keep Responses with storage disabled. Skip reasoning for Phrase Better, grammar and clarity on GPT-6.1 Terra and GPT-6 Luna. |

The provider’s catalogue determines actual choices. The extension rewrites supplied text. Its instructions ask the model to preserve commands, code, paths and tool names. It has no reason to execute Git commands, connect to MCP servers or attach repository context. Permissions and network destinations are unchanged.

## Token comparison

Measured the system instruction alone using the same local tiktoken `o200k_base` encoding before and after. Both runs used default settings. The figures exclude user text, message framing, schemas, output and reasoning. Provider billing and rewrite quality require live checks.

| Operation | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Ask Better, Structured, one suggestion | 272 | 85 | 69% |
| Phrase Better, Fix grammar, two suggestions | 222 | 99 | 55% |
| Phrase Better, Fix grammar, one suggestion | 186 | 87 | 53% |
| Refine | 77 | 32 | 58% |

## Release checks

- Run `npm run check`, `npm test` and `scripts/package-extension.sh v0.12.0`. Local builds default to the version in `manifest.json`. CI passes a tag to override it. Upload `dist/askbetter-0.12.0.zip` directly.
- Chromium checks used the extracted package, mock provider replies, and local composer fixtures for ChatGPT, Gemini and Claude. They covered model filtering, key replacement, keyboard controls, reduced motion, preview actions, stale edits, history and reports. Phrase Better’s capture and chooser functions were exercised directly on sample fields.
- Before publishing, check real API access and rewrite quality with each provider. Try a short prompt, a multiline message, a numbered list and a prompt containing literal Git or MCP identifiers. Confirm injection on the live sites and try the actual browser context menu.
- A stable version tag can trigger both a GitHub release and Chrome Web Store submission. This candidate is local.

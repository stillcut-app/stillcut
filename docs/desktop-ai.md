# ChatGPT clip suggestions on desktop

Stillcut can use an eligible ChatGPT account for suggestions from a timed transcript. This connection is optional. Recording, taking screenshots, manual clipping and exporting work without it. OpenAI describes eligibility for [open-source and locally hosted apps](https://developers.openai.com/siwc/token-sharing-open-source) and [supported plans](https://developers.openai.com/siwc/quickstart). The integration runs in the local desktop app. A paid or remotely hosted integration requires its own eligibility review.

## Connect and review

1. Open **Settings → Integrations** in the desktop app. Choose **Continue with ChatGPT**. Your default browser opens OpenAI’s sign-in page.
2. Select your account and workspace. Review the request for plan usage. A successful sign-in can leave plan usage disabled. You can enable it later from the same settings.
3. Open a recording and review its timed transcript. Ask for suggested cuts. Stillcut sends the transcript lines, their times and your editing request directly to OpenAI. Each suggestion maps to lines in this transcript. Review the proposed ranges before keeping any cuts.
4. Use **Manage usage** to open [ChatGPT usage settings](https://chatgpt.com/settings/usage). Requests can consume your plan allowance or credits. A limit can apply to Stillcut specifically or to the whole account. A failed request never silently switches to another provider.
5. Turn off **Use ChatGPT plan** to stop using this provider. Switching between connected accounts preserves that choice. Choose **Sign out** to clear the selected account’s local tokens. If remote sign-out is unconfirmed, disconnect Stillcut in ChatGPT settings. If the remaining account status is unclear, choose **Check account again**.

OpenAI’s [plan usage limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) exclude audio transcription and video input. This connection sends no source files, screenshots, audio, video, project paths or Stillcut server credentials. A separately enabled server transcription service has a different data flow. Review transcripts for sensitive information before requesting suggestions.

## How the connection works

The Rust client follows OpenAI’s [public client registration flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in). There is no client secret, API key, CLI, shell invocation or local agent. The browser handles authentication. A single-use callback on `127.0.0.1` closes after a matching response, cancellation or four minutes. Each attempt uses fresh state, a nonce and an S256 PKCE challenge.

The client checks the discovery document against the production issuer and endpoints. It verifies the ID token’s RS256 signature against OpenAI’s published keys, checks the issuer, audience, timestamps, nonce and subject and matches returning users to their saved registration. A separate granted scope, `chatgpt.tokens.use.direct`, controls plan usage. A new account only replaces the active selection after validation.

Only a random installation UUID lives in the `chatgpt-host-id` configuration file. Account mappings and tokens use [native credential storage](https://docs.rs/keyring/latest/keyring/v1/) under `app.stillcut.desktop.chatgpt`. On macOS this uses Keychain, on Windows it uses Credential Manager and on Linux it needs an unlocked Secret Service provider. If the store is unavailable, unlock it and reopen Stillcut. Credentials never fall back to a plain file. The interface sees display labels and app-generated profile IDs. Up to eight registrations can be retained, including signed-out accounts.

Stillcut serializes account operations and refreshes the selected session when needed for a request. Sign-out attempts revocation before clearing the local session. Stillcut retains the account label, verified subject and registration for later sign-in, following the [account and session guidance](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions).

For each explicit suggestion request the client selects the first visible model in the account’s [model catalog](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). It calls the public Responses API with storage disabled, streaming enabled and a strict JSON schema. The request makes no tools available. Stillcut requires a successful terminal event and validates up to eight suggested line ranges. The editor uses the original transcript timestamps. A partial response, a refusal or a malformed suggestion cannot modify a project.

## Verification

Run `cargo test assistant::` from `desktop/` with the [desktop build prerequisites](desktop.md). The tests use synthetic transcripts, an offline test signature, a memory-only credential store and recorded-format response events. They never open a browser, touch OS credentials, log in or spend plan credits. The isolated hidden webview harness does not register live account commands. These checks cover protocol behavior and leave real account eligibility, OS credential prompts and provider availability to a manual opt-in check.

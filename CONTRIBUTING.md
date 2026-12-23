# Contributing to Stillcut

Start with the [local setup](README.md#run-locally) and [testing guide](docs/testing.md). Use synthetic recordings and a temporary library. Use a private advisory for [security reports](SECURITY.md).

## Changes

1. Open a focused issue or describe the problem in your pull request. Include the expected behavior and the device or browser that showed it.
2. Keep captures local by default. Label actions that send content to another service, and provide recovery for interrupted operations.
3. Include a regression test where practical. Show visual changes in light and dark themes and at a compact width. Check keyboard navigation, reduced motion and touch.
4. Format Rust with `cargo fmt` in both Rust workspaces. Use `npm run format` for TypeScript, styles and scripts. Run the relevant tests and list anything you could not verify.
5. Keep real media, private URLs, configuration, tokens, generated builds, package caches and local databases out of the repository.

By submitting work, you agree to license your contribution under the project’s [Apache 2.0 license](LICENSE). Identify any third-party material, its origin and applicable license. Do not copy another product’s implementation or branding.

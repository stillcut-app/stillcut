# Dependency notice sources

The [notice generator](../../scripts/notices.mjs) reads installed runtime packages offline. Some crates publish a workspace subdirectory without its parent license. For those releases, [sources.json](sources.json) records the package name, version, published revision, upstream license location and SHA-256 of each local text. The generator compares the revision with the crate’s `.cargo_vcs_info.json` and verifies the local file before using it. The [bundled notices](../../web/public/third-party.txt) contain the source links, attributions and texts.

## Workspace and repository files

| Published packages | License source |
| --- | --- |
| `block2` 0.6.2 | [objc2 workspace](https://github.com/madsmtm/objc2/blob/b4167b582b2f75f9a1be75495c41b765344fd03c/LICENSE.md) |
| `objc2` 0.6.5 | [objc2 workspace](https://github.com/madsmtm/objc2/blob/d7d2fa23ceaa5e6096c923b081040e5d81b3b9df/LICENSE.md) |
| `objc2-encode` 4.1.0 and `objc2-exception-helper` 0.1.1 | [objc2 workspace](https://github.com/madsmtm/objc2/blob/8d214f5477365ffcbcbb7de058c86ed9a518efb7/LICENSE.md) |
| The nine `objc2-*` framework crates at 0.3.2 listed in the manifest | [objc2 workspace](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md) |
| `dispatch2` 0.3.1 | [objc2 workspace](https://github.com/madsmtm/objc2/blob/8852b424193ca41602281b3d7540d7c8ed51e49a/LICENSE.md) |
| `alloc-stdlib` 0.3.0 | [Dropbox BSD 3-Clause](https://github.com/dropbox/rust-alloc-no-stdlib/blob/0a81fd6928ea3b33c8cd484aa4575d50ffb98012/LICENSE) |
| `selectors` 0.41.0 | [Servo’s MPL header](https://github.com/servo/stylo/blob/34d25f741765a0bdb894f8271852e633299352d8/selectors/lib.rs#L1-L3) and [Mozilla’s full text](https://www.mozilla.org/media/MPL/2.0/index.815ca599c9df.txt) |
| `webview2-com` and `webview2-com-sys` 0.39.1 | [Bill Avery’s MIT notice](https://github.com/wravery/webview2-rs/blob/edc2caf886175ccaebe86078c9cfe1ae2a187328/LICENSE) |
| `clipboard-win` 5.5.0 | [Boost Software License](https://github.com/DoumanAsh/clipboard-win/blob/a71229f8eab05000491982a0e6b4b3e66b3e0c6c/LICENSE) |
| `dlopen2` 0.8.2 | [MIT notice](https://github.com/OpenByteDev/dlopen2/blob/cc80e4a0a90d499b677fdf7743699b4b3a43a989/LICENSE) |
| `libappindicator-sys` 0.10.0 | [MIT notice](https://github.com/tauri-apps/libappindicator-rs/blob/d9cfa26a20f9f1f91869d0253acd7d5adeda9999/LICENSE-MIT) and [Apache 2.0](https://github.com/tauri-apps/libappindicator-rs/blob/d9cfa26a20f9f1f91869d0253acd7d5adeda9999/LICENSE-APACHE) |
| `cookie-factory` 0.3.3 | [Geoffroy Couprie’s MIT notice](https://github.com/rust-bakery/cookie-factory/blob/d36b805dbd7dd65f2df947235c5bcc573afe2c76/LICENSES/MIT.txt) |

All five objc2 revisions have the same [licensing note](objc2-LICENSE.md). It identifies the MIT option for these crates, other available choices and an open question concerning code derived from Apple SDKs. We retain the [historic MIT text](https://github.com/madsmtm/objc2/blob/757cd841d0293341dbefd9b99d7548dec244ffde/LICENSE.txt) with Steven Sheldon’s attribution from the parent of the [license clarification](https://github.com/madsmtm/objc2/commit/cfb199226661ec6e4939fcd7cd7531b3c5453076). See the [upstream discussion](https://github.com/madsmtm/objc2/issues/23). The published manifests list Mads Marquart and, for dispatch2, Mary.

The Servo snapshot places its MPL 2.0 notice in the source files. [selectors-header.txt](selectors-header.txt) contains the opening three lines of `selectors/lib.rs`. Mozilla supplies the [full terms](MPL-2.0.txt). The separate licenses under other Servo subdirectories apply to their own crates.

## Source availability and release checks

- [Mediabunny 1.66.8](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz) includes the TypeScript source in `package/src`. The [published entry point](https://github.com/Vanilagy/mediabunny/blob/4a470008c6ec73c0ae614d7446e84374f78770ac/src/index.ts#L1-L7) supplies the credit to Vanilagy and contributors. The generated index links the versioned source archives for all detected MPL 2.0 packages. Review [Mozilla’s distribution terms](https://www.mozilla.org/en-US/MPL/2.0/#responsibilities) if modifying or repackaging them.
- Microsoft supplies the Windows WebView2 Loader. Its [SDK license](../../desktop/licenses/WebView2-LICENSE.txt) and [notices](../../desktop/licenses/WebView2-NOTICE.txt) accompany the Windows executables separately from the Rust bindings.
- The Docker build obtains [FFmpeg](https://packages.debian.org/source/trixie/ffmpeg) and libraries including [x264](https://packages.debian.org/source/trixie/x264) from Debian. These pages change with package updates. Check `dpkg-query -W`, `ffmpeg -buildconf` and the installed copyright files for the exact image. Review [FFmpeg’s licensing information](https://ffmpeg.org/legal.html) and preserve corresponding source for the versions you distribute.

After changing dependencies or build targets, compare the locked packages with the actual distribution. Check upstream notices, any bundled native libraries and versioned source links. Refresh the manifest and local copies when necessary. Use LF line endings for checksums and follow the [multi-target generation instructions](../testing.md). The generator inventories installed packages and the selected Cargo graphs. It cannot determine the legal obligations for a particular distribution, proprietary SDK, optional executable, system image or codec.

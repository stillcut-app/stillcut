# Credits

Stillcut includes original interface code, illustrations, mark and vector wallpapers. The fictional Offtrail site in the built-in project is drawn locally. The sample never requests a third-party page.

- Karsten Winegeart photographed [wooden huts in the Dolomites](https://unsplash.com/photos/wooden-huts-in-dolomites-meadow-kqwRj8HLTes). The local copy is used in the sample and as the Dolomites background under the [Unsplash License](https://unsplash.com/license).
- [Geist](https://github.com/vercel/geist-font) is served from the bundled Fontsource package under the SIL Open Font License.
- [Instrument Serif](https://github.com/Instrument/instrument-serif) is served locally under the SIL Open Font License.
- [Phosphor](https://github.com/phosphor-icons/react) supplies dashboard and website icons. [Lucide](https://lucide.dev/) supplies editor and capture icons. Its package includes the ISC and Feather attribution notices.
- The public site adapts the [shadcn/ui Base Nova](https://ui.shadcn.com/docs/components/base) button, badge, input and accordion components. They use Tailwind CSS and Base UI. See the [MIT notice](licenses/shadcn-ui.txt).
- [React](https://react.dev/), [Base UI](https://base-ui.com/), [Vite](https://vite.dev/) and [TypeScript](https://www.typescriptlang.org/) support the interface. [Storybook](https://storybook.js.org/) powers the local development workshop.
- [Mediabunny](https://mediabunny.dev/) provides media container and codec utilities. The project uses the npm source without modifications. See the [package source](https://www.npmjs.com/package/mediabunny/v/1.66.8) and the [Mozilla Public License 2.0](https://www.mozilla.org/en-US/MPL/2.0/).
- [Tauri](https://tauri.app/), [ScreenCaptureKit bindings](https://crates.io/crates/screencapturekit), [XCap](https://crates.io/crates/xcap), [Axum](https://crates.io/crates/axum), [Tokio](https://tokio.rs/), [rusqlite](https://crates.io/crates/rusqlite) and their contributors support the native app and media server.
- [FFmpeg](https://ffmpeg.org/) and ffprobe are external executables. The Docker build obtains system packages from Debian. Check the [terms for the build you deploy](https://ffmpeg.org/legal.html) when redistributing binaries or images. [Caddy](https://caddyserver.com/) runs in a separate proxy container.

- The portable Windows builds include the corresponding Microsoft [WebView2 SDK 1.0.3800.47](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47) loader, its [license](../desktop/licenses/WebView2-LICENSE.txt) and [notices](../desktop/licenses/WebView2-NOTICE.txt). They use the device’s separately installed Edge WebView2 runtime.

The [bundled notices](../web/public/third-party.txt) list exact versions, license texts found in runtime packages and upstream sources. Run `npm run notices` from a checkout with npm dependencies installed and both Cargo projects fetched for the target platform. Include the Rust target triples after `--` when bundling multiple platforms, as shown in the [release checks](testing.md). Review notices and source availability when changing dependencies, targets or distribution methods.

The product design took cues from [Lightshot](https://app.prntscr.com/en/index.html), [Cap](https://cap.so/) and [Shotbase](https://shotbase.com/). Stillcut is an independent implementation. Those products and Discord are unaffiliated with this release.

## Linux wallpaper collection

The gallery contains three unmodified 5120 × 2880 wallpapers and their upstream thumbnails from [KDE Plasma Workspace Wallpapers, v6.2.0](https://github.com/KDE/plasma-workspace-wallpapers/tree/6bad1f7d05ce9edd206d9e680c3a47ec18cb06e6). The files in `web/public/wallpapers` retain their separate [Creative Commons Attribution-ShareAlike 4.0 International license](https://creativecommons.org/licenses/by-sa/4.0/). Keep attribution and license information with your copies. If you distribute an adaptation, indicate the changes and apply compatible share-alike terms.

- [Altai](https://github.com/KDE/plasma-workspace-wallpapers/tree/v6.2.0/Altai) by Alesya Khoteeva
- [Honeywave](https://github.com/KDE/plasma-workspace-wallpapers/tree/v6.2.0/Honeywave) by Ken Vermette
- [Ice Cold](https://github.com/KDE/plasma-workspace-wallpapers/tree/v6.2.0/IceCold) by Santiago Cézar

The native system picker reads stock files on your own Mac, Windows or Linux installation. No Apple or Microsoft wallpaper is included. Check the rights for your chosen background before redistributing it.

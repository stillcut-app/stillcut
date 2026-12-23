# Browser artwork in the frame picker

Stillcut uses browser names to identify window frame styles. The browser vendors do not sponsor or endorse Stillcut. Picking a frame does not start a browser, connect to its services or confer its security or privacy features.

## Artwork in the release

The [Helium Browser icon](../web/public/browsers/helium.png) is an unmodified copy of imput’s [original source PNG](https://github.com/imputnet/helium/blob/0bfc68559853520552867c555407592f0279cdc1/resources/branding/app_icon/raw.png), renamed from `raw.png`. The [upstream license statement](https://github.com/imputnet/helium/blob/0bfc68559853520552867c555407592f0279cdc1/README.md#license) covers Helium’s original artwork under GPL-3.0. Keep the [notice](../web/public/browsers/helium-NOTICE.txt) and [full license](../web/public/browsers/helium-LICENSE.txt) with this separate asset. The PNG is its own source file. Respect the [brand kit](https://helium.computer/brand) and preserve the original proportions and colors.

No other vendor graphics below are part of the public assets. Desktop builds can display application icons from local installations. If an icon is missing, the picker shows a letter and name. The browser header still renders. The picker never needs to reach a vendor service. Keep local reference artwork out of source bundles, installers, sample projects and public previews.

## Supply approved icons locally

The eight identifiers are `safari`, `chrome`, `brave`, `edge`, `arc`, `dia`, `helium` and `tor`. Use square PNGs up to 1024 × 1024 and 512 KiB, named for their identifier, such as `safari.png`. Restart the app after making changes.

- **macOS** uses `~/Library/Application Support/app.stillcut.desktop/browser-icons`.
- **Windows** uses `%LOCALAPPDATA%\app.stillcut.desktop\browser-icons`.
- **Linux** uses `$XDG_DATA_HOME/app.stillcut.desktop/browser-icons`, normally under `~/.local/share`.
- **Web** reads `/browsers/catalog.json` on the same origin. On a private installation, place the PNG files under `browsers/` in the served static directory and list only the approved identifiers in the JSON array, for example `["helium","chrome"]`. Reapply your private directory after updating the server. Content under the served directory is public to everyone with network access to that site. Never use a private icon folder on a public host without redistribution rights.

Opening a project only selects a known identifier and theme. Project data cannot supply a path or remote icon URL. If an icon is unavailable in a different environment, the named style remains available. Check the preview there before sharing, especially for controls that incorporate a brand mark.

## Source record for local reference

These links document provenance. They do not grant permission to redistribute artwork. Use original branding only where authorized, and check current terms before distributing a new asset or a recording showing the picker.

| Product | Exact vendor source | Use and attribution |
| --- | --- | --- |
| Brave | [Brave browser source, 128 px](https://github.com/brave/brave-core/blob/0343066c51999b149b0687f00e737ac832818b9e/app/theme/brave/product_logo_128.png) | Brave Software makes its [branding assets](https://brave.com/brave-branding-assets/) available for download. Its [terms](https://brave.com/terms-of-use/) reserve logo use for prior written consent. |
| Tor Browser™ | [Tor Browser stable icon, 288 px](https://styleguide.torproject.org/static/images/tor-browser-android/res/stable/drawable-xxhdpi/large_icon.png) | © The Tor Project, Inc. Unmodified. The [brand assets](https://styleguide.torproject.org/brand-assets/) link to a [trademark policy](https://www.torproject.org/about/trademark/) distinguishing descriptive word marks and logo use. The site's default [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) copyright terms do not grant trademark rights. |
| Google Chrome | [Google Chrome product site, 192 px](https://www.google.com/chrome/static/images/favicons/android-icon-192x192.png) | Google LLC directs users to request icon approval in its [brand guidelines](https://partnermarketinghub.withgoogle.com/brands/google/branding-guidelines/how-to-show-googles-brand/). |
| Safari | [Apple Developer, 256 px](https://developer.apple.com/assets/elements/icons/safari/safari-128x128_2x.png) | Safari is a trademark of Apple Inc. [Apple’s guidelines](https://www.apple.com/legal/intellectual-property/guidelinesfor3rdparties.html) reserve graphic use for written licensees. |
| Microsoft Edge | [Microsoft Edge product site, 180 px](https://explore.microsoft.com/apple-touch-icon.png) | Microsoft Corporation requires express permission for product icons in its [brand guidelines](https://www.microsoft.com/en-us/legal/intellectualproperty/trademarks). |
| Arc | [Arc site icon, 32 px](https://arc.net/favicon.png) | The Browser Company. No separate redistribution grant identified on [the Arc site](https://arc.net/). |
| Dia | [Dia site icon, 96 px](https://www.diabrowser.com/favicon-96x96.png) | The Browser Company. No separate redistribution grant identified on [the Dia site](https://www.diabrowser.com/) or in [its terms](https://www.diabrowser.com/termsofuse). |

Tor Browser is a trademark of [The Tor Project](https://www.torproject.org/), which retains all rights to the mark. Stillcut is an independent project with no affiliation with The Tor Project.

# Security and coordinated disclosure

If you find a problem that could expose someone’s recording, let another person act on their behalf or put a self-hosted server at risk, [send a private report](https://github.com/stillcut-app/stillcut/security/advisories/new). The repository’s Security tab also has a **Report a vulnerability** button. Keep sensitive details out of public issues and pull requests.

Use the newest release or the main branch. Include the affected version, platform, impact and the behavior you observed. Describe the minimum conditions needed to observe it in an isolated installation, using synthetic media. Remove secrets, credentials, recording links, other people’s information and private files. We will follow up through the private advisory.

## Program boundaries

- Limit your work to a local installation and data you control. No permission is granted to access anyone else’s installations, cloud storage, accounts, recordings or third-party services.
- Respect privacy. If you unexpectedly encounter someone else’s information, stop and report the incident privately without copying or keeping their data.
- Never interrupt a service, change another person’s data, trick users into providing information, or submit automated traffic to deployments you do not own.
- Please coordinate publication so maintainers and operators can prepare an update. Ask for credit by your chosen handle or request anonymity.

## Recognition and rewards

This is a coordinated disclosure program. Maintainers may offer public credit for confirmed original findings with the reporter’s permission. There is currently **no funded cash bounty**. Sending a report does not create an entitlement to payment. Any future paid program will publish its scope, eligibility and reward terms in advance.

## Which channel to use

| Topic | Where to send it |
| --- | --- |
| A software security issue | A private GitHub advisory |
| Illegal, harmful or unauthorized shared media | The **Report** link on the affected Stillcut server |
| A recording or link you want removed | The library owner or that server’s operator |
| Ordinary crashes, playback errors or interface issues | [A regular issue](https://github.com/stillcut-app/stillcut/issues/new/choose) with sensitive details removed |

Stillcut’s maintainers cannot access or delete material stored on independent installations. Operators should keep the host, FFmpeg and webview runtimes updated and subscribe to release notices.

import { Spinner, useConfig } from '../ui'
function Contact() {
  const { contact, operator, location, origin } = useConfig()
  return (
    <>
      <h2>Contact the operator</h2>
      <p>
        {operator}
        {location ? ' · ' + location : ''} operates <strong>{origin}</strong>.{' '}
        {contact ? (
          <>
            Send questions, appeals or privacy requests to <a href={'mailto:' + contact}>{contact}</a>.
          </>
        ) : (
          <>
            This installation has no published contact email. For general requests, contact the person or
            organization that gave you the server address.
          </>
        )}
      </p>
      <p>
        For a specific capture or comment, use <a href="/report">Report a capture</a>. Include the link and
        enough information to identify the issue. Keep passwords, pairing codes and unnecessary sensitive
        details out of the report.
      </p>
    </>
  )
}

function Terms() {
  return (
    <>
      <p>
        These terms apply to this installation of Stillcut and its sharing service. The operator is identified
        below. Other installations have their own operators and terms.
      </p>
      <h2>Using the service</h2>
      <p>
        By using this service you agree to these terms and the <a href="/aup">acceptable use policy</a>. Read
        the <a href="/privacy">privacy policy</a> before uploading anything. Use the service only if you can
        agree to these terms under the law where you live. If permission from a parent, guardian or
        organization is needed, obtain it first.
      </p>
      <p>
        The operator gives you permission to use this service for lawful capture, editing and sharing within
        the published limits. Separate software licenses apply to the code, installed applications and
        third-party components.
      </p>
      <h2>Your recordings and uploads</h2>
      <p>
        You keep your rights to your own work. Make sure you have the permissions and notices required to
        capture, record and share material, including other people’s voices, screens, copyrighted works and
        confidential information. You are responsible for your captures, titles and comments.
      </p>
      <p>
        When you publish material, you grant the operator a non-exclusive, royalty-free permission to store,
        convert, make previews of and deliver it to people and services with the link, and to review it for
        abuse. This permission lasts as needed to provide the service and handle deletion, backups and legal
        obligations. It does not give the operator ownership of your work.
      </p>
      <h2>Links, access and deletion</h2>
      <p>
        A shared URL lets anyone with it view and download the capture. A viewer may forward it or save a
        copy. Sites where you paste it may fetch and cache previews. Review the content before sharing or
        enabling auto-upload.
      </p>
      <p>
        Keep your device sessions, upload key and pairing codes private. Pair only devices that may control
        your entire shared library. You can delete hosted captures from Shared. Expiration or deletion stops
        new access from this server but cannot recall copies already obtained by others.
      </p>
      <h2>Availability and moderation</h2>
      <p>
        Keep independent backups of anything important. The service has{' '}
        <a href="/help#hosting">size, duration and storage limits</a>. Features may vary with your operating
        system and browser. The operator may update the service, change limits, restrict access or remove
        material to protect users, comply with law, maintain capacity or enforce these terms. You can ask the
        operator to review a decision.
      </p>
      <h2>Responsibility</h2>
      <p>
        The operator provides the service as available and cannot promise uninterrupted use, permanent storage
        or playback in other apps. To the extent allowed by applicable law, the operator excludes implied
        warranties and liability for indirect or consequential losses. Nothing here limits rights or
        responsibilities that cannot legally be excluded.
      </p>
      <h2>Changes and ending use</h2>
      <p>
        The operator will post revised terms here and provide any additional notice required by law. If you
        stop using the service, delete your hosted files and disconnect devices first. Uninstalling an app
        does not remove hosted content.
      </p>
    </>
  )
}

function AUP() {
  return (
    <>
      <p>
        Use Stillcut to share work you have permission to share. These rules apply to the files, links,
        previews, titles, reports, reactions and comments you create on this server.
      </p>
      <h2>Respect people and their privacy</h2>
      <ul>
        <li>
          Do not record people, private calls, restricted screens or confidential information without the
          necessary permission.
        </li>
        <li>
          Do not expose someone’s personal details, credentials, medical information, private messages or
          location without authorization.
        </li>
        <li>
          Do not share non-consensual intimate imagery, sexual exploitation, abuse or sexualized material
          involving a minor.
        </li>
        <li>
          Do not threaten, harass, extort, impersonate or target people with hateful abuse. Do not encourage
          violence or self-harm.
        </li>
      </ul>
      <h2>Respect rights and the service</h2>
      <ul>
        <li>Do not distribute material that violates law, copyright, trade secrets or other rights.</li>
        <li>
          Do not use the service for fraud, spam, malware, phishing, credential theft or deceptive links.
        </li>
        <li>
          Do not access other people’s libraries, bypass restrictions, disrupt the service, scrape private
          links or consume resources abusively.
        </li>
        <li>Do not evade enforcement or submit false or malicious reports.</li>
      </ul>
      <h2>Report and review</h2>
      <p>
        Use the report form to identify content and explain your concern. For copyright reports, identify the
        work, the relevant link, your authority to act and a way to contact you. Avoid copying or
        redistributing harmful material when reporting it.
      </p>
      <p>
        The operator may restrict uploads, remove a capture or feedback, disconnect devices or suspend access.
        It may preserve information and cooperate with appropriate authorities when required. For a review,
        provide the link or reference number and explain why you think a decision should change.
      </p>
    </>
  )
}

function Privacy() {
  return (
    <>
      <p>
        This policy explains what this Stillcut server handles when you capture, edit, publish, view or report
        content. Your device, hosting provider and any app where you post a link may also have their own
        privacy policies.
      </p>
      <h2>On your device</h2>
      <p>
        Screen, microphone and camera inputs are used for the capture you choose. On supported devices,
        optional click zooms save click times and positions with your local project. Edits are reversible. The
        device may retain an original that includes areas you cropped or covered. Delete the local project
        separately if you no longer need it.
      </p>
      <p>
        Preferences and project data live in browser storage or the desktop app’s local files. The web app can
        cache interface files for repeat visits. Exported files, downloads and clipboard content are
        controlled by your device. The extension stores your chosen server address and can pass your selected
        screenshot to that site’s editor. On Linux, or if playback stalls on Mac, the desktop editor can read
        a video through a temporary address on this computer. Opening a recording this way does not upload it.
      </p>
      <h2>Private cloud projects</h2>
      <p>
        Saving a project to the cloud sends the unedited original, including trimmed, muted, cropped and
        covered content, along with your edits, preview, tags, click positions and any imported notes or
        transcripts. Paired devices, authorized project integrations and your operator can access this data.
        Cloud projects have no public share link. When you open one on another device, that device keeps a
        local copy. Delete local and cloud copies separately.
      </p>
      <p>
        The operator may use private object storage. In that case your device can upload to a temporary bucket
        location. The server reads those bytes to process and store the final files. Deleting a project or
        link stops access through Stillcut and queues object removal. Backups and storage provider retention
        settings can keep additional copies.
      </p>
      <h2>Transcription and suggested edits</h2>
      <p>
        Optional transcription processes the original audio, including muted sections, either on this server
        with Whisper or through OpenAI’s API. You can enable automatic transcription for future cloud saves in
        Settings. Suggested highlights send timed text and your instructions to the provider shown in Clips. A
        connected ChatGPT plan uses your desktop sign-in for these requests. You can sign out in Integrations.
        Your provider’s own usage, data handling and retention rules may apply.
      </p>
      <h2>When you share</h2>
      <p>
        Share and auto-upload send the capture, its title and your link settings to this server. The server
        processes the upload, stores an image or video, makes a preview, and records the media dimensions,
        size, duration, creation time, expiry and library identifier. Media may contain faces, voices or
        private information. Review it before uploading.
      </p>
      <p>
        Anyone with a working link can see the file, preview and associated public details. Messaging apps and
        preview bots can fetch them too. Feedback is optional. When it is enabled, comments, timestamps and
        reaction counts are visible to visitors. A random key on your device for that link lets you manage
        your own feedback. The server stores a hash of the key.
      </p>
      <h2>Sessions and operation</h2>
      <p>
        The server uses a session cookie or a desktop session token to recognize a device and protect your
        library. It stores a device label, session and pairing records, and library usage. Sessions expire
        after a year without renewal. Pairing codes are short lived and single use. Clearing storage may
        remove your access to manage uploads.
      </p>
      <p>
        Network requests reveal information such as your IP address and browser to this server and the
        providers that deliver it. The app keeps short-lived rate limits in memory. Server operators and
        infrastructure providers may keep separate logs and backups. This distribution includes no advertising
        trackers. Optional AI services start disabled.
      </p>
      <h2>Purpose, access and retention</h2>
      <p>
        The operator uses this information to provide the requested service, prevent misuse, investigate
        reports and meet legal obligations. Depending on the applicable law and the activity, the basis for
        processing may be performing an agreement, legitimate interests in maintaining and protecting the
        service, consent or a legal duty. The operator and its hosting providers may process the data as
        needed for those purposes.
      </p>
      <p>
        Hosted files and feedback remain until the capture expires, you remove it or the operator takes it
        down. Without an expiry, a link can stay accessible even if you lose access to your device. Feedback
        can also be removed separately. Deletion disables access on this server. Scheduled cleanup, provider
        backups, shared copies and other services’ caches can have different retention periods.
      </p>
      <p>
        Reports include the capture ID, reason, description, time and optional contact address. The operator
        can review and resolve them. This application clears resolved reports and purges unresolved reports
        after 90 days. The operator may retain separate records where required by law.
      </p>
      <h2>Your choices</h2>
      <p>
        Leave auto-upload off to review each capture. You can revoke device permissions, remove projects, set
        link expiration, disconnect devices and delete your shared library. For access, correction, erasure,
        restriction, portability, objections or withdrawal of consent, contact the operator. Rights depend on
        applicable law. You may also have the right to complain to a local data protection authority.
      </p>
    </>
  )
}

export default function Policy({ page, title, ready }: { page: string; title: string; ready: boolean }) {
  return (
    <article className="site-doc">
      <h1>{title || 'Page unavailable'}</h1>
      <time className="policy-date" dateTime="2026-12-23">
        Updated December 23, 2026
      </time>
      {page === '/terms' ? <Terms /> : page === '/aup' ? <AUP /> : page === '/privacy' ? <Privacy /> : null}
      {ready ? <Contact /> : <Spinner />}
    </article>
  )
}

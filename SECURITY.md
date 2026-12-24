# Security

Found a vulnerability? Write to [support@reliably.software](mailto:support@reliably.software) with "Security" in the subject, and please do not publish it before a fix is out. Include your macOS and Safari versions and the steps to reproduce it. Fixes come out in a new release, not as patches to older ones.

What helps to know:

- The extension has access to github.com only. It has no other permission, no background process, no stored data and no third-party code. `tests/unit/release.test.ts` checks that.
- File and folder names in a repository come from strangers. They reach the page only as text, are quoted in the git command, and are checked before they enter a ZIP.
- For private repositories it uses the sign-in the browser already has. It never sees a password or a token.
- The Mac app only opens Safari's settings. It is sandboxed and has no network access.

The JavaScript ships readable. In an installed copy it is in `Contents/PlugIns/GHDownloader Extension.appex/Contents/Resources`. To check the signature:

```sh
spctl --assess --verbose "/Applications/Downloader for GitHub.app"
```

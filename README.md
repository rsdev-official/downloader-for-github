<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/icon-dark.png">
    <img src="docs/images/icon.png" width="128" alt="Icon: a download arrow made of green contribution squares">
  </picture>
</p>

# Downloader for GitHub

A Safari extension that adds a Download button to GitHub's own pages. Take a whole folder, or tick only what you need: it arrives as one ZIP with its folders intact.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/folder-dark.png">
  <img src="docs/images/folder.png" alt="A folder on GitHub. One folder and three files are ticked, and the green button above the list reads Download 4.">
</picture>

## Install

1. Download **Downloader-for-GitHub.dmg** from the [latest release](https://github.com/rsdev-official/downloader-for-github/releases/latest).
2. Open it, drag the app to Applications and open the app.
3. Click Open Safari Settings and tick Downloader for GitHub. On GitHub, choose Always Allow.

Needs macOS 14 and Safari 17.5 or later. The app is free, signed and notarized by Apple. To update, download the new version and replace the old one.

## Use

- **A folder:** open it on GitHub and click Download.
- **A few files:** point at a row, tick it, tick others (Shift for a range), click Download.
- **A whole repository:** click Download on its front page. You get GitHub's own ZIP, which usually has pointers in place of Git LFS files.
- **One file:** tick it, or open it and use the extension's button in Safari's toolbar. It arrives as it is, not in a ZIP.
- **Private repositories** work with the GitHub sign-in already in Safari. No token.
- **Files in Git LFS** arrive as the real file when you take a folder or tick them.

What fails is retried, and an incomplete download is never saved without asking. Files are checked against their git checksum when GitHub provides one. It does not for private repositories, or once your network has used GitHub's 60 anonymous lookups for the hour.

One download holds up to 10,000 files or 2 GB. For more, the extension gives you a git command that fetches the same folder. Submodules are separate repositories and are left out. In a private repository GitHub does not say which files are symbolic links, so those arrive as small text files.

## Privacy

The extension runs only on github.com, asks for no other permission, and collects and stores nothing. The [privacy policy](https://www.reliably.software/github-downloader/privacy/) is short.

## Help

[Report a bug](https://github.com/rsdev-official/downloader-for-github/issues/new/choose), or write to [support@reliably.software](mailto:support@reliably.software) if it involves a private repository. For a vulnerability, see [SECURITY.md](SECURITY.md).

To build it yourself or change it, see [CONTRIBUTING.md](CONTRIBUTING.md).

---

[MIT license](LICENSE), © 2026 Reliable Solutions. The icons in the button and menu are [Octicons](https://github.com/primer/octicons), MIT, © GitHub Inc. GitHub is a trademark of GitHub, Inc.; this is an independent project, not affiliated with or endorsed by GitHub.

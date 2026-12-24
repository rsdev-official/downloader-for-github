# Contributing

For a change people will notice, open an issue first. It must feel like GitHub built it: invisible, native, competent.

## Build

Needs Xcode 27 and Node 24.

```sh
npm ci
echo "DEVELOPMENT_TEAM = ABCDE12345" > Signing.local.xcconfig   # your Apple developer team
npm run app
```

| | |
|---|---|
| `npm run check` | types, unit tests, build |
| `npm run test:e2e` | the built extension in WebKit's extension runtime on the real github.com; no windows appear. Uses about ten of GitHub's 60 API calls an hour |
| `npm run test:old` | the built script in WebKit 17.4, for the oldest Safari we support; needs Docker |
| `npm run app` | builds and opens "Downloader for GitHub Dev", a separate extension for Safari Technology Preview |

Run `check` after a change, and `test:e2e` for anything that touches the page or the network.

## Shape

One content script does everything. There is no background worker, because Safari stops those mid-download. `src/core` has no DOM and runs under Node's test runner; `src/ui` draws; `src/content.ts` connects them to the page.

- `core/github.ts`: addresses, ref and commit, file lists. A list needs one API call; GitHub's own file index takes over when the API is cut short, out of quota (60 an hour) or cannot see a private repository.
- `core/transfer.ts`: retry, stall, offline, rate limits. `core/integrity.ts`: git and LFS checksums. `core/zip.ts`: the ZIP writer.
- `core/job.ts`: a whole download, as steps the UI shows.

## Rules

- No permissions, no hosts besides github.com, no third-party code in the extension, no stored data. `tests/unit/release.test.ts` enforces it.
- File and folder names come from strangers: text nodes only, never markup; quote them in shell commands; check them before they enter a ZIP.
- Never save an incomplete download without asking.
- A branch name can contain slashes. Never split an address into ref and path by hand; `resolve()` asks GitHub.
- GitHub redraws its page at will and its class names change. Find elements by `data-testid` or icon, make `sync()` safe to run at any time, and keep state out of the page. When GitHub moves things, fix `anchors()` in `src/content.ts` and `COLUMN` in `src/ui/rows.ts`; the toolbar popup keeps working meanwhile.
- Nothing touches GitHub's page before `hydrated()`: React would redraw it and drop our button. A message from the popup can arrive earlier, so it calls `locate()`, never `sync()`.
- When the extension updates, Safari runs the new script in open tabs beside the old one. The new one announces itself with a DOM event and the old one stands down (`TAKEOVER` in `src/content.ts`).
- A tab that was open during an update is cut off from the popup, in both directions, until it is reloaded; the button in the page goes on working. The popup then offers to reload. (In the e2e harness an update sometimes cuts off later pages too; Safari does not do that.)
- In an extension's isolated world WebKit's streams reject each other's chunks (see `compress()` in `core/zip.ts`). Node tests cannot see this; the e2e suite does.
- Safari runs every copy of an extension it finds, so two copies mean two buttons. That is why Debug builds have an identity of their own (`.dev`).
- Colours and sizes come from GitHub's Primer variables. Copy is terse and says what happened and what to do.
- No in-page rating prompt: App Review guideline 5.6.1 only allows Apple's own.
- The version is in `package.json`, `manifest.json` and the Xcode project; a test compares them.

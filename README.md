# Kourier for VS Code

Your Kourier chats inside VS Code: the chat list in the side bar, each chat in an editor tab.
The chats come from `kourier-engine`, a headless Kourier that every VS Code window of the
user shares over a private socket. It is its own linked device (`--profile vscode`), separate
from the Kourier app.

Status: X4b adds media and X4d WhatsApp's link (below); X3, dev-friendly (on top of X2, linking). An account is linked from VS Code (Signal, as its own device). The link
is checked against the engine's test network only so far: the first run against Signal's real
servers, on the test account, waits for the user's go.

## What it does

- **Linking an account.** With no account, the empty side bar offers **Link Signal** (or **Add
  Account** when the engine offers another network only). The button, and the command
  `Kourier: Add Account`, open a **Link** tab like a chat tab:
  - it shows the engine's link pages: the device name, the QR code with the numbered steps (the
    code is drawn in the extension; the page never gets its text), progress, and a failure with
    **Try Again**;
  - one link at a time over all windows: another window is told "Another Window Is Linking";
  - closing the tab, or Cancel, stops the link on the engine;
  - the tab closes itself once the new account is in the list with a chat (or 5 s after it
    appears, for an account with no chat yet).
  - No history comes with the link: the chats start empty.
- **Side bar.** The view "Chats" in its own activity-bar entry lists the chats:
  - one row per chat, with its avatar (or a monogram), the title, and the last message as the
    description;
  - the unread count as the row's badge (coloured unless muted), and a dot for a chat marked
    unread;
  - the unread total as the view's badge.
- **Chat tabs.** A click opens the chat in a webview tab. A hidden tab's page is dropped (no
  `retainContextWhenHidden`): the extension keeps the rows and draws them again when the tab
  is shown, and the page keeps the composer's draft and the reply being written. The tab is flat like VS Code's own
  chat: avatars and names, no bubbles. Only VS Code's theme variables are used, under a strict
  Content-Security-Policy (no inline script, no remote content).
  - New messages append live, and older ones load near the top.
  - Code blocks have **Copy** and **Insert at Cursor**. Insert goes into the text editor that
    had the focus last.
  - Links open only after an "Open Link?" question, and only `http`/`https` links.
  - The composer sends with Enter; Shift+Enter makes a new line. It says why when the chat
    cannot be written to.
- **Read marks and notifications.**
  - A chat is marked read while its tab is the active one in a focused window.
  - A new message for another chat shows a VS Code notification. The engine sends it to the
    focused window only. `kourier.notifications` turns it off.
- **One engine for every window.**
  - The first window starts the engine. The others attach to it.
  - It stops by itself 60 s after the last window left (`kourier.stopEngine` stops it at once).
  - Its log is `engine.log` beside the socket.

## X3: dev-friendly

- **Keys.** Every key is a chord: **Ctrl+Alt+K, then a key**. All are rebindable (Keyboard Shortcuts, search
  `Kourier`). Checked against VS Code's default keybindings and KDE's global shortcuts: no conflict.

  | Chord | Command | When |
  |---|---|---|
  | `g` | Go to Chat… (quick pick of every chat, unread first, then by last activity; fuzzy over title and description) | always |
  | `r` | Quick Reply (answers the newest incoming chat from an input box, then marks it read) | connected |
  | `n` / `p` | Next / Previous Unread Chat (cycles the unread chats in the side bar's order) | connected |
  | `c` | Focus Composer | a chat tab is in front |
  | `m` | Mark Chat Read | a chat tab is in front |
  | `u` | Mark Chat Unread (toggles) | a chat tab is in front |
  | `e` | Edit Last Message | a chat tab is in front |
  | `q` | Reply to Selected Message | a message is selected |
  | `a` | React to Selected Message… | a message is selected |
  | `d` | Delete Selected Message… | a message is selected |
  | `y` | Copy Selected Message Text | a message is selected |

  The context keys are `kourier.chatFocused` and `kourier.messageSelected`.
- **Status bar.** Right side: the unread total next to a comment icon (icon only at 0, hidden while no account);
  the tooltip is "N unread messages"; a click is Go to Chat….
- **Toasts.** A new message shows "title: author: preview" (what is non-empty) with **Reply** (the Quick Reply
  input for that chat) and **Open**. A refused edit, reaction or delete (`chat.notice`) is a warning.
- **Messages in a chat tab.** A click selects a message (list selection colours, focus outline, `aria-selected`).
  With the timeline focused: Up / Down / Home / End move, Escape clears, **R** replies, **E** edits, **Delete**
  deletes, **Ctrl+C** copies the message text when no text is selected. In the composer: **Alt+Up** selects the
  newest message and moves focus to the timeline, **Up in an empty composer** edits the last message.
- **Right-click menu.** VS Code's own menu inside the page (`webview/context`): Reply, Edit, Add Reaction…, Copy
  Text, Delete… (Cancel Sending / Delete for a message nobody has yet), exactly the entries `MessageRow.actions`
  allows. Delete asks the Qt app's question as a modal with Delete for Everyone / Delete for Me. A code block's
  menu has Copy, Insert at Cursor, Open as Untitled File.
- **Composer.** Markdown is always sent as Markdown. Reply mode: a bar "Replying to <author>: <snippet>", Escape
  closes it. Edit mode: the composer holds the message's Markdown, a bar "Editing message", Enter saves,
  Escape restores the draft. An edit in progress survives a hidden tab (message, offer and typed text are kept), and an
  edit that failed comes back as an edit, never as a new message. When the message holds hidden text (a spoiler) that
  its Markdown cannot say, a quiet line under the bar says so, and saving keeps it hidden where the text around it is
  left unchanged. Saving an emptied edit removes a caption; a text refuses it. Reaction chips toggle our reaction (only
  where `actions.react`).
- **Code blocks.** Highlighted by `src/highlight/` (VS Code's own TextMate engine, the installed grammars and the
  colour theme) in the extension host; the page draws the tokens as spans whose colours are set through CSSOM
  (the CSP stays as strict as before). Without tokens a block is plain monospace.
- **Pure logic with tests**: `src/chatlist.ts` (order, unread cycle, status text), `src/toast.ts` (toast text, Quick
  Reply target), `src/messages.ts` (copy text, delete choices, reaction picks), `media/logic.js` (menu context,
  selection moves, composer modes; shared by the page and the tests).
- **Proof**: `node scripts/check-x3.mjs <dir for screenshots>` on a hidden run (see below). Needs the engine of X3 and
  `KOURIER_ARRIVALS_UNREAD=1` for the toast steps.

## X3s: Send to Chat

Code, files, changes and terminal text go from the editor into a chat's composer. **Nothing leaves without Enter**:
the chat's tab opens and the snippet waits in its composer (appended to what is typed, after a blank line; a reply or
edit in progress stays). All commands show only while connected with an account; every one ends in the same pick,
"Send to Chat" (the chats as in Go to Chat, the chat of the chat tab used last first; Escape sends nothing).

| Command | Where | What it sends |
|---|---|---|
| Send to Chat… | palette, editor right-click, **Ctrl+Alt+K, S** in a text editor | each non-empty selection as its own block (a selection inside one line sends its exact text, several lines are widened to whole lines), else the whole file |
| Send File to Chat… | Explorer right-click (files), editor tab right-click | every selected file, each its own block; an open unsaved document sends what the editor shows; a file with a NUL in its first 8 KB is refused ("<name> is not a text file."), a file over 16 MB too |
| Send Changes to Chat… | palette (the active file), Source Control resource right-click (git) | `git diff HEAD` of the file as a `diff` block, header `` `path` changes `` (the built-in git extension's API) |
| Send Selection to Chat… | terminal right-click when text is selected | the selected text, header `Terminal (<name>)` |
| Send Last Command's Output to Chat… | palette, terminal right-click with shell integration | `$ <command line>` and its output, header `Terminal (<name>)` plus `, exit code N` when not 0 |

- **Header.** `` `src/hub.rs` lines 120-148 `` (`line 7` for one line, just the path for a whole file), the path as inline
  code so no receiver links `hub.rs`. Inside a workspace folder the path is the relative one (with the folder name in
  a multi-root workspace); a file outside every folder sends only its base name, never an absolute path; an untitled
  document its name. The code follows in a fence one backtick longer than any run inside it, with the language
  (`rust`, `bash` for shell scripts, `tsx`, none for plain text).
- **Cut rule.** One send carries up to **200 lines / 16 KB** (UTF-8) in all its blocks. A block that is cut ends with
  `… N more lines not sent` (terminal output, whose end is where the error is, keeps its LAST lines and says
  `… N earlier lines not sent` above the fence); blocks that do not fit at all are counted, `… N more files not sent` /
  `… N more selections not sent`. The note is in the composer, so it is visible before Enter.
- **Terminal selection and the clipboard.** VS Code 1.100's stable API has no terminal selection, so the command runs
  VS Code's own *Copy Selection*, reads the clipboard and always puts back what was there. The API reads text only: a
  clipboard that held something else (an image) is not put back.
- **Shell integration.** The last command's output comes from VS Code's shell integration
  (`terminal.integrated.shellIntegration.enabled`; bash, zsh, fish and PowerShell are supported). The extension reads
  each command from its start and keeps the last 256 KB of the latest command of each terminal. A terminal without it,
  or one where nothing ran since the window started, gets an information message saying so. The right-click entry is
  shown only while `terminalShellIntegrationEnabled`.
- **Pure logic with tests**: `src/share.ts` (fence, language, cut/tail, header, terminal text cleaner, selection
  lines), `joinDraft` in `media/logic.js`. The VS Code side is `src/sharecmd.ts` and `src/terminal.ts`.
- **Proof**: `node scripts/check-x3s.mjs <dir for screenshots>` on a hidden run (see below).

## X4b: media

Pictures, albums, GIFs, stickers, voice notes, video and files in the chat tab; a viewer tab; saving; text files as
read-only editors. All of it comes from the engine's protocol 2 (`media.*`, `chat.media`, `message.cancel`).

- **Timeline.** A picture is a preview at most 240 px tall (a sticker 160), width by aspect, capped by the column: first
  the blurhash, then the thumbnail at the displayed size x devicePixelRatio rounded up to 240, 480, 720, 960 (never over
  2048). The extension host fetches thumbnails (never the page), keeps them in an LRU of about 64 MB per (attachment,
  rev, variant, edge) and posts `data:` URLs; only JPEG, PNG, GIF and WebP may become one. Rows are asked for lazily
  (IntersectionObserver, 300 px margin), at most 4 `media.thumb` calls in flight per tab, `BUSY` retried with a growing
  pause. An animated GIF or sticker has its bytes in the page only while it is visible.
- **Albums** follow the view model's `rows` exactly; the last tile carries "+N" from `total`.
- **File cards** have a codicon (Breeze key mapped in `media/mediacore.js`), name, detail and state: Download, progress,
  Retry, "Ask your phone", the engine's note, upload with an X (`message.cancel`). Row changes arrive as `chat.diff`.
  The icons are VS Code's own font (`out/media/codicon.ttf` of the running VS Code, one more `localResourceRoots` entry,
  loaded with the FontFace API; our own `media/codicons.css` has only the code points we use). No icon files are copied
  into this repo. Without the font file the card shows a text badge ("PDF").
- **Players.** A voice note or audio gets `<audio controls>`, a video `<video controls>`, from the core's tmpfs copy
  (`media.open`, `asWebviewUri`; `localResourceRoots` includes `hello.mediaDir`). When `canPlayType` or the element's
  `error` says no, the row offers "Open in system player". The copy is closed (`media.close`) when the player goes or the
  tab closes; a copy handed to the system player stays open until the tab closes.
- **Viewer** (`kourier.viewer`, one tab per chat, reused): fit, 100 %, wheel and +/- zoom, drag to pan, Previous / Next
  through `chat.media` (older / newer), Save As…, Save to Workspace, Open with the System App. A JPEG/PNG/GIF/WebP shows
  from the tmpfs copy, anything else as `media.thumb` `full` at 2048.
- **Saving.** Save As… (VS Code's dialog, starting in ~/Downloads) and Save to Workspace (first folder; `EXISTS` asks
  Replace / Keep both / Cancel) call `media.save`: the core writes the file, the extension never holds the bytes. Both
  are buttons on a file card and in the viewer, and entries of the right-click menu on a picture or card.
- **Text-like files** open as a read-only editor (`kourier-file:`), up to 5 MiB, by extension then a NUL-byte check; the
  copy is closed right after the read.
- **Open with the system app** asks first ("Open <name> with the system's app?") unless the sender's stated type and the
  copy's sniffed type are both picture, sound or video.
- **CSP** of every webview: `img-src data:`, `media-src`, `font-src` (webview source only), nothing else widened.
- **Pure logic with tests**: `src/media.ts` (LRU, MIME allow-list, queue with BUSY retry, copy refcounts, Keep both, text
  decision, ask-first rule, viewer strip) and `media/mediacore.js` (sizes, edge steps, album grid, icons, state table).
- **Proof**: `KOURIER_MEDIA=1 KOURIER_CDP_PORT=9441 scripts/run-hidden.sh`, then `node scripts/check-x4b.mjs <dir>` and
  `node scripts/check-x4b2.mjs <dir> <a decodable H.264 clip.mp4>` (the page code of a GIF clip, M1, M8, L10 and the
  hand-off copies); X4d: `scripts/check-x4d.mjs <dir>` (and `--pair` on its own run), `scripts/check-x4d-two.mjs <dir>`
  (two windows, one engine), `scripts/check-x4d-busy.mjs <dir>` (the busy-restart question, own run with `KOURIER_BUSY=1`).
- **Test hooks**: ONE gate, `KOURIER_TEST_HOOKS=1` (`scripts/run-hidden.sh` sets it; `KOURIER_TEST_HOOKS=0` there turns it
  off). Only under it are the hook variables read, all through `src/testhooks.ts`: `KOURIER_OPEN_LOG` (openExternal is
  stubbed: each call is a line of that file), `KOURIER_TEST_SAVE_AS` (Save As writes into that folder), `KOURIER_CODICON_PATH`
  (`/nonexistent`: the text badges), `KOURIER_TEST_REATTACH_DELAY_MS`, `KOURIER_TEST_HANDOFF_MS`,
  `KOURIER_TEST_PAGE_HOLD_MS` / `KOURIER_TEST_PAGE_HOLD_KINDS` (a Link page of those kinds stays on screen: a slow screenshot
  of the hidden desktop), and the palette command `Kourier: Test: Show Sample Text File`. A unit test fails if any is read
  without the gate or if a `KOURIER_*` variable is read outside `testhooks.ts`.

## X4d: WhatsApp

- **The row.** Add Account lists WhatsApp with the engine's description ("Off · experimental" while it is off). Telegram
  and Threema are not offered (the engine keeps them out).
- **The warning.** Picking WhatsApp opens the Link tab on the `risk` page from the engine: title, paragraphs, the tick,
  the accept button disabled until ticked, Cancel, the restart note. Plain text only.
- **Turn On and Restart.** `login.accept` while WhatsApp is off: the engine writes the preference, says `engine.closing`
  with reason `restart` and replaces itself (same PID, same socket). The extension takes that as a reattach: it connects
  only (never starts an engine) for about 30 s, then falls back to connect-or-start. After it every window reloads its
  list and open chats and drops what is keyed on engine ids (thumbnails, copies, avatars). Only the window that pressed
  the button continues the link (QR page, or the pair code); a warning or busy question open in another window asks
  `login.start` again after the reattach, never the old accept.
- **Busy.** When work a restart would cut off is running (a history transfer, an import, an update), the engine answers
  with a question instead (`busy`); Restart sends the forced accept.
- `src/reattach.ts` (the reattach decision), `src/linkflow.ts` (the pages), `src/panelmap.ts` (tab bookkeeping).

## X4c2: attaching files

The strip above the text box holds what the next send takes along (chips with a preview, name, size, a "Send as file"
tick for pictures, and an x). The engine decides and asks (`strip.*`, protocol 2); the page only draws it and answers.

- **Four ways in.** Paste (a picture or files from the clipboard; a file over 4 MiB goes in 4 MiB chunks), drop (VS Code's
  own `application/vnd.code.uri-list` first, then `text/uri-list`, then File objects), the paperclip next to Send and the
  command `Kourier: Attach File…`, and Explorer's `Send as Attachment` (files and folders). A folder asks once: add the
  files inside or send one archive. A located photo asks about its location under "Ask each time"; the answer is
  acknowledged by the host (`stripAnswered`), so the composer clears only after the send went through.
- **The remembered choice about located files.** "Remember my choice" in that question goes into the engine
  profile's `location_files` (Ask each time / Always send / Never send). The command `Kourier: Files with Location Data…`
  (palette only, while connected) reads it with `prefs.get` and shows a quick pick titled by the engine's words, one item per
  choice (label and its explaining sentence), the standing one marked "Current" and active; picking another calls
  `prefs.set`, and the strip's chips then say the new reason at once. Not connected: the "not connected" warning; an
  engine without `prefs.get`: "This engine cannot change it; update Kourier." The question's last line reads
  `You can change this with "Kourier: Files with Location Data…".` (`LOCATION_HINT` in `media/striplogic.js`, instead of
  the engine's "in Settings", since there is no settings page here). Pure pick items: `src/prefscore.ts`.
- **Focus and scroll.** Taking a chip off by the keyboard (Delete, or Enter/Space on its x) moves the focus to the next
  chip, else the previous one, else the text box (`focusAfterRemoval`); a mouse removal gives it back to the text box. The timeline
  remembers whether it stands at its end (from its own scroll events and after each scroll of ours) and a
  `ResizeObserver` puts it back to the end when its height changes (the strip, a longer text, the reply bar); one scrolled
  up stays where it is (`pinAfterScroll`).
- **Hooks** (under the gate `KOURIER_TEST_HOOKS=1`, which `scripts/run-hidden.sh` sets): `KOURIER_TEST_OPEN_DIALOG` (a JSON
  list of absolute paths the paperclip's and Attach File's open dialog answers with), the hidden command
  `kourier.test.attachToChat` (paths, chat; the chat defaults to the active tab, so a keybinding with `args` drives it), and
  `KOURIER_UPLOADS=1` for `run-hidden.sh` (`--fixture-uploads`: the uploads of the lowest plain direct chat stay open, for
  the upload bar and its x).
- **Proof**: `KOURIER_UPLOADS=1 KOURIER_CDP_PORT=9451 KOURIER_TEST_OPEN_DIALOG='["<abs>/notes-one.txt","<abs>/notes-two.md"]'
  KOURIER_ENGINE=... scripts/run-hidden.sh`, then `node scripts/check-x4c.mjs <dir>`: 15 cases, 15/15 green on the last clean run (paste, big paste,
  two files, Send as file and its focus, remove, Markdown caption send, folder, located photo, upload bar, drops, reload,
  engine restart, the timeline's end with and without scrolling up, the remembered location choice seen and changed from the palette). `KOURIER_ONLY=13,14` runs chosen cases only. The
  engine restart case needs `Kourier: Reconnect` afterwards (the extension does not start the engine again by itself).
  The uploads chat is "Juno Kestrel" (`KOURIER_UPLOADS_CHAT` overrides). A synthetic drop shows that the page calls
  `preventDefault`, not that VS Code's own drop layer stays out of the way: that stays for a person's check.

## Settings

| Setting | Default | What |
|---|---|---|
| `kourier.enginePath` | the engine inside the extension (`bin/kourier-engine` of a VSIX) if it is executable, else `kourier-engine` on `PATH` | the engine binary; the output channel says which one was started |
| `kourier.engineArgs` | `[]` | more arguments, e.g. `["--fixture"]` for the test network |
| `kourier.socketPath` | `$XDG_RUNTIME_DIR/kourier-vscode/engine.sock` | the socket (its directory is made 0700) |
| `kourier.notifications` | `true` | VS Code notifications for new messages |

## Layout

| Path | What |
|---|---|
| `src/rpc.ts` | JSON-RPC 2.0 in LSP frames (`Content-Length`), no dependency |
| `src/wire.ts` | the engine's DTOs, a copy of kourier's `crates/kourier-wire/bindings/kourier-wire.ts` (generated by ts-rs; copy it again when the wire changes) |
| `src/media.ts`, `src/mediahost.ts`, `src/panelmedia.ts`, `src/viewer.ts` | X4b media: pure rules, the host service (thumbnails, copies, saving, text files), a tab's media half, the viewer tab |
| `media/mediacore.js`, `chatmedia.js`, `viewer.js`, `icons.js`, `codicons.css` | the pages' media rules and drawing |
| `src/engine.ts` | find, start (detached) or attach to the engine |
| `src/client.ts` | hello, the chat list kept by its diffs (notifications that come in the same chunk as an answer of the start are held and applied on top of it), the open chats' events, focus, avatars |
| `src/diff.ts` | the list ops, the same rules as `ListDiff::apply` |
| `src/tree.ts`, `src/avatars.ts`, `src/sweep.ts` | the side bar list, its decorations and badge; round avatar SVGs in a private runtime directory (`avatars-<pid>-…`; a window that was killed leaves its directory, the next start removes it) |
| `src/panel.ts`, `media/chat.js`, `media/chat.css` | a chat tab: the webview, its page and its look |
| `src/linkflow.ts` | the link's states: start, the engine's pages, submit, cancel, the extension's own error pages, when the tab closes (tested without VS Code) |
| `src/link.ts`, `media/link.js`, `media/link.css` | the Link tab: the webview around `linkflow.ts`, its page and its look (the QR card is black on white in every theme) |
| `src/qr.ts` | a QR encoder without dependencies (byte mode, versions 1-40, levels L/M/Q/H) and its SVG path |
| `src/extension.ts`, `src/quick.ts` | activation, commands, focus report, read marks, context keys; the status bar, Go to Chat, Quick Reply, toasts |
| `src/share.ts`, `src/sharecmd.ts`, `src/terminal.ts` | Send to Chat: the pure rules (fence, header, cut, terminal text), the editor / file / git / terminal side, the shell-integration reader |
| `src/stripcore.ts`, `src/panelstrip.ts`, `src/attach.ts` | X4c2 strip: the URI-list reader, validators, paste threads and state keeper; a tab's strip half (host side of `strip.*`); the paperclip, Attach File and Send as Attachment |
| `media/strip.js`, `media/striplogic.js` | the strip's drawing, dialogs, paste/drop listeners; its pure rules (chunk plan, drop choice, step map, question gate, focus and timeline-end rules), shared with the unit tests |
| `test/strip.test.ts`, `test/striplogic.test.ts`, `test/panelstrip.test.ts` | the strip's unit tests (reader and keeper, pure rules, host half with a fake client) |
| `src/prefscore.ts`, `test/prefs.test.ts` | X4c3: the pick items of `Kourier: Files with Location Data…`, the old-engine test, and their tests (with the hint line against package.json) |
| `scripts/check-x4c.mjs` | the X4c2/X4c3 proof on a hidden run (driver, one function per case) |
| `test/` | unit tests of the parts that run without VS Code (`node --test`) |
| `scripts/` | the hidden run: VS Code in a nested KWin against a fixture engine, driven over CDP |

## Build and test

```bash
npm ci
npm run compile
npm test                     # framing, list ops, held notifications, the avatar sweep, engine start/attach, the QR encoder, the link flow
```

The QR encoder is also checked by decoding: `scripts/qr-dump.mjs` writes the matrices of the
check cases, and `python3 -I scripts/qr-check.py out` decodes them with OpenCV (any Python with `cv2`).

The hidden run uses a `kourier-engine` debug binary built in a kourier checkout. It shows no
window on the desktop and makes no sound, and it contacts no network:

```bash
KOURIER_ENGINE=/path/to/kourier-engine scripts/run-hidden.sh
node scripts/check-hidden.mjs /path/to/shots     # the X1 proof, with screenshots
KOURIER_LINK=1 KOURIER_ENGINE=/path/to/kourier-engine scripts/run-hidden.sh   # no account at the start
KOURIER_ARRIVALS_UNREAD=1 KOURIER_ENGINE=... scripts/run-hidden.sh   # the arrivals stay unread and notify (toasts)
node scripts/check-x3.mjs /path/to/shots         # the X3 proof: chords, switcher, menu, reply/edit/react/delete, keybinding conflicts
node scripts/check-link.mjs /path/to/shots       # the X2 proof: link tab, Cancel, QR, a second window told it waits, the account listed
touch .run/stop      # the scope ends after the engine's 20 s grace time
systemctl --user stop kourier-vscode-run.scope   # or at once
```

`run-hidden.sh` starts VS Code in `kwin_wayland --virtual` under `dbus-run-session`, inside
the user scope `kourier-vscode-run` (6 GB memory cap, 20 min timeout). VS Code gets its own user
data, extensions and XDG directories in `.run/`, and the engine gets `--fixture --arrivals`
(`KOURIER_LINK=1`: `--fixture --fixture-link`, no account, a link adds the fake one;
`KOURIER_LINK=hold`: the first QR code stays, for pictures). Each start empties `.run/`: keep
screenshots outside it.
The extension is installed there as a link with its `extensions.json` entry, not loaded with
`--extensionDevelopmentPath`: VS Code reuses an Extension Development Host window for a
second such start, so there would be one window only.
`scripts/cdp.mjs` drives a window: screenshots, workbench and chat-tab expressions, clicks,
typing.

## Licence

AGPL-3.0-only, like Kourier.

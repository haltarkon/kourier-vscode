# Kourier for VS Code

Your Signal chats (and WhatsApp, if you turn it on) inside VS Code: a chat list in the side
bar, each chat in an editor tab.

This package carries its own engine, `kourier-engine`, a headless Kourier built for 64-bit
Linux (`linux-x64`). The first window you open starts it, every other window shares it, and
it stops by itself a minute after the last window is gone.

It needs two things of the system:

- glibc 2.38 or newer (Ubuntu 24.04, Debian 13, Fedora 39 and later).
- A running Secret Service, which keeps the key of your messages: GNOME Keyring or KDE
  Wallet. Your desktop may ask you to unlock it at the first start.

## First link

1. Open the Kourier view in the activity bar.
2. Press **Link Signal**.
3. On your phone: Signal, Settings, Linked devices, add a device, and scan the code the tab
   shows.

Kourier is a linked device of its own, separate from any other Signal app you use, and it
uses one of your account's linked-device places. No history comes with the link: the chats
start empty and fill with new messages.

## Removing it

- Free the place: in Signal on your phone, Settings, Linked devices, and remove the device
  you named in the link tab.
- Uninstall the extension in VS Code. Its data stays in `~/.local/share/kourier-vscode` (with
  `kourier-vscode` folders in `~/.config`, `~/.local/state` and `~/.cache`) until you delete
  it. The desktop app Kourier keeps its own data elsewhere and is not touched.

## Licence and source

AGPL-3.0-only (the file `LICENSE.txt`; the engine's own `bin/LICENSE` and
`bin/THIRD-PARTY-NOTICES.html` list the libraries it contains). The source of this extension is
at https://github.com/haltarkon/kourier-vscode and of the engine at
https://github.com/haltarkon/kourier.

Kourier is not affiliated with, endorsed by or sponsored by Signal, WhatsApp or Meta.

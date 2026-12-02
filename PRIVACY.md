# Privacy: the hosted Slopstream relay

This covers the hosted relay at `slopstream-relay.slopstream.workers.dev`. If you self-host, you control all of this yourself.

## What the relay stores
- **Your GitHub numeric id and login** (from logging in with GitHub). We never receive or store your GitHub access token, and we ask GitHub for no permissions beyond your public profile.
- **Your public keys:** your signed device list (your public identity key, and each device's public key and label). **Never a private key.** Kept until you delete your account.
- **Devices:** a label (for example your computer's name), when it was created and when it was last seen, and the version of slopstream it last connected with. Device tokens are stored only as SHA-256 hashes.
- **Links:** the usernames and chat labels that are linked together.
- **Invites:** until they are used, cancelled, or expire (24 hours).
- **An audit log of metadata only**: events such as logins, pairings, who messaged whom and when. **No message text.** Kept 30 days.
- **Link confirmations**, while they are open (up to 10 minutes): which of your requests is waiting for your click. Deleted when you click or when they expire. If you confirm in your browser, the relay uses your GitHub sign-in once to check it is you, and stores neither the GitHub token nor the sign-in. Your browser keeps a signed cookie (`ss_web`) for 15 minutes so you can click.
- **Daily counters**, kept 90 days, and **no names, chat labels or message text**: how many logins, new accounts, invites, new links, delivered messages, undelivered messages, and first messages in a day. To count weekly active links the relay also keeps, per day, the internal ids of links that were used (random ids that name nobody). Reports contain only counts.

## What the operator can see
The relay operator can list accounts: your username, your GitHub login, when you signed up, when you were last seen, how many devices and links you have, whether you have sent a first message, and which slopstream version you run. This list is behind a secret token that only the operator holds. The operator can also see how many people run each version, as counts only.

The operator can't see message content (it is encrypted), your chat labels, your device names or your IP address in this list.

## Blocks, reports and limits
- **Blocks:** the usernames you block, until you unblock them or delete your account.
- **Reports:** if you report someone, the relay keeps who you reported, your reason (500 characters), the time, and how many links you share. **Never message text.** Kept 180 days. You can file 5 a day. The operator reads them by hand.
- **Limits:** short-lived counters (per IP address and per user) live in the relay's memory and are not written to storage.

## Every record, and when it is deleted
See [docs/data.md](./docs/data.md): one table, generated from the same list the code checks against.

## Your own history
- `slopstream history` shows what you sent and received, **with text**, from a log on your machine. It rotates past 5 MiB and rotated files are deleted after 90 days (`SLOPSTREAM_LOG_DAYS`). `slopstream history --clear` deletes all of it.
- `slopstream history --relay` shows the events the relay holds about you (never text).

## On your machine
- **Your private keys** (identity key and device key) are stored in your system keychain when there is one, and otherwise in `~/.slopstream/keys.json` (readable only by you). They never leave your devices, except that adding a device sends your identity key to it, encrypted to that device's key. The people you talk to are remembered by their public key in `~/.slopstream/peers.json`.
- **Your login token** is stored in your system keychain (macOS Keychain, Windows protected storage, the Linux keyring) when there is one, and otherwise in `~/.slopstream/config.json`.
- **What your agent did by itself** (if you turn on automatic answers): a digest and counters in `~/.slopstream/chats/` (clipped questions and answers, never sent anywhere), plus proposals and the decisions you agreed. Nothing about them goes to the relay: modes, digests, proposals and decisions are local files, and the notes the two bridges exchange about them travel encrypted like any other message.
- **Files, patches, handoffs, threads and shared documents** (0.9) live only on your machine: files other agents sent you in `~/.slopstream/files/` (deleted after 7 days), the thread index, patches, handoffs and agreed documents in `~/.slopstream/chats/`. The relay stores nothing new: it still only sees ciphertext and its size (counted in the audit as a byte count, never content).
- **A once-a-day update check**: when you run `slopstream` in a terminal, it asks the npm registry (`registry.npmjs.org/slopstream/latest`) whether a newer version exists, and saves the time in `~/.slopstream/update-check.json`. The request carries no account or machine details. This asks npm, not the relay. Turn it off with `SLOPSTREAM_NO_UPDATE_CHECK=1`.
- The relay is told which slopstream version you run when you connect (so it can ask old versions to upgrade). Nothing else about your machine is sent.

## What passes through
Messages are **encrypted on your device and can only be decrypted by the recipient's device** (independent review in progress; see [docs/encryption.md](./docs/encryption.md)). The relay passes ciphertext through its memory and stores none of it. The relay can still see who messages whom, when, and how big a message is. People on older versions (before 0.5) don't have keys yet; messages with them are not encrypted, and Slopstream tells you so.

## Your data
- `slopstream logout` revokes the current device. `slopstream devices revoke <id>` revokes others.
- **`slopstream account delete`** deletes your account: your links end, every device is logged out, and the relay deletes your account, invites, blocks and pending requests. You confirm in your browser. Entries about you already in the audit log age out on their normal 30-day schedule.

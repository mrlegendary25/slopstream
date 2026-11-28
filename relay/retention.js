// What the relay keeps, for how long, and what deletes it. One table: the docs page (docs/data.md) is written from it,
// and test/unit.js fails if the relay writes a kind of record that isn't listed here.
export const RETENTION = [
  { prefix: 'account:', keeps: 'Your username, GitHub id and login, when the account was made, when your GitHub account was made, when you last logged in.', deletedWhen: 'You delete your account; or 365 days with no devices, no links and no login.' },
  { prefix: 'gh:', keeps: 'A pointer from your GitHub id to your username.', deletedWhen: 'With the account.' },
  { prefix: 'device:', keeps: 'One entry per logged-in machine: a label, when it was created and last seen, and a SHA-256 hash of its token (never the token).', deletedWhen: 'You log out or revoke it; unused for 180 days; or you delete your account.' },
  { prefix: 'invite:', keeps: 'An open invite: who made it, for which chat, who asked to join, and (for a directed invite) who it is for.', deletedWhen: 'It is used, denied, cancelled or expires (24 hours); or you delete your account.' },
  { prefix: 'devauth:', keeps: 'A login in progress (the GitHub device code, until you finish).', deletedWhen: 'Login finishes or expires (about 15 minutes).' },
  { prefix: 'oauth:', keeps: 'A browser sign-in in progress (a random state value).', deletedWhen: 'Used once, or after 10 minutes.' },
  { prefix: 'confirm:', keeps: 'A link request waiting for your click in the browser.', deletedWhen: 'You click, or after 10 minutes; or you delete your account.' },
  { prefix: 'dirinv:', keeps: 'A count of invites you sent to named people today (not who).', deletedWhen: 'Two days after the day it counts; or you delete your account.' },
  { prefix: 'stats:', keeps: 'Daily counts of logins, new accounts, invites, links and messages, plus the random ids of links used that day. No names, labels or text.', deletedWhen: '90 days.' },
  { prefix: 'block:', keeps: 'The usernames you blocked.', deletedWhen: 'You unblock them, or delete your account.' },
  { prefix: 'report:', keeps: 'A report you filed: who you reported, your reason (500 characters), when, and how many links you share. Never message text.', deletedWhen: '180 days.' },
  { prefix: 'repcount:', keeps: 'How many reports you filed today (for the daily limit).', deletedWhen: 'Two days after the day it counts; or you delete your account.' },
  { prefix: 'suspended:', keeps: 'That an account is suspended, when, and why.', deletedWhen: 'The operator lifts the suspension.' },
  { prefix: 'links', keeps: 'Who is linked to whom: usernames and chat labels.', deletedWhen: 'Someone unlinks, blocks, or deletes their account.' },
  { prefix: 'users', keeps: 'Self-hosted relays only: accounts made with a token, stored as a hash.', deletedWhen: 'The admin removes them, or they delete their account.' },
  { prefix: 'websecret', keeps: 'The relay\'s own key for signing browser cookies.', deletedWhen: 'Never (it is the relay\'s, not yours).' },
  { prefix: 'schema', keeps: 'The version of the relay\'s stored data.', deletedWhen: 'Never.' },
  { prefix: 'audit', keeps: 'A log of events: logins, links, who messaged whom and when, limits hit. Message text only where the operator turns that on (the hosted relay does not).', deletedWhen: '30 days (configurable), then deleted. Account deletion adds an entry; older entries age out.' },
  { prefix: 'keys:', keeps: 'Your signed device list: your public identity key and each device\'s public key and label, plus the list\'s signature. Never a private key.', deletedWhen: 'With the account. (Replaced whenever you publish a newer list.)' },
  { prefix: 'devlink:', keeps: 'A request to add a new device while it is pending: the new device\'s public key and label.', deletedWhen: 'Completed or after 10 minutes; or you delete your account.' },
];

export const DEVICE_IDLE_DAYS_DEFAULT = 180;
export const ACCOUNT_IDLE_DAYS = 365;
export const REPORT_DAYS = 180;

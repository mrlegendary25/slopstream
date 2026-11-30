// How the conformance kit observes Claude Desktop's bridge: everything arrives in the inbox, read with check_inbox.
// The config is global, so the kit points it at a temporary file and includes that file in the install snapshot.
import path from 'node:path';
import generic from '../generic/conformance.js';

export default {
  ...generic,
  processEnv: (tmp) => ({ SLOPSTREAM_CLAUDE_DESKTOP_CONFIG: path.join(tmp, 'claude_desktop_config.json') }),
  watch: (tmp) => path.join(tmp, 'claude_desktop_config.json'),
};

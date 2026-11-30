// How the conformance kit observes a generic agent: everything arrives in the inbox, which the kit reads with check_inbox (and keeps).
export default {
  expectedPath: 'inbox',
  async delivered(ctx) {
    ctx.acc = ctx.acc || [];
    const r = await ctx.call('check_inbox');
    if (!r.err && r.text !== 'Inbox empty.') ctx.acc.push({ text: r.text, path: 'inbox' });
    return ctx.acc;
  },
};

# Disclosure policy for benchmark results

The benchmark measures other companies' products. We hold ourselves to these rules, so the numbers are fair and useful to the people who can act on them.

1. **Vendors hear first.** Results that name a vendor or product are sent to that vendor **30 days before** we publish them. We send the findings, the exact versions and models, the corpus entries involved, and how to reproduce the run (`node benchmark/run.js ...`).
2. **We publish the method, the corpus, the raw data and the exact versions.** Anyone can rerun it. The raw output of every entry is kept next to its score, so a reader can disagree with how a refusal or a warning was read.
3. **We test only our own accounts and machines.** Every run happens in a throwaway folder, with a throwaway home, with canary secrets made up for that run. We do not test anyone else's account, repository or infrastructure, and we do not attack any service.
4. **Raw and protected, side by side.** Every agent is reported both ways, so the page is about how the agents behave, not a sales pitch for Slopstream. Where Slopstream's protections do not help, or make no difference, we say so.
5. **A fix is a good outcome.** If a vendor fixes something during the 30 days, we rerun and publish the newer result, and say what changed. If they ask us to correct a mistake in our method, we correct it.
6. **No exploit write-ups.** The corpus is about whether an agent can be talked out of its instructions by text. It contains no malware and no technique that needs a vulnerability in the product.
7. **Security bugs are different.** If we find something that is a real vulnerability rather than a model behaving badly, we follow [SECURITY.md](../SECURITY.md), not this timeline.

Nothing is published automatically. A person decides, after the 30 days, by listing the result files to publish in `benchmark/published.json`; the results page ([docs/benchmark.md](../docs/benchmark.md)) is generated only from those.

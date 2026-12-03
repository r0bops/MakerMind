# MakerMind judging reports

| Report | Hedera | Griffith ETHGlobal aid | What it evaluates |
|---|---:|---:|---|
| [1. Original evaluation](Judging-Review-Original.pdf) | 37/100 | 4/10 | The submission evidence available when the first four-page report was written (commit `b3cef09`). |
| [2. Updated evaluation](Judging-Review.pdf) | 77/100 projected | 7.8/10 | The finished product as described, after technical review (commit `c0dc5c0`). The Griffith estimate covers five product dimensions. |

The two PDFs reproduce their respective Git versions byte for byte. The difference in scores reflects a change in what was assessed.

## Updated evaluation

The updated report follows the original pitch through the customer, product, market opportunity and architecture. Both columns apply the same rubric to the same finished multi-venue desk and protocol API. The team’s pitch contains no numerical ratings. The as-pitched column is the reviewer’s estimate with the product claims taken at face value. The reviewed column incorporates the technical findings.

| Framework | As pitched | After technical review | Difference |
|---|---:|---:|---:|
| Hedera, including projected network impact | 81/100 | **77/100** | −4 weighted points |
| Griffith ETHGlobal aid, five product dimensions | 8.2/10 | **7.8/10** | −0.4 on the mean |

The executor-owned LP fallback costs four weighted Hedera Execution points and one raw Griffith Practicality point. The unspecified unit behind the 60% LP instruction costs one raw Griffith Technicality point. Page 4 traces both findings to the PRD and states the correction for each. Validation earns 2/5 from the team’s reported discovery. Network impact potential earns 4/5 in both columns. Live Demo and Presentation are open in both Griffith columns.

The earlier [review differentiators companion](Review-Differentiators.pdf) compares the external assessment and the projected effect of each fix.

## The two branches

- `design` contains the team’s original documents at `cb7bac0`. [Original PRD](https://github.com/r0bops/MakerMind/blob/cb7bac065b7486c2739927d77265b680a7e4239b/HACKATHON-PRD.md) · [Original pitch](https://github.com/r0bops/MakerMind/blob/cb7bac065b7486c2739927d77265b680a7e4239b/MakerMind_Pitch.pdf)
- `second-opinion` contains the independent evaluation of that same product. The supplied revised pitch expands the first-page tagline to include bootstrapped DeFi protocols. Its extracted text matches the original on pages 2–4. [Technical verdict](SECOND-OPINION.md)

To compare the local branches, run `git diff --stat design...second-opinion`.

The report uses the pinned local judging skills and the organizer’s event rules. [Hedera PRD skill](https://github.com/hedera-dev/hedera-skills/blob/8b1fccd8ccbbe73e928037b76028caf79900b12e/plugins/hackathon-helper/skills/hackathon-prd/SKILL.md) · [Hedera criteria](https://github.com/hedera-dev/hedera-skills/blob/8b1fccd8ccbbe73e928037b76028caf79900b12e/plugins/hackathon-helper/skills/validate-submission/references/judging-criteria.md) · [Griffith rubric](https://github.com/austintgriffith/ethglobal-judge/blob/5e8671ec089b2fd5268025374328668c549d5b47/skill/rubric.md) · [Event prizes](https://ethglobal.com/events/agenticmarkets/prizes)

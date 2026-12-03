# A narrower hackathon product for MakerMind

**Independent design review · 3 December 2026 · Baseline cb7bac0**

The team’s strongest idea is that an LP should see what they give up by acting. For this event, give one owner a dated cash or inventory obligation, one controlled SaucerSwap V2 position and a choice they can verify. This is a narrower proposal than the team’s market-making desk. It tests whether an owner values bounded delegation and a defensible decision before the team attempts to demonstrate superior returns.

| Decision | Original team proposal | Independent second view |
|---|---|---|
| First customer and job | Independent LP or protocol deciding where, when and how to make markets | One LP with an existing position who needs a specific asset by a deadline and wants to preserve the remaining liquidity |
| Objective | Maximize expected risk-adjusted terminal wealth relative to holding | First satisfy the owner’s limits, local asset, amount and deadline. Then choose the least costly feasible action. Compare its expected cost and resulting portfolio with holding and a fixed rule. |
| Judge interaction | A weekend equity shock prompts distinct actions at three venues | A judge changes one input. The operator either chooses a different action or explains why it cannot meet the obligation. One approved action actually settles. |
| Venue and authority | Hedera AMM, Hedera order book and separately funded Robinhood position, with HCS coordination | One owner-withdrawable Hedera vault. A second venue earns inclusion only after the first path repeats and the second serves a separately funded obligation. |
| Evidence of value | Three-desk soak, shadow reports, partner feedback and projected network activity | Demonstrated owner exit, recipient balance change, cost of the best rejected option, and one independent LP testing a real constraint. Count external owners separately from agent accounts. |
| What this gives up | Breadth across quoting, JIT and protocol customers | No claim about optimal spreads, profitable stock-token liquidity or production returns. The original desk and intelligence API remain hypotheses for subsequent pilots. |

## A decision a judge can reproduce

In a recorded Hedera testnet snapshot at block **43,885,378**, reference position **#396** was above its entire WHBAR/SAUCE range. Its liquidity was 164,199,401,954 units, its ticks were −9,540 to −8,340 and spot was −6,520. At that state the principal was entirely SAUCE. Under a hypothetical 13 test SAUCE shortfall with no idle or already-owed funds, integer range math gives a minimum decrease of **338,741,658 liquidity units** (about 0.20630%). One fewer liquidity unit misses the target by one raw SAUCE unit. Even a full withdrawal releases zero WHBAR principal at that price.

That is a historical, third-party sizing example. Acquire a team-controlled position, read its actual tick, liquidity and accrued amounts, and use the new values in the demo. A separate historical Tidepool withdrawal supplies a reference for checking the manager event, collection and beneficiary token transfers. [SaucerSwap deployments](https://docs.saucerswap.finance/developers/contracts) · [Reference withdrawal and logs](https://testnet.mirrornode.hedera.com/api/v1/contracts/results/0xb8132ee09d555da31bab3a66daf33e305269eda8b808a6e2b2de8b78cee6f7b4)

1. **Start with a funded owner.** Display the due asset, amount, beneficiary and deadline; the vault’s idle balances, NFT owner, position range and reserved fees; and the allowed actions.
2. **Compare alternatives.** Use idle cash, hold the LP, collect amounts already owed, partially release principal or make a guarded residual sale. Mark each infeasible alternative with the specific binding constraint. Compare net amounts after fees, size-dependent slippage and the opportunity cost of removing liquidity.
3. **Change one fact.** Make idle cash sufficient, change the due token, or make a required price source stale. The decision must change when the feasible set changes. If withdrawing the LP returns an unwanted asset, it remains an inventory position until a separately authorized sale settles.
4. **Settle and recover.** The contract enforces the signer, amount, recipient, minimum proceeds, expiry and mandate version. Show the actual decrease, collection and receiver credit, the remaining NFT and the owner’s ability to revoke and exit. An HCS record can link the recommendation to the receipt. The actual ledger deltas establish delivery.

The AI’s job is to identify the relevant evidence, resolve an ambiguous market or mandate condition, and explain which alternatives still apply. Deterministic code ranks and sizes them. Compare the same case with a fixed rule and a single-investigator baseline. Add a second model only when it catches a material error or improves the decision under the same data and cost budget. If everything needed for a decision is already structured and static, the rules-only baseline should be able to match it.

## Delivery gates

| Gate | Evidence needed | Scope if it fails |
|---|---|---|
| Team custody and recovery | Funded vault, verified LP ownership, direct owner revocation and withdrawal under failure conditions | Use a restricted, owner-withdrawable idle-inventory vault. Remove the managed-LP claim. |
| Financial operation | An AI-selected action on Hedera; exact pre/post position, recipient balances, fees, and executable alternative or refusal | Present the research as research. The Smartest DeFi Agent execution requirement remains open. |
| External validation | An interviewed LP brings a position or real limit, tries the shadow result, gives permission to quote, and repeats a changed flow | Report interview findings as discovery. Count actual pilots, activity and deposits only when observed. |
| Uniswap extension | The core repeats twice. A second local obligation, funded vault, official venue, price/size quote, authorized test swap and reconciled recipient credit are available. Complete the sponsor feedback requirements. | Keep the single-venue Hedera submission. Remote inventory cannot pay a Hedera obligation without an agreed transfer path. |
| Robinhood equity execution | Authentic test assets, deployer provenance, current executable depth, matched asset-specific reference, controlled mint/decrease/collect and owner exit | Keep stock tokens as a sourced, labeled research case. A separately operated historical testnet pool is a verification lead. |

For the next pitch, put the owner’s starting position, the discarded alternatives and the transaction outcome on the same page. The team’s reported interviews concern forex-stablecoin LPs. A validated FX basis or delayed-redemption case speaks directly to those users. Use the equity-weekend scenario when a relevant holder and credible hedge evidence are available.

The [judging review](Judging-Review.pdf) scores the team’s documents on their own terms and explains the observations above. [Team design snapshot](https://github.com/r0bops/MakerMind/tree/cb7bac065b7486c2739927d77265b680a7e4239b) · [Event prize terms](https://ethglobal.com/events/agenticmarkets/prizes) · [Hedera rubric](https://github.com/hedera-dev/hedera-skills/blob/8b1fccd8ccbbe73e928037b76028caf79900b12e/plugins/hackathon-helper/skills/validate-submission/references/judging-criteria.md) · [ETHGlobal judging aid](https://github.com/austintgriffith/ethglobal-judge/blob/5e8671ec089b2fd5268025374328668c549d5b47/skill/rubric.md)

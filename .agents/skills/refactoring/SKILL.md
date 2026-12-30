---
name: refactoring
description: Simplify existing code while preserving observable behavior. Use for restructuring, removing duplicated state, or consolidating transitions. Compare before and after, including seeded gameplay scenarios. Keep changes to game rules separate.
metadata:
  version: 1.3.0
---

# Refactoring

Start from [the project rules](../../../AGENTS.md) and the agreed observable contract. Preserve decisions, timing guarantees and allowed variation. Treat an explicitly requested behavior change as a separate fix with its own regression test.

## Check the model before preserving it

- Separate user decisions, documented rules, actual outcomes and implementation choices.
  A passing test may preserve an assumption. Before restructuring a complex calculation,
  consider a [simpler approximation](../../../AGENTS.md#достаточная-точность). If it removes
  substantial complexity, propose it with the gameplay impact. Keep any change to the
  agreed behavior separate from the refactor until the user accepts it.
- Trace existing decisions across systems with the [architecture workflow](../code-review/references/architecture.md).
  Check which actor made the choice, for which target, when it expires and what permits
  another roll. Check for duplicate decisions even when the types and names differ.
- Try removing a field together with its supporting transitions. State what the player
  would lose, and which states, writes or synchronization paths the alternative eliminates.
  Compare the same ordinary scene, interruption and coincident events at typical game scale.
- For a large refactor, work one scenario at a time. Preserve a list of the fields and
  boundaries reviewed. Recheck the combined outcome after integrating each part.

## Preserve the behavior that matters

1. **Record the baseline.** Trace writers and readers of the affected state, including UI, world snapshots and background processing where applicable. Identify invariants, accepted limitations and any existing failures before editing.
2. **Choose a distinguishing scenario.** Save a real starting fixture and inputs. Exercise the normal path and an interruption that could leave stale state. When timing matters, check the decision before, at and after a deadline. Verify the allowed interval for a periodic check.
3. **Compare like with like.** For random gameplay, repeat with the same seed and input order. Compare outcomes, active tasks, persistent effects and the next RNG draw in the test. Compare meaningful checkpoints across representations. Do not mask changes to order, target or timing by normalizing them away.
4. **Investigate the first difference.** Determine whether the divergence is a regression, an authorized fix or within a documented tolerance. Keep a focused test that fails for an actual regression. A matching general playthrough can miss rare event combinations.

---

## The Quality Gates

Apply these checks to the changed units. Keep unrelated debt separate. Report missing tools and unverified checks explicitly. Use measurements to find risks and check the actual design before extracting helpers.

### 1. `risk-gate` (Complexity & CRAP Score)

- **Rule**: Reduce each function under **CRAP 10** by splitting it, by testing it, or both. Consider whether case statements are worth reducing.
- **The Formula**: $\text{CRAP} = \text{CC}^2 \times (1 - \text{coverage})^3 + \text{CC}$.
  - If Cyclomatic Complexity ($\text{CC}$) is $\ge 10$, the function will fail even with 100% test coverage—it _must_ be decomposed.

### 2. `clone-check` (Structural Duplication)

- **Rule**: Eliminate structural duplication that ranks **0.8 or above** (or $\ge 80\%$).
- Extract repeated logic, algorithmic patterns, or mirrored workflows into clean, reusable functions or shared classes. Check if a canonical helper already exists in the project before creating a new utility.

### 3. `mutant-gate` (Mutation Testing)

- **Rule**: Cover the uncovered. Kill the survivors. Delete dead code.
- Injects programmatic mutations (inverting comparison operators, arithmetic, or booleans) to verify that tests actually assert behavior.
  - **Killed mutant**: Test suite fails (Good—test verified behavior).
  - **Surviving mutant**: Inspect whether the changed outcome is reachable. Strengthen assertions for meaningful differences. Record equivalent mutations separately without adding production branches to exercise them.

### 4. `simplification-gate` (Conceptual Reduction & "Code Judo")

- **Rule**: Delete complexity rather than rearranging it. A refactor that leaves the same number of concepts or merely moves messy code into helper functions has failed.
- **No thin wrappers**: Delete identity wrappers and pass-through abstractions that add indirection without buying clarity or protection.
- **Anti-spaghetti**: Clean up ad-hoc flags, booleans, and scattered special cases introduced during quick bug fixes or Green phases.
- **File decomposition**: Decompose files approaching or exceeding 1,000 lines into focused, cohesive modules.

---

## Native Tooling Matrix by Language

Execute the corresponding native CLI tool for the project being refactored:

| Ecosystem                   | `risk-gate` ($\text{CRAP} / \text{CC} < 10$)         | `clone-check` (Duplication $< 0.8$) | `mutant-gate` (Mutation Kill)                  |
| :-------------------------- | :--------------------------------------------------- | :---------------------------------- | :--------------------------------------------- |
| **Universal (150+ langs)**  | Check linter complexity rules                        | `npx jscpd --threshold 80 <path>`   | —                                              |
| **TypeScript / JavaScript** | `npx eslint --rule 'complexity: ["error", 10]'`      | `npx jscpd --threshold 80 src/`     | `npx stryker run`                              |
| **Go**                      | `gocyclo -over 10 .` or `golangci-lint run`          | `npx jscpd --threshold 80 .`        | `go-mutesting ./...`                           |
| **Rust**                    | `cargo clippy -- -D clippy::cognitive_complexity`    | `npx jscpd --threshold 80 src/`     | `cargo mutants`                                |
| **Python**                  | `radon cc -s -n B .` or `flake8 --max-complexity 10` | `npx jscpd --threshold 80 .`        | `mutmut run`                                   |
| **Java / JVM**              | Checkstyle `CyclomaticComplexity` or Sonar           | `npx jscpd --threshold 80 src/`     | `mvn org.pitest:pitest-maven:mutationCoverage` |

### Execution

Group related checks into a command or a temporary runner and retain the result of each. Use the project's available tooling. Keep temporary reports and dependencies outside the working tree. A complexity count alone cannot establish CRAP without coverage. A duplicate-line percentage does not measure pairwise similarity.

---

## Architectural Disciplines

Refactoring must drive the code toward the following architectural standards:

### Delete Complexity Rather Than Rearranging It ("Code Judo")

- Look for opportunities to reframe the model so that whole branches, helpers, modes, or layers disappear entirely.
- Prefer solutions that make the code feel inevitable in hindsight.
- Assume there is often a structural move that uses the existing architecture more cleanly rather than layering on new code.

### Direct & Boring Over Generic Magic

- Prefer direct, legible code over "clever" indirection, generic wrappers, or loose typing (`any`/`unknown`).
- Strip out identity abstractions and pass-through helpers that add cognitive overhead without real benefits.

### Simplify state and exceptions

- Identify the owner, independent meaning and lifetime of each field. Derive live values from their owner and preserve history that cannot be reconstructed, such as a prior roll or a hidden target's last known position.
- Prefer one transition for related updates. Represent exclusive alternatives as a discriminated union. Keep independently expiring facts separate. Remove redundant flags, writers and copied values together with their readers.
- Try deleting a special branch before adding machinery. If the simpler path stays within the accepted contract, remove the exception and test the actual guarantee. Retain a brief explanation for a surprising tolerance. Do not silently relax a requirement or hide an invariant violation.
- Check [preconditions](../../preconditions.md) before introducing a defensive branch. A new check requires a reachable path that can invalidate its assumption.

### Canonical Reuse & Layer Cleanliness

- Keep logic in the canonical layer. Feature logic must not leak into shared paths.
- Reuse existing canonical utilities instead of creating near-duplicate helpers.

### Model the Domain

- Put the domain in a structure that makes illegal states impossible to represent.
- Maintain a glossary of domain terms in documentation or domain models.
- If existing code is already clear and local, leave it alone.

### Boundary Discipline

- Check data where it enters the system boundaries.
- Inside system boundaries, trust it.
- Keep business logic in pure, deterministic functions without side-effects.

### Type System Discipline

- Make the illegal value impossible to write.
- Parse outside data once, where it comes in (parse, don't validate).
- Do not silence compiler, type-checker, or linter warnings with suppressions.

### Make Operations Idempotent & Atomic

- Preserve idempotency where retries are allowed. A second valid game command may intentionally cost time or resources.
- Structure related updates into atomic operations rather than leaving state half-applied.

### Separate Before Serializing Shared State

- If two components do not need the same mutable state, give each its own.
- If they do need shared state, allow only one writer, and enforce that single writer strictly in the structure.
- Avoid unnecessary sequential orchestration when independent tasks can execute in parallel.

---

## Verification workflow

1. Run baseline tests before editing. Add characterization tests for uncovered decisions. Separate already failing cases from new failures.
2. Run the risk and clone checks. Select a cohesive change that removes complexity at its source. Update types, producers, consumers and fixtures together.
3. After each step, run focused regressions and compare the selected checkpoints. Test cancellation and resumption where relevant. Check active and background paths when both execute the rule.
4. Run mutation tests on the changed units. Account for all survivors. Verify that no regression test depends on a deleted internal flag or forces one specific outcome where the rules allow several.
5. At integration, run the full suite, build and lint per project instructions. Run [region balance checks](../../../docs/new/region-group-behavior-review.md#баланс-сражений) when combat math, composition, reaction windows or readiness can change and at final acceptance of that subsystem. Avoid rerunning them for each representation-only step.
6. Report the simplification, checks, remaining limitations and any differences from baseline. Report an out-of-scope defect separately.

---
name: code-review
description: Review an implementation, fix or refactor for correctness, state ownership, readability, security and performance. Use for code and architecture reviews, including regression checks. For a new design before coding, use feature-design.
metadata:
  version: 1.3.0
---

# Code Review and Quality

## Overview

Multi-dimensional code review with quality gates. Every change gets reviewed before merge — no exceptions. Review covers five axes: correctness, readability, architecture, security, and performance.

### Scope

For a review request, report findings without changing the implementation. If fixes are also requested, stay within scope and verify each fix. Identify unrelated working-tree changes first.

Use a standard review for a feature, fix, refactor or pre-merge check. For an architectural review or a critical change, follow state and execution paths across modules, including unchanged consumers. Apply the same standard of evidence in both modes. Keep sound local code and accepted trade-offs.

For an architectural review, start with the [architecture workflow](references/architecture.md).
Inventory fields before reading implementation details. Follow decisions across systems, test a
simpler model against the same scenarios and account for unreviewed areas. For a large review,
use one coordinator and independent scenario reviews when delegation is authorized. Otherwise
run the same passes sequentially. A diff alone cannot establish subsystem coverage.

## The Five-Axis Review

Every review evaluates code across these dimensions:

### 1. Correctness

Does the code do what it claims to do?

- Does it match the spec or task requirements?
- Which boundary conditions can real callers reach? Trace the path before recommending a guard. See [preconditions](../../preconditions.md).
- Are error paths handled (not just the happy path)?
- Does it pass all tests? Are the tests actually testing the right things?
- Are there off-by-one errors, race conditions, or state inconsistencies?

### 2. Readability & Simplicity

Can another engineer (or agent) understand this code without the author explaining it?

- Are names descriptive and consistent with project conventions? (No `temp`, `data`, `result` without context)
- Is the control flow straightforward (avoid nested ternaries, deep callbacks)?
- Is the code organized logically (related code grouped, clear module boundaries)?
- Are there any "clever" tricks that should be simplified?
- **Could this be done in fewer lines?** (1000 lines where 100 suffice is a failure)
- Does each abstraction simplify a concrete scenario or enforce a real boundary?
- Which gameplay outcome needs the extra precision? If a [simpler approximation](../../../AGENTS.md#достаточная-точность) removes substantial complexity, show a reachable difference and what code it eliminates. Present any proposed change to the agreed tolerance as an optional design decision.
- **Delete complexity instead of rearranging it ("Code Judo"):** Look for opportunities to reframe the design so that whole branches, helpers, modes, or layers disappear entirely. Prefer solutions that make the code feel inevitable in hindsight.
- **Direct, boring code over magic & thin indirection:** Flag thin wrappers, pass-through helpers, or identity abstractions that add indirection without buying clarity. Be skeptical of generic mechanisms that obscure simple data shapes.
- Would comments help clarify non-obvious intent? (But don't comment obvious code.)
- Are there dead code artifacts: no-op variables (`_unused`), backwards-compat shims, or `// removed` comments?

### 3. Architecture

Does the change fit the system's design?

- Does it follow existing patterns or introduce a new one? If new, is it justified?
- For mutable data, orders, timing or transitions, use the [state lifecycle checklist](references/state-lifecycle.md). Inspect every added or changed field, including flags and copies of derived values.
- Trace a normal action and a reachable interruption. Look for special cases that can be removed by changing ownership or using an existing transition. Justify any extra layer with a concrete need.
- **Model the domain:** Does the domain structure make illegal states impossible to represent? Is there a clear glossary of domain terms? If existing code is already clear and local, leave it.
- **Boundary discipline:** Is outside data checked/parsed where it enters? Inside boundaries, is it trusted? Is core business logic isolated in pure functions?
- **Type system discipline:** Are illegal values impossible to write? Is external data parsed once at ingestion? Are compiler or linter errors/warnings silenced (never allow `@ts-ignore`, `# noqa`, or compiler suppression without explicit justification)? Question unnecessary optionality, `unknown`, `any`, or cast-heavy code when a clearer type boundary should exist.
- **Canonical reuse & layer discipline:** Keep logic in the canonical layer. Feature logic must not leak into shared paths or APIs. Always reuse existing canonical utilities/helpers rather than introducing bespoke near-duplicates.
- **Idempotency and atomicity.** Are operations that promise safe retries idempotent? Are related updates atomic?
- **Shared state & concurrency:** If components do not need the same mutable state, does each have its own? If they do share state, is there only a single writer enforced by structure? Flag unnecessary sequential async operations when independent tasks can execute cleanly in parallel.
- Are dependencies flowing in the right direction (no circular dependencies)?
- Is the abstraction level appropriate (not over-engineered, not too coupled)?

### 4. Security

For security-sensitive changes, use the [security checklist](references/security-checklist.md).

- Is user input validated and sanitized?
- Are secrets kept out of code, logs, and version control?
- Is authentication/authorization checked where needed?
- Are SQL queries parameterized (no string concatenation)?
- Are outputs encoded to prevent XSS?
- Are dependencies from trusted sources with no known vulnerabilities?
- Is data from external sources (APIs, logs, user content, config files) treated as untrusted?
- Are external data flows validated at system boundaries before use in logic or rendering?

### 5. Performance

When timing or resource use matters, use the [performance checklist](references/performance-checklist.md).

- Any N+1 query patterns?
- Any unbounded loops or unconstrained data fetching?
- Any synchronous operations that should be async?
- Any unnecessary re-renders in UI components?
- Any missing pagination on list endpoints?
- Any large objects created in hot paths?

## Change Sizing

Small, focused changes are easier to review, faster to merge, and safer to deploy. Target these sizes:

```
~100 lines changed   → Good. Reviewable in one sitting.
~300 lines changed   → Acceptable if it's a single logical change.
~1000 lines changed  → Too large. Split it.
```

### File-Growth Boundary Rule (The 1,000-Line Threshold)

In addition to PR diff size, monitor target file size:

- **Do not let a PR push a file from under 1k lines to over 1k lines without a very strong reason.**
- Treat this as an immediate code-quality smell. Prefer extracting helpers, subcomponents, modules, or local abstractions instead of letting a file sprawl past 1,000 lines.
- If the diff crosses that threshold, explicitly request that the file be decomposed before or alongside the change.

**What counts as "one change":** A single self-contained modification that addresses one thing, includes related tests, and keeps the system functional after submission. One part of a feature — not the whole feature.

**Splitting strategies when a change is too large:**

| Strategy          | How                                                     | When                    |
| ----------------- | ------------------------------------------------------- | ----------------------- |
| **Stack**         | Submit a small change, start the next one based on it   | Sequential dependencies |
| **By file group** | Separate changes for groups needing different reviewers | Cross-cutting concerns  |
| **Horizontal**    | Create shared code/stubs first, then consumers          | Layered architecture    |
| **Vertical**      | Break into smaller full-stack slices of the feature     | Feature work            |

**When large changes are acceptable:** Complete file deletions and automated refactoring where the reviewer only needs to verify intent, not every line.

**Separate refactoring from feature work.** A change that refactors existing code and adds new behavior is two changes — submit them separately. Small cleanups (variable renaming) can be included at reviewer discretion.

## Change Descriptions

Every change needs a description that stands alone in version control history.

**First line:** Short, imperative, standalone. "Delete the FizzBuzz RPC" not "Deleting the FizzBuzz RPC." Must be informative enough that someone searching history can understand the change without reading the diff.

**Body:** What is changing and why. Include context, decisions, and reasoning not visible in the code itself. Link to bug numbers, benchmark results, or design docs where relevant. Acknowledge approach shortcomings when they exist.

**Anti-patterns:** "Fix bug," "Fix build," "Add patch," "Moving code from A to B," "Phase 1," "Add convenience functions."

## Review Process

### Pre-Review Triage Script

For a diff review, start with the [triage script](scripts/triage_diff.py) from the repository root. Match the mode to the actual scope. A full-system audit also needs unchanged paths. Exclude unrelated changes from your conclusions.

```bash
python .agents/skills/code-review/scripts/triage_diff.py --mode working --include-untracked --json
```

Supported modes and flags:

- `--mode working|staged` — inspect working tree or staged changes (with optional `--include-untracked` in `working` mode)
- `--base <ref>` — inspect branch diff against `<ref>...HEAD`
- `--pr <number>` — inspect a GitHub PR via `gh pr diff`
- `--repo <path>` — target repository path (defaults to `.`)
- `--json` — emit machine-readable JSON

The triage report surfaces change sizing (`~100` / `~300` / `~1000` line thresholds), 1,000-line file-growth boundary alerts, suppression/smell pattern hits (`@ts-ignore`, `# noqa`, `console.log(`, `TODO`, secret patterns, etc.), test-to-code ratio, and dependency manifest changes.

### Step 1: Understand the Context

Read the relevant contract, actual types and subsequent user decisions. Reuse an established priority in equivalent situations. Separate observable requirements from suggested field names or sample tuning. Identify documented tolerances before classifying a deviation.

```
- What is this change trying to accomplish?
- What spec or task does it implement?
- What is the expected behavior change?
```

### Step 2: Check the contract against the tests

For an architecture review, record the field inventory and the simplest plausible model
before looking at the tests. Tests reveal what the implementation protects. Check the
source of a rule before treating it as an accepted limitation.

```
- Do tests exist for the change?
- Do they test behavior (not implementation details)?
- Does the test distinguish the expected outcome from the actual failure?
- For events that can coincide, is their order covered at the boundary?
- Does the test allow every outcome the contract explicitly permits?
- Do tests have descriptive names?
- Would the tests catch a regression if the code changed?
```

### Step 3: Review the Implementation

Walk through the code with the five axes in mind:

```
For each file changed:
1. Correctness: Does this code do what the test says it should?
2. Readability: Can I understand this without help?
3. Architecture: Does this fit the system?
4. Security: Any vulnerabilities?
5. Performance: Any bottlenecks?
```

### Step 4: Categorize Findings

Start with a reachable scenario and its consequence. Cite the location, expected behavior and evidence. Assess frequency, impact and the simplest safe correction, including the cost of new flags, checks, phases or synchronization. Apply [the project rules](../../../AGENTS.md).

- Treat invariant violations, inconsistent state, data loss and blocked play as required fixes even if rare. Report a confirmed contract violation separately from tolerated variation.
- Prefer a local fix for a real error. For a rare, harmless variation within the contract that needs disproportionate machinery, keep the simpler path. If surprising, suggest a short comment at the decision point explaining the tolerance and its reason.
- Do not reopen an accepted limitation without changed requirements, new evidence about impact or frequency, or a simpler solution. Label a new simplification as optional. A hypothetical sequence alone is insufficient grounds for a finding.

Label findings by severity.

| Prefix                        | Meaning            | Author Action                                           |
| ----------------------------- | ------------------ | ------------------------------------------------------- |
| _(no prefix)_                 | Required change    | Must address before merge                               |
| **Critical:**                 | Blocks merge       | Security vulnerability, data loss, broken functionality |
| **Nit:**                      | Minor, optional    | Author may ignore — formatting, style preferences       |
| **Optional:** / **Consider:** | Suggestion         | Worth considering but not required                      |
| **FYI**                       | Informational only | No action needed — context for future reference         |

This prevents authors from treating all feedback as mandatory and wasting time on optional suggestions.

#### Presumptive Blockers

Check these structural risks. Tie a blocking verdict to a demonstrated defect or a breached project rule. Avoid demanding extra abstractions for their own sake.

1. **Missed Structural Simplification ("Code Judo"):** The PR preserves large amounts of incidental complexity when a visible re-framing would delete whole branches, helpers, or states.
2. **File Size Explosion:** The PR pushes a file from under 1,000 lines to over 1,000 lines without decomposing it first.
3. **Scattered exceptions:** Separate branches or flags implement the same transition inconsistently across paths.
4. **Boundary & Layer Leaks:** Feature-specific logic leaks into shared modules, or implementation details leak through public APIs.
5. **Canonical Helper Duplication:** Bespoke logic is introduced where a canonical codebase utility or standard library function already exists.
6. **Thin Wrappers & Generic Magic:** New identity wrappers, pass-through layers, or cast-heavy contracts (`any`, unnecessary `unknown`, loose shapes) that add indirection without buying clarity.
7. **Unnecessary Sequential Orchestration & Non-Atomic State:** Independent async operations serialized without reason, or partial-update logic that leaves state half-applied on failure.

### Step 5: Verify the Verification

Check the author's verification story:

```
- What tests were run?
- Did the build pass?
- Was the change tested manually?
- Are there screenshots for UI changes?
- Is there a before/after comparison?
```

## Scope and cleanup

- After a change, check for orphaned fields, functions and compatibility shims. Trace callers, serialized data and public consumers before recommending removal.
- In an authorized refactor, remove verified leftovers of the replaced behavior. Ask only when a consequential choice remains unresolved, such as compatibility with existing saves.
- Review large changes in coherent slices, then trace one scenario across their boundaries. When an independent review is requested, share the contract and verification evidence.

## Handling Disagreements

When resolving review disputes, apply this hierarchy:

1. **Technical facts and data** override opinions and preferences
2. **Style guides** are the absolute authority on style matters
3. **Software design** must be evaluated on engineering principles, not personal preference
4. **Codebase consistency** is acceptable if it doesn't degrade overall health

Keep unresolved defects visible. An accepted tolerance with a clear rationale is a design decision. Recheck it only under the conditions in Step 4.

## Honesty in Review

When reviewing code — whether written by you, another agent, or a human:

- **Don't rubber-stamp.** "LGTM" without evidence of review helps no one.
- **Don't soften real issues.** "This might be a minor concern" when it's a bug that will hit production is dishonest.
- **Quantify problems when possible.** "This N+1 query will add ~50ms per item in the list" is better than "this could be slow."
- **Push back on approaches with clear problems.** Sycophancy is a failure mode in reviews. If the implementation has issues, say so directly and propose alternatives.
- **Accept override gracefully.** If the author has full context and disagrees, defer to their judgment. Comment on code, not people — reframe personal critiques to focus on the code itself.

## Dependency Discipline

Part of code review is dependency review:

**Before adding any dependency:**

1. Does the existing stack solve this? (Often it does.)
2. How large is the dependency? (Check bundle impact.)
3. Is it actively maintained? (Check last commit, open issues.)
4. Does it have known vulnerabilities? (`npm audit`)
5. What's the license? (Must be compatible with the project.)

**Rule:** Prefer standard library and existing utilities over new dependencies. Every dependency is a liability.

## The Review Checklist

```markdown
## Review: [PR/Change title]

### Context

- [ ] I understand what this change does and why

### Correctness

- [ ] Change matches spec/task requirements
- [ ] Reachable boundaries and tolerances checked
- [ ] Error paths handled
- [ ] Tests cover the change adequately

### Readability

- [ ] Names are clear and consistent
- [ ] Logic is straightforward
- [ ] No unnecessary complexity

### Architecture

- [ ] Follows existing patterns
- [ ] No unnecessary coupling or dependencies
- [ ] Each fact has an owner and lifetime. Derivable fields and redundant flags have been challenged.
- [ ] Cancellation, re-entry and simultaneous events preserve the intended invariants.

### Security

- [ ] No secrets in code
- [ ] Input validated at boundaries
- [ ] No injection vulnerabilities
- [ ] Auth checks in place
- [ ] External data sources treated as untrusted

### Performance

- [ ] No N+1 patterns
- [ ] No unbounded operations
- [ ] Pagination on list endpoints

### Quality Gates & Structural Invariants

Use the refactoring measurements for changed code within their applicable scope. Report any measurements you could not verify.

- [ ] `risk-gate`: All functions evaluated have CRAP < 10 (split or tested appropriately)
- [ ] `clone-check`: Zero duplicate code blocks with structural similarity >= 0.8
- [ ] `mutant-gate`: Zero surviving mutants on changed units (mutation testing passes)
- [ ] `file-size`: No modified file crosses the 1,000-line mark without decomposition
- [ ] `spaghetti-check`: No ad-hoc special-case conditionals bolted onto existing shared paths
- [ ] `simplicity`: Complexity deleted rather than rearranged (no thin pass-through wrappers)

### Verification

- [ ] Tests pass
- [ ] Build succeeds
- [ ] Manual verification done (if applicable)

### Verdict

- [ ] **Approve** — Ready to merge
- [ ] **Request changes** — Issues must be addressed
```

## See Also

- For refactoring rules, CRAP formulas, duplication, and mutation gates, see [refactoring](../refactoring/SKILL.md)
- For detailed security review guidance, see `references/security-checklist.md`
- For performance review checks, see `references/performance-checklist.md`

## Common Rationalizations

| Rationalization                      | Reality                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| "It works, that's good enough"       | Working code that's unreadable, insecure, or architecturally wrong creates debt that compounds.                           |
| "I wrote it, so I know it's correct" | Authors are blind to their own assumptions. Every change benefits from another set of eyes.                               |
| "We'll clean it up later"            | Later never comes. The review is the quality gate — use it. Require cleanup before merge, not after.                      |
| "AI-generated code is probably fine" | AI code needs more scrutiny, not less. It's confident and plausible, even when wrong.                                     |
| "The tests pass, so it's good"       | Tests are necessary but not sufficient. They don't catch architecture problems, security issues, or readability concerns. |

## Red Flags

- PRs merged without any review
- Review that only checks if tests pass (ignoring architecture, spaghetti growth, and maintainability)
- "LGTM" without evidence of actual review
- Pushing a file over 1,000 lines without decomposing it first
- Bolting "weird if statements in random places" to solve a local edge case
- Refactoring that moves lines around or adds thin wrappers without reducing cognitive complexity
- Security-sensitive changes without security-focused review
- Large PRs that are "too big to review properly" (split them)
- No regression tests with bug fix PRs
- Review comments without severity labels — makes it unclear what's required vs optional
- Accepting "I'll fix it later" — it never happens

## Verification

After review is complete:

- [ ] All Critical issues are resolved
- [ ] All Important issues are resolved or explicitly deferred with justification
- [ ] Tests pass
- [ ] Build succeeds
- [ ] The verification story is documented (what changed, how it was verified)

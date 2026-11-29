# Categories, rules and corrections

## Foundation categories (stable IDs)

| ID | Name | Definition |
|---|---|---|
| `food` | Food | Restaurants, cafes, prepared meals and restaurant delivery |
| `transport` | Transport | Rides, fuel, flights, parking and public transport |
| `shopping` | Shopping | Clothes, accessories, electronics, gifts and non-household retail |
| `household` | Household | Groceries, household supplies and home essentials |
| `rent` | Rent | Housing and applicable utilities |
| `miscellaneous` | Miscellaneous | Healthcare, subscriptions, entertainment, fitness and other expenditure |

Groceries are **Household**, not Food. Restaurant delivery is **Food**.

## Category operations (`category` decision or onboarding `categories`)

| Op | Effect |
|---|---|
| `add` | New category, or a **subcategory** with `parentId` (one level). Subcategory totals roll up into the parent in every report. |
| `rename` | New display name; the ID (and approved history) is unchanged. |
| `redefine` | New definition text — guides your future suggestions. |
| `merge` | A category into another: open months, rules and suggestions move to the target; approved months are unchanged and reported under the target. Rent and Miscellaneous (used by the housing and fallback policies) cannot be merged away. |
| `archive` | A category with no open references; approved months keep it, and archived categories are never proposed automatically. Rent and Miscellaneous cannot be archived. |

## Natural-language rules

Record the user's rule in their words (`add_rule`). If it can be expressed as
conditions → classification, also give the `structured` form; it then runs
deterministically at precedence 3 (`merchantEquals` or `descriptionContains`,
optional `direction` and `accountId`; action type + category).

Rules that need judgement ("gifts for family are Shopping", "anything during
my Goa trip is Transport unless it's food") are stored as
`interpreter_guidance`: you apply them when writing suggestions and cite them
in the `reason`. The user still approves every result in the preview.

Archive a rule with `archive_rule`; approved months keep the snapshots made
under it.

## Corrections

| Scope | Meaning |
|---|---|
| `this` (default) | Only this transaction |
| `month` | This merchant, this month |
| `permanent` | Creates a rule — only with `confirmPermanent: true` when the user explicitly says it applies from now on |

Never turn a one-time correction into a rule because it "seems" general. Ask:
“Should this apply to future months too?”

Policies (cash withdrawals, shared home, the shared-expense question threshold)
are changed only on the user's instruction with `update_policy`; open months
recalculate, approved months keep their snapshots.

## Historical patterns

Built-in merchant words (precedence 6) are generic industry words matched as whole words (CAFE, GROCER, PHARMACY…); the fictional demo merchants apply only to demo profiles. Merchant → category pairs from approved months are learned automatically
(precedence 6) and so are the user's own workbook classifications (2b).

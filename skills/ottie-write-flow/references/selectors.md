# Ottie selectors

One selector language for web pages and desktop apps. Every driver returns the same accessibility tree, so a selector means the same thing everywhere.

## Engines

| Selector                                                | Matches                                                    | Use it when                                    |
| ------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------- |
| `id=invoice-number`                                     | the element's id (HTML `id`, or the desktop automation id) | the app has stable ids: best choice            |
| `role=button[name='Submit invoice']`                    | a role and an accessible name                              | no id; what a screen reader would announce     |
| `name=Invoice number`                                   | the accessible name only (a label, aria-label, title)      | the role varies                                |
| `text=Total`                                            | visible text                                               | static labels and messages                     |
| `role=row[nth=2]`                                       | the third match (0-based)                                  | several matches, and their order is meaningful |
| `role=dialog[name='Confirm'] >> role=button[name='OK']` | the right side, inside the left side                       | scope to a region                              |

Roles: `window`, `dialog`, `button`, `textbox`, `checkbox`, `radio`, `combobox`, `menu`, `menuitem`, `tab`, `table`, `row`, `cell`, `link`, `text`, `image`, `tree`, `treeitem`, `toolbar`, `custom`. Any other role is rejected.

## Exact or contains

- `name='Save'` and `text='Save'` match the whole name or text, ignoring case and leading or trailing spaces.
- `name~='Save'` and `text~='Total'` match when the name or text contains the value.
- `[exact=false]` after a name or text turns exact matching off.

## Strictness and waiting

- An action (`click`, `fill`, …) waits until exactly one element matches and it is actionable.
- No match in time: `ActionFailedError` (a timeout).
- More than one: a strict-mode violation. Narrow it with a `>>` scope, `[nth=…]`, `.nth(i)` or `.first()`.
- `count()` and `isVisible()` answer immediately without waiting. Use them in `check` and `postCondition`.

## Choosing well

1. Prefer what the user sees and what the app's developers keep stable: ids, then role and name.
2. Avoid positions (`nth`) unless the order is the point (the first row of results).
3. Never use generated ids (`id=ember1234`, `id=react-select-5-input`). Use role and name instead.
4. After a step works, run with `--update-lockfile` once. Ottie records each element's fingerprint (role, name, id, text, position in the tree), so it can find the element again if the selector breaks later.

# @thencee/ui

Thencee's design system: tokens and component stylesheets in plain CSS. It imports nothing from `apps/mac` and needs no Tailwind, so any React or Next.js app can use it.

## Commands

Run these from the repository root.

- `bun run gallery` regenerates the tokens and opens the gallery at `http://127.0.0.1:5180/`. Add `?theme=light` or `?theme=dark` to pin a theme.
- `bun packages/thencee-ui/scripts/build-tokens.ts` writes `src/tokens.css` from `src/registry.ts`, prints text contrast pairs below WCAG AA, and prints surface steps too flat to separate without a line. Add `--check` to fail when `tokens.css` is stale.
- `bun packages/thencee-ui/scripts/check-proof.ts <gallery url>` measures the Memories proof frames in a running gallery. It fails when toggling the banner moves any other element, when anything overflows its region, or when a frame uses a class from outside the package.

The gallery header switches the theme and the contrast mode. `?theme=dark` and `?contrast=more` pin them in the URL. `bun packages/thencee-ui/scripts/check-focus-layout.mjs <gallery url>` focuses every focusable element in the gallery and fails if focus moves any box.

## Tokens

`src/registry.ts` is the only source. Never edit `src/tokens.css` by hand.

- Tier 1 holds raw values: type, space, icons, layout, layers, opacity, control heights, radius, motion, and twelve-step color scales per theme.
- Radius has a scale (`--radius-sm` to `--radius-xl`, plus `--radius-full`) and two roles mapped onto it, `--radius-control` and `--radius-block`. [Shape](#shape) says which one a component takes. `--curve-inset` adds inline padding inside pills so labels clear the curve.
- Tier 2 holds semantic tokens such as `--bg-app` and `--fg-muted`. Each one points at a raw step. A few, such as `--bg-app` and `--bg-panel`, point at a different step in dark.
- Focus is four tokens from `focusStyle` in the registry: `--focus-ring` and `--focus-offset` outside controls, and `--focus-fill` and `--focus-row` inside rows and sidebar items. Rows and sidebar items lay `--bg-tint-strong` over their own fill, a step above hover and the current item; buttons take a soft 1px ring, and text inputs and text areas lighten their fill to `--bg-tint-strong` with no ring, the same as their hover. Components draw focus only for `:focus-visible`, and only with outline, background and box-shadow, so it never moves layout.
- Tier 3 holds component tokens such as `--switch-thumb`. Add one only when a component cannot use a semantic token.

Tokens live on `:root`. The theme follows `prefers-color-scheme` and the contrast mode follows `prefers-contrast`. Set `data-theme="light"` or `data-theme="dark"`, or `data-contrast="more"` or `data-contrast="standard"`, on the root or on any element to override them for its subtree.

## Surface first

Tone separates regions and shows what is a control. A border is the exception, and every component follows the same rule.

- **Surfaces are opaque**: `--bg-app` for the window frame, `--bg-subtle` for the sidebar, `--bg-content` for the content sheet, `--bg-card` for cards, `--bg-panel` for menus, popovers, toasts and tooltips. In both themes the frame and sidebar share the darker tone and the content rests on a lighter sheet: a soft gray under white in light, the darkest tone under a step lighter in dark. These small overlays also take `--shadow-md` or `--shadow-lg`. In dark the panel is the lightest surface, so its tone is its edge; in light it is white, so its shadow is.
- **A dialog is a sheet, not a panel.** It takes `--bg-content`, the same tone as the content sheet in both themes, so it never reads brighter than the page it covers. `--border-overlay` (an 8% tint) and `--shadow-lg` separate it from the dimmed page. Inside it, a block is open (no fill, the `--border-card` line) or one tint; never a block darker than the dialog, and never two tints stacked under muted text.
- **Fills are two tints**, a flat layer of ink over whatever surface is beneath: white in dark, the gray text color in light. `--bg-tint` (6%) is hover on rows, menu items and ghost buttons, the fill of fields, select triggers and code, the resting fill of secondary buttons, segmented tracks and badges, and the current sidebar item. `--bg-tint-strong` (10% in dark, 9% in light, so the step reads the same) is pressed, and hover on anything that already rests on the tint. A hovered selected row lays `--bg-tint` over `--bg-selected`.
- **Cards are open.** A card, table, list or grouped block (`.th-card`, `.th-dl`, a quote or table in prose) takes `--bg-card` and `--border-card`. In both themes it has no fill of its own, so the sheet shows inside the 6% line. Never wrap cards in a gray area. Code stays a tinted well, like a field.
- **A control's edge is `--border-edge`.** It is transparent, so the shape keeps its size, and it draws when the person asks for more contrast.
- **A visible line is allowed only** for focus on a button, for an error on a segmented control (`--border-danger`), as a table header rule, as a divider inside a card, panel or menu, as the edge of a card, as the edge of a dialog, and under more contrast. The header rule and dividers are `--border-subtle` and the card edge is `--border-card`, both a tint of the same ink as the fills, 6% in light and 8% in dark; the dialog edge is `--border-overlay`, 8% in both. Fields and menus have no outline at standard contrast; tone separates them. A thematic break an author wrote in prose stays a line. Name the reason in a comment where you draw a line.
- `surfaceSteps` in the registry lists every pair of neighbors that tone must separate. Add a new pair there when a component puts two surfaces side by side; the build reports it if the step is too flat.

## Shape

Every component takes its radius from what it is, never from taste. New components follow the same rule.

- **Pill**, `--radius-control`: one line at control height. Buttons, icon buttons, segmented controls, badges, and one-line sidebar items, menu items and list rows.
- **Rounded**, `--radius-block` (12px): anything taller than one line or holding content. Two-line list rows, cards, code blocks and banners. Tooltips and inline marks take `--radius-sm`, menus and toasts `--radius-lg`, dialogs `--radius-xl`.
- **Field**, `--radius-field` (8px): text inputs, search, select triggers and text areas, at every height. The list a select opens takes the same corners on its rows. A select beside its label in a settings row takes `th-select--fit`: as wide as its longest option, at the row’s end. A button inside a field takes `--radius-field-inset`, so the two corners stay concentric. A field or select trigger shows an error with its message only and fades whole with its label when disabled. A text area never resizes: it scrolls, with a scrollbar that shows on hover and focus.
- A component that can be either defaults to one line and takes a modifier for more, as `.th-list__item--multiline` does. A pill never holds two lines.
- Nested shapes stay concentric: the outer radius is the inner radius plus the gap. That is why a menu's `--radius-lg` is half of `--control-sm` plus its padding.

## Spacing

Distance says what belongs together, so each distance has one job. Pick the job, not the number.

| Step                | Job                                                            |
| ------------------- | -------------------------------------------------------------- |
| `--space-half`, 2px | Inside a stacked pair: a title and its caption                 |
| `--space-1`, 4px    | Inside one thing: an icon and its label, the padding of a menu |
| `--space-2`, 8px    | Between neighbors, and above and below the text in a row       |
| `--space-3`, 12px   | The sides of a row, field or small card                        |
| `--space-4`, 16px   | The sides of a card, and between groups                        |
| `--space-6`, 24px   | The sides of a page or dialog, and between sections            |

There is no 6, 10, 14, 18 or 28. A value between two steps means the job is unclear. The larger steps are for empty space around a whole region.

## Layout

Layout owns spacing. Regions have fixed sizes, and nothing sets an outer margin, so pieces compose without extra space.

- `th-app` paints the window frame, which the sidebar shares, sizes the sidebar and insets the content region as a sheet on the frame. It also starts the sidebar one toolbar height down, under the title bar.
- `th-page` fixes the header slot and the banner slot and scrolls the body, on the content surface. The banner slot is reserved when empty, so a warning or error moves nothing.
- `th-split` fixes the list width and scrolls each pane on its own. Put `th-split` on the header slot as well to line toolbars up with the panes.
- `th-stack` and `th-row` set the gap between their children from the spacing scale, through `--gap-*` modifiers.
- `th-reading` sets the measure, centers itself and owns the inset around it and the gap between its blocks.
- Regions never pad their content. The piece that fills a region insets itself: a toolbar, a list, an empty state or a reading column. Components pad only their own insides.
- `th-prose` is the one exception that spaces its own children, because Markdown arrives as bare elements.

## Dialogs

Every dialog is one of five types. Each has the same three regions. `th-dialog__header` holds the title and the close button, and nothing else. `th-dialog__body` opens with `th-dialog__intro`, the `th-dialog__subject` the dialog acts on and one sentence in `th-dialog__description`, then holds the decision. `th-dialog__footer` holds `th-dialog__status` beside `th-dialog__actions` on one row, so an error or a spinner never changes the dialog’s size.

| Type    | Job                                                          | Width           | Header and body                                                                                                                                                    | Footer                                                       |
| ------- | ------------------------------------------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| Confirm | Ask before an action that loses something or is hard to undo | `th-dialog--sm` | A question title, a subject, and one sentence in `th-dialog__description`: what is lost and for whom. No body, except one typed-name field for a permanent delete. | The title’s verb. `th-button--danger` only when it destroys. |
| Notice  | One fact to acknowledge                                      | `th-dialog--sm` | A statement title and at most two sentences.                                                                                                                       | One verb.                                                    |
| Form    | Make or change one thing, including picking from a list      | default         | A task title. Five controls at most, facts in `th-dl--plain`, one `th-disclosure` at most.                                                                         | One primary. A second path is a secondary button before it.  |
| Share   | Decide who can see something, then get the link              | default         | A subject naming what is shared, Visible to as a `th-choice`, then what is included. Once created, the link as a `th-path` and its facts in `th-dl--plain`.        | Create or Share. Once created, Copy link.                    |
| Review  | Read longer content, then decide                             | `th-dialog--lg` | The only body that scrolls as a whole.                                                                                                                             | The decision.                                                |

A Settings section opened in a modal belongs on its page, and an image preview is a viewer; neither is a dialog.

Content rules, in dialogs and everywhere else:

- **Paths and URLs** use `th-path`: one line, mono, the head truncates so the last segment stays visible, the full value in `title`. A path the person may copy gets a ghost icon button after it. A path appears once per screen.
- **A fact is not a control.** Facts sit in `th-dl--plain`: a muted term, plain text, no fill. Decisions are controls. A fact the person can change gets a small secondary button beside it (“Change”), not a field. A value that is easy to verify may truncate at its end.
- **Disclosure** is only for controls most people never change. Its summary states their current values, its body never repeats a fact shown above it, and a dialog has one at most.
- **One primary action**, last in the footer. Any other footer action is a secondary button. The header’s close button and Escape cancel, so the footer has no Cancel or Close.
- **An error** is “Couldn’t” and the verb, then the way out: “Couldn’t save. Try again.” It sits in the status beside the actions and must fit there without truncating.
- **Focus on open** goes to the first field of a form, otherwise to the primary action, so Return does what the title says. A confirm whose action destroys something (`th-button--danger`) focuses Cancel instead, so a stray Return never deletes; a reversible one, such as Archive, focuses its action.
- **A read-only value is a fact**, in `th-dl--plain` or a `th-path`, never a disabled or read-only field. A disabled field is for a value the person can change once something else allows it.
- **Errors and progress** take the status line. It is one line and keeps its height when empty, so showing or clearing either never moves the buttons. A busy button keeps its width and the status line names the work in three words or fewer. A field’s own error takes its `th-field__message` slot.
- **Length.** A confirm or notice says at most two sentences, a form holds five controls at most, and neither a form nor a share body scrolls. When one would, the content belongs on a page or in a review.
- **Long lists** sit in one open block, `th-choice__options`, outlined like a card; the chosen option takes the one tint. Past five options add `th-choice__options--scroll`, which shows four and a half rows and scrolls inside, so the dialog never grows past the window.
- **Titles** are one line and never hold a name the person typed; the subject does, and truncates.
- **Layout is checked.** `bun packages/thencee-ui/scripts/check-dialogs.ts <gallery url>` checks that an error or a busy state never changes a dialog’s size or moves its buttons, and that nothing wraps, spills or is cut.

## Fonts

`index.css` imports `fonts.css`, which loads every face from the package's dependencies, so nothing needs installing. All three are under the SIL Open Font License.

- `--font-display` is Inter Display, for titles and headings. It is Inter's variable file from `@fontsource-variable/inter` with the optical size axis set to 32, the same file the app's "Orka Display Inter" uses.
- `--font-body` is Inter Variable.
- `--font-mono` is Geist Mono Variable from `@fontsource-variable/geist-mono`, for identifiers, paths, counts and code, never running prose. Inline `<code>` takes the surrounding size times `--font-mono-scale`, 0.96, so a command reads the same size as the Inter around it.

## Component class names

Import `@thencee/ui/index.css`, or import `@thencee/ui/fonts.css`, `@thencee/ui/tokens.css` and single files from `@thencee/ui/components/`. Each component has one file.

- **Block.** `th-` plus the component name: `.th-button`, `.th-sidebar`.
- **Element.** Two underscores: `.th-button__spinner`, `.th-sidebar__item`.
- **Modifier.** Two hyphens, for a variant or a size that the markup chooses: `.th-button--primary`, `.th-button--sm`.
- **State.** Never a class. Use the native pseudo-class or the attribute that Radix and ARIA already set.

| State          | Selector                                                       |
| -------------- | -------------------------------------------------------------- |
| Hover, pressed | `:hover`, `:active`, and `[data-highlighted]` in menus         |
| Focus          | `:focus-visible`, and `:focus-within` on field wrappers        |
| Disabled       | `:disabled`, `[data-disabled]`, `[aria-disabled=true]`         |
| On, open       | `[data-state=checked]`, `[data-state=on]`, `[data-state=open]` |
| Selected       | `[aria-selected=true]`, `[data-state=selected]`                |
| Current page   | `[aria-current=page]`                                          |
| Error          | `[aria-invalid=true]`                                          |
| Loading        | `[aria-busy=true]`                                             |

A ghost button with a label never takes an icon; it is text only. With no fill at rest, an icon beside the label gives it the weight of a secondary button, and a disabled one nearly disappears. An action that needs an icon is secondary. An icon-only button (`.th-button--icon`) may be ghost, as dialog close and toolbar actions are. A menu row built on a button (`role="menuitem"`) is a menu item, so it keeps its icon. The app's Button calls ghost `tertiary`, and `bun run check:design-system` counts every labeled one that holds an icon as `ghost-icon`.

The gallery shows every state at once with `data-force="hover"`, `data-force="active"`, or `data-force="focus"`. Use it only in the gallery.

Variables that start with `--_`, such as `--_bg` in `button.css`, are private to one stylesheet.

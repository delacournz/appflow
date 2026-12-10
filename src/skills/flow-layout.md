---
name: flow-layout
description: Lay out screen flows in Figma so they read left to right, with no arrows pointing or running back on themselves. Use before placing, moving or copying screens or drawing flow arrows. Use the board tools (adopt_board, move_screen, duplicate_screen, connect, reroute_flow) instead of hand-drawing vectors, and finish with lint_flow_layout (ids of what you changed) and describe_board.
---

# Flow layout: read left to right

A flow board should read like a sentence: start at the top left, follow the main path to the right, and drop to a new row for branches. A reader should never have to follow an arrow backwards.

## Change only what the request needs

Every board tool plans globally and writes minimally: it rewrites only the screens, arrows and boxes whose geometry or data changes. Keep that true of your own calls.

- Don't compact, regroup, re-adopt, restyle, re-sync or reroute screens the request doesn't concern. Never run a board-wide tool as a tidy-up.
- Read `touched` (`{ screens, arrows, groups, pushed, boardResized, rippled }`) in every mutating reply. If it is bigger than the request implies, stop and tell the user before the next call.
- Preview risky moves (`move_screen`, `insert_columns`, `insert_rows`, `compact_board`, `create_flow_group`) with `dryRun: true`: it returns the planned `touched` and writes nothing. On a grouped board `dryRun` simulates the refit and push in memory: `touched` also lists the groups a grown box would push (`pushed`, also in `groups`), the screens they carry, the boxes that grow and `boardResized`; `pushes` and `needsAllowPush` appear when the change itself would move groups it does not own. Pushes and `touched` count only what the change adds: an overlap the board already had comes back as `preexisting: [{ kind: 'group-overlaps-group', ids }]`, is never counted or repaired by the call, and does not need `allowPush` (fix it with `repair_board`). It is still an estimate: it does not predict arrows a lane clash or a grown box will also redraw (`rippled` is always `[]`; a new group shows as `'new'`).
- Grouped boards: `move_screen`, `insert_columns`, `insert_rows`, `duplicate_screen`, `create_flow_group` and `update_flow_group` refuse a change that would push a group other than the screen's own groups and their ancestors and descendants, and list what would move. Do not retry with `allowPush: true` on your own: ask the user first, or pick a different cell.
- `rippled` lists arrows that were re-planned because a change made them clash. Report them to the user.
- Stale screens elsewhere on the board (including screens moved by hand) are reported with `fixed: false` and left alone; the default `reroute_flow` does not repair them or refit their boxes. Tell the user; fix them with `repair_board` or `reroute_flow { full: true }` only when they agree.

## Workflow

Use the tools in this order. Don't draw arrows or move screens with `use_figma` on a managed board. The tools keep the screens, route texts, arrows and prototype in step.

1. **Get a board.** On an existing hand-built board, run `adopt_board` with `dryRun: true`, check the unmatched list, then run it for real. For a new flow, use `create_board`. On an older adopted board whose screens sit in `Screen · …` groups, run `ungroup_screens` once.
2. **Read it.** `describe_board` prints the grid as text, with one cell per screen, and lists every arrow with its trigger.
3. **Propose before you build.** Write the target layout as an ASCII grid in the same format and confirm it with the user before you move anything. Example:

   ```
         c0            c1              c2
   r0 | Verify ID  | Home·pending  |
   r1 | Bastion    | You're verified|
   r2 | Couldn't   | Expired       | Bastion·new link
   ```

4. **Place screens.**
   - `move_screen` moves a screen into a cell, together with its route text and badge, and reroutes its arrows (only those it affects). Use `swap: true` to trade two cells.
   - `insert_columns` or `insert_rows` make room, and `compact_board` closes up gaps (the only tool that shrinks the board; use it only when the user asks or the request is to tidy).
   - `duplicate_screen` adds a copy of a screen for another state. It can also change the screen's banner.
   - Never copy a screen in Figma by hand. A hand copy keeps the original's flow data and points at the wrong route text and badge.
5. **Connect.**
   - `connect({ from, to, trigger, label })` draws the arrow from the triggering control and points the trigger's prototype at the target.
   - Leave out `trigger` only for automatic transitions (a webhook, a timer, a redirect).
   - Use `exit: 'bottom'` for a target below and to the right when the gutter between them is busy.
6. **Reroute.** The board tools reroute their own arrows, so don't follow them with `reroute_flow`. Every board tool plans all arrows but writes only those whose route changed, keeping drawn lanes. Run `reroute_flow` (incremental, same rule) after edits made outside the tools. Target with `reroute_flow { arrowIds }`. Use `full: true` (redraw and repair everything) only when the user asks, or after `repair_board` or a stale report.
7. **Check.** Run `lint_flow_layout { ids }` with the screens and arrows you changed, then `describe_board`, then one screenshot of the board region. Both tools are read-only. Stop when all three are clean for what you changed.

## Data model

Each node carries shared plugin data in the `flowbridge` namespace:

- **`board`** on the board background rectangle holds the grid (origin, column width, row height, screen size), the arrows group and the arrow style.
- **`screen`** on each screen frame holds `boardId`, `col`, `row`, `labelId` (null: screens have no label text), `routeId`, `badgeId` and `groupId` (null: screens are not grouped).
- **`arrow`** on each `Flow · A → B · label` group holds `from`, `to`, `trigger`, `label`, `mode` (`trigger` or `auto`), `exit`, and the vector, dot and label ids.

Screens are **top-level frames** (393×852). Figma prototyping needs this: flow starting points and Play fail on a grouped frame, and prototype reactions cannot be set on one. Figma draws its own title above each frame, and that title is the screen name. There is no label text.

Each screen is three loose siblings on the page (or in a section):
- the frame, named after the screen
- the route text, `Route · {name}` (the code path), at the frame's left edge, 72 px above the frame (clear of Figma's frame title)
- the build badge, `Badge · {name}`, a pill right-aligned with the frame and centred on the route line

Use absolute positions. The tools move the frame, route text and badge together, so never move one of them by hand. `adopt_board` and `duplicate_screen` leave screens ungrouped.

Boards made while screens were grouped have `Screen · {name}` groups and `Label · {name}` texts. Run `ungroup_screens` once on them (try `dryRun: true` first). It moves each frame out of its group, deletes the label text (`keepLabels: true` keeps it), moves the route text and badge to the slots above, and is idempotent. Do not use `group_screens` unless the user asks for groups: it breaks prototype Play and starting points.

Arrows are a vector, a 10 px start dot and a label frame, grouped. The arrows group always sits above the screens.

Long runs carry direction chevrons: small V marks in the arrow's own vector, pointing the way it flows, one near the start and one near the end of each run (more every 1200 px on very long runs, none on runs under 400 px, none under a label). The tools redraw them with the line; never draw or move them by hand.

## Rules

1. **The main path runs left to right.** Each next screen goes in the column to the right of the screen before it, on the same row.
2. **Arrows point right or down at the head, and never run left,** with one exception: a bottom-exit detour (rule 11) runs left once, inside a row gap, never through a screen.
3. **Branches go straight down.** A failure, an alternate outcome or a retry goes in the same column directly under its source screen. A second branch from the same screen goes in the next row down, or in the next column to the right.
4. **Overlays and entry points may go straight up.** A sheet or modal that opens over a screen, or a banner screen that leads into a step, sits directly above its target.
5. **A screen with an inbound arrow sits right of, or directly above or below, its source.** If a target would be to the left, move the target, don't bend the arrow. Move the screen's route text and badge with it.
6. **Never route an arrow through a screen or its label.** A target directly below its source is entered on its top edge (a straight bottom-to-top line). Every other target is entered on its left edge, heading right. Arrows never start on a screen's left or top edge and never end on its right or bottom edge (`starts-wrong-side`, `ends-wrong-side`).
7. **Arrows don't cross.** If two must, reorder their start points so they don't. When they can't be separated, cross once, at right angles.
8. **Labels sit on top of lines,** centred on a straight segment, and above every vector in z-order. The labels layer must stack above the arrows layer (`labels-under-lines`, an error); `reroute_flow` restacks it.
9. **Start an arrow at the control that triggers it.** When a button, row, tab or link causes the move, put the start dot just outside that control's edge (about 10 px, so it doesn't blend into the fill) and route from there: across to the gutter, then up or down, then into the target. Only an automatic transition (a timer, a webhook, a redirect) starts from the screen's edge. Keep arrow groups above the screens in layer order so start dots stay visible.
10. **Arrows into one target merge.** Each runs into one shared trunk lane in the gutter before the target, then one shared final run into the left edge, so the heads coincide. Merged runs are not `lines-overlap`. Labels sit on each arrow's own first segment next to its source, never on shared runs.
11. **Start only on a bottom or right edge; end only on a left or top edge.** A target in the same column that is not directly below (above it, far below it, or to the left) is reached by leaving the source's bottom (at the trigger's x, else the centre), dropping into the row gap below the source, running left along the gap into the gutter left of the target, running up or down to the target's middle and entering its left edge.
12. **Arrows and prototype agree.** Prototype links don't need arrows; only a trigger whose arrow and prototype disagree is an error. A triggered arrow's trigger navigates to the arrow's target (`prototype-mismatch`, an error). A NAVIGATE reaction between two board screens with no arrow (`prototype-without-arrow`) and an arrow with no trigger whose source has no frame-level AFTER_TIMEOUT or reaction to its target (`auto-arrow-no-prototype`) are informational: they never fail `passed`. Back links like Close, Go to wallet and Edit may stay prototype-only. Overlays, back actions and other pages are ignored. Tab bars are exempt (a layer named tab bar, bottom nav or navigation bar, or a reaction to a tab root). Fix a mismatch by pointing the reaction or reconnecting the arrow with `connect`, never by deleting the arrow.
13. **Arrows from one dot fork.** Arrows that leave the same dot (one source with several auto arrows, or one control with several targets) for different targets must not share a first run. Each keeps a short stub (about 8 to 24 px) from the dot, turns to a row of its own, 48 px from the next (above the centre for arrows that go up, below it for arrows that go down; a straight arrow keeps the centre row), and runs along that row to its lane. The branch whose lane is furthest out takes the outermost row, so branches never cross. Each label sits on its own branch row, never on the shared stub. Branches stay separate until the shared trunk of rule 10 at the target. Two arrows from one dot that share more than 48 px of their first run to different targets are a `shared-start` error: reroute those arrows with `reroute_flow { arrowIds }`.

## Grid

- Use a fixed grid: one column per screen (screen width + a 300 px gutter) and one row per screen height + about 260 px for the route text and arrows.
- Never edit the board's pitch data by hand: cells are re-derived from positions and screens would stack. If the stored pitch no longer matches where the screens sit, `reroute_flow { full: true }` repairs a uniform board from the positions or stops with `pitch-mismatch`; restore the board instead of forcing it.
- Start the main path in the top-left cell. Put entry points (where the user arrives from) in the first column.
- When a branch needs room, push the later columns right. Grow the board to fit. Don't squeeze a screen into a gap on the left.
- Empty rows and columns a move leaves behind are harmless. Close them with `compact_board` only when the user asks.
- On a grouped board (`reroute_flow { spacing: "grouped" }`) there is no single grid: each group, nested ones included, has its own grid (same pitch, own origin), and ungrouped screens share the board grid. `col` and `row` are local to a screen's grid, so screens in different groups need not share rows or columns. `move_screen` moves within the grid (with `group` it moves into that group's grid), `insert_rows`/`insert_columns` take `groupId` and shift only that grid, `compact_board` compacts each grid. A screen off its grid's pitch is an `off-grid` lint error: fix with `move_screen`. `describe_board` shows one table per grid with its origin.

## Groups

Wrap related screens (a feature, a sub-flow such as "Passkeys" or "Device signing") in a labelled box so the board reads when zoomed out. Group when 2+ screens form a named unit; do not box every screen.

- `create_flow_group { name, screenIds | cells }` (defaults to the selection), `update_flow_group { groupId, name?, add?, remove?, parentId?, style? }`, `delete_flow_group { groupId }` (screens stay). `move_screen` and `duplicate_screen` take `group` to join or leave one; a duplicate joins its source's group.
- Spacing and refit are automatic. By default spacing is uniform: one column pitch and one row pitch for the whole board, grown to fit the widest group boundary (title bar, 12 px line, 160 px padding), so every column shares one x and every row one y and all gaps are equal. `reroute_flow { spacing: "banded" }` switches to per-region extras instead (`"uniform"` switches back and clears them). Screens shift to make room, and a box refits only when a screen in it is added, moved or removed (and, on grouped boards, neighbours it pushes), then the affected arrows reroute. Other boxes stay as they are. Never hand-size or hand-move a box, never edit the gaps yourself.
- Grouped spacing: groups stay where they are. A box that grows pushes neighbouring groups right or down (never up or left); a nested group moves with its parent, and a pushed group carries every descendant. Convert with `reroute_flow { spacing: "grouped", dryRun: true }` first: it reports the grids and the planned moves. Screens on their group's pitch stay; a member that banded gaps left off the pitch snaps once to the nearest free cell (ties go right, then down). Adding a screen to a group keeps it in place (cell taken from its position); one that is off the pitch snaps and is reported in `snapped`. Grouped boards cannot go back to uniform or banded.
- `move_group { groupId, x?, y?, dx?, dy?, allowOverlap?, dryRun? }` relocates a whole group on a grouped board: all descendant groups, every member screen with its route text and badge, and every grid origin move by the same distance (`x` / `y` = target top-left of the group box, or `dx` / `dy`). It never refits or pushes anything else and reroutes only arrows with an end in the moved subtree. It is refused when the box would land on another group (or a nested group would leave its parent); preview with `dryRun: true`, pass `allowOverlap: true` only with the user's OK. Use it instead of dragging screens one by one and running `reroute_flow { full: true }`, which refits and pushes groups repeatedly. Afterwards run `lint_flow_layout { ids }` (arrows between other screens are not rerouted).
- Never draw boxes by hand and never use `group_screens` for this (it breaks prototype Play). Screens stay top-level frames.
- Arrow lines may cross only the boxes of groups that hold their source or target. Long arrows travel the gutters between groups and drop down the channel beside the target's group, never through another group. The router does this automatically, including links to the left (outer ring around the board, which the board background grows to hold); fix any remaining `line-crosses-group` (an error) by moving screens or groups (the tool reroutes its own arrows). An arrow nothing can route clear stays as drawn and keeps its warning on every `reroute_flow`, but it is planned only once: it carries a plan stamp that goes stale when its screens, the line or any group box moves (`counts.settledArrows` in the reply). Planning yields to the editor every 16 ms, so a long command no longer freezes Figma. A box and its title never cross screens, route text, badges, arrow labels or other boxes.
- Groups nest to any depth: a child group sits fully inside its parent (`parentId`), which can itself be a child (`Payments › Merchant payments › Flow 1`). Create top-down: the parent first, then each child with `parentId`; a child may take screens from its parent or any ancestor. `update_flow_group { parentId }` moves the group with its whole subtree and refuses a group under itself or one of its descendants; `parentId: null` makes it top level. Deleting a group re-parents its children to the deleted group's own parent. Each box wraps its children's boxes and title bars, so a deep box is much larger: title bars step down 96, 63, 48 px (48 is the floor), and every extra level adds padding, so keep nesting to what the board needs.
- Delivery scope, three states. Set it on `create_flow_group` or `update_flow_group`; `scope: null` clears it; a group with no scope inherits the nearest ancestor's. Never draw your own status labels.
  - `"confirmed"`: design locked, built or building. Solid green box, no tag. Badges unchanged.
  - `{ kind: "wip", note? }` (or `"wip"`): work in progress, expect changes; use `note` for what is open. Dashed orange box and a `WIP` tag in the title bar. Badges unchanged.
  - `{ kind: "deferred", milestone: "M3", note? }` (or `"deferred"`): designed, not built until a later milestone. Dotted red box and a `Deferred` tag (white text); members' badges read `Deferred`, `Built · Deferred` or `Drift · Deferred` on red.
  - State is never colour alone: each has its own line pattern (solid, dashed, dotted) and tag text, for colour-blind readers.
  - `"in-scope"` is the legacy alias of `confirmed`; stored `in-scope` groups read as confirmed.
  - `describe_board` shows it in `groups[].scope` and `groupTree` (`[confirmed]`, `[wip: note]`, `[deferred until after M3]`), with `wip: true` / `deferred: true` on member screens.
  - Migration: boxes and badges repaint only when their group is refitted. `repair_board` does not do this (it only rebuilds a deleted board background). To repaint old boxes and badges (old deferred boxes stay orange-dashed until then), run `reroute_flow { full: true }` (refits every group and redraws every box and badge), or for one group call `update_flow_group` with `scope` set again to its current value.
- A tool says the board background is missing (someone deleted it): run `repair_board` (dry run first). Never redraw the background by hand.
- Old hand-drawn boxes and Section Heading instances: run `adopt_flow_groups` (dry run first) to turn them into real groups.
- Afterwards run `lint_flow_layout`: `layoutIssues` must be empty (group-crosses-content, group-crosses-label, group-overlaps-group, group-encloses-foreign, title-overlaps, nesting kinds, label-overlaps-label, lines-overlap, line-crosses-title, line-crosses-group, off-grid on grouped boards). `describe_board` shows the group tree and flags empty or stale groups.

## Back navigation, loops and states

The rules cover forward flow. When a screen returns the user to an earlier step (Back, Start again, Try again), or the same screen appears in a different state:

- **Use state copies, not loops.** Place a copy of the target with `duplicate_screen` (for example "Step 1 · fix details" or "In-app browser · new link") to the right of or below the source, and `connect` to the copy. Change the copy's banner or copy text so it shows the state.
- Prefer a short label on the source's button ("→ Step 1") over a long arrow back.
- If a backwards arrow is unavoidable, `connect` draws it below the rows with its own arrowhead and returns `backwards: true`. `lint_flow_layout` will report it. Tell the user why it remains.

## Checklist before you finish

1. Run `lint_flow_layout { ids }` with the screens and arrows you changed (it also reports `globalErrorCount`, errors elsewhere that you leave alone and mention to the user). Fix every `points-left` and `runs-left` issue by moving screens with `move_screen`, and every `layoutIssues` entry by fixing group membership with `update_flow_group` (boxes refit themselves), then run it again. Both checks are read-only: they never fix anything.
2. Run `describe_board` and fix every item under `issues`: stale screen data, two screens in one cell, missing endpoints.
3. Take one screenshot of the board region (`get_screenshot` with `nodeIds` or `region`). Check that nothing sits on a label, that no two arrows share an arrowhead, that crossings happen only where they can't be avoided, and that the main path is a single row.
4. Report which screens moved (from `touched`), any arrow you could not make point forwards, and any crossing that remains.

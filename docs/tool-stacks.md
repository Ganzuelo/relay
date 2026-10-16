# Completed tool card stacks

Consecutive successful tool cards in the same run and task form a physical-looking pile. The latest original card is shown on top, with one or two offset card edges and shadows beneath it, plus a card count. A single completed action keeps its original appearance.

Clicking the top card spreads the original cards in chronological order. Each retains its existing output toggle. Stack cards closes the spread, and keyboard focus follows the toggle. Running actions, failures, approvals, questions, written updates and peer exchange lines remain individually visible and break the stack. Task/run changes and gaps of an hour also break it.

This changes presentation only. Tool records and saved history are preserved. The existing rules hiding tools represented by richer cards or agent exchange lines are unchanged.

Verification: test-tool-stacks.mjs covers ordering and grouping boundaries. Browser checks cover top-card appearance, depth, spread/collapse, original output toggles, separate running/error/approval cards, and 720px layout.

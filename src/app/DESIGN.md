# Relay UI design standard

## Current UI standard — shadcn/ui exclusively

Updated November 13, 2026. This document is authoritative for the current UI and supersedes conflicting styling guidance in the historical root design proposal.

Use **shadcn/ui exclusively for UI components**. The active renderer is `src/app`; its shared components live in `src/app/components/ui`. Compose product features from these components rather than creating another control implementation or styling a native control directly in a feature file.

- Use Button, Input, Textarea, Select, Switch, RadioGroup, Card, Badge, Avatar, Dialog, Sheet, Collapsible, and Tooltip from the shared component directory. Add any missing component from the official shadcn/ui Radix implementation before introducing a new type of control.
- Dropdown choices use shadcn Select with a portalled menu, keyboard navigation, selection indicators, disabled states, and focus restoration. Do not use native select or datalist menus as a substitute. Use a Dropdown Menu for actions rather than value selection.
- Right-side agent details use Sheet. Creation flows use Dialog. Keep the conversation mounted beneath the details sheet, and retain Escape dismissal, backdrop dismissal, focus trapping, and return focus to the trigger.
- Preserve the neutral theme, Geist UI font, Geist Mono for code, semantic CSS variables, compact desktop density, and existing light/dark themes. Adapt shadcn with shared tokens and component variants; do not introduce a competing component library or a second visual system.
- The shell follows shadcn's inset sidebar layout: sidebar-colored outer background, an 8px outer gutter, and a rounded main SidebarInset with a subtle offset shadow. Clip page contents to that main surface; keep dialogs and sheets portalled above the shell. Retain the same inset treatment when the feature panel is collapsed.
- Settings opens in a large shadcn Dialog above the mounted workspace from the gear directly below the theme toggle, Ctrl+comma, or a settings link. Keep section navigation inside the dialog (left on desktop, horizontally scrolling above the content on narrow windows), independently scrolling content, Escape and backdrop dismissal, and focus return. The rail avatar is a non-interactive profile display.
- Use simple sections and separators in the details drawer. Do not wrap every setting in a Card. Permission mode uses Select; colors use accessible RadioGroup swatches with hidden names and a visible selected state.
- Agent details use the fixed title "Agent Details" and description "Customize your agent below." Show the larger avatar centered in the scrollable body with the editable name below it. Show a fixed SheetFooter with an unsaved-changes prompt, Discard, and Save changes only while draft changes exist. Runtime/model edits use the same save flow and disclose that saving starts a new task.
- Chat activity uses the shared ActivityMarker: a 16px Lucide icon, muted 14px text, and consistent spacing. Optional details expand with shadcn Collapsible. Memory events use Brain and "Memory saved", "Memory updated", or "Memory forgotten"; keep content and Undo inside the disclosure. Only show success after the confirmed memory event, and show tool failures as failures.
- Multiple-choice questions in chat (AgentUI choice cards and `ask_user`) use the shared `MultipleChoice` card: a header with the muted CircleQuestionMark icon followed directly by the wrapping question text (no "Question:" label), then one list of options lettered A, B, C. The chosen option keeps its row highlighted with a check in place of its letter; the rest are disabled. See docs/agent-ui.md.
- Product wrappers such as `Modal`, `PanelRow`, and the adapters in `controls.tsx` must compose the shared shadcn components. Standard HTML remains appropriate for semantic document structure, labels, forms, content, and hidden operating-system file pickers; these are not alternative visible controls.
- `src/renderer` is the legacy renderer retained during cutover. It is not the component source for the current UI. New UI work targets `src/app`; any retained legacy surface being brought into the current UI must adopt this standard.
- Check keyboard access, accessible names, focus, disabled/loading/error states, light/dark themes, and narrow layouts when adding or changing components. Verify the app build and TypeScript checks, plus interaction tests for changed behavior.

References: [shadcn/ui components](https://ui.shadcn.com/docs/components), [Select](https://ui.shadcn.com/docs/components/radix/select), [Sheet](https://ui.shadcn.com/docs/components/radix/sheet).



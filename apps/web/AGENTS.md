# Repository Guidelines

## Project Structure & Module Organization
- The Next.js App Router lives in `app/`, split by audience: `app/(marketing)/` holds the public pages (landing `/`, pricing, blog, `vs`, features, help, legal) behind one server-rendered shell that owns the shared header + footer; `app/dashboard/` is the authenticated app as a plain `/dashboard/*` segment with its own client shell; `app/(login)/` holds the auth screens. `app/docs` renders MDX-driven docs from `content/` via Fumadocs. Co-locate server actions and loaders beside their page.
- Shared UI primitives stay in `components/`; prefer extending existing primitives before creating new folders. Global providers live in `components/theme-provider` and `app/layout.tsx`.
- Domain logic sits inside `lib/`: `lib/backend-api.ts` talks to the backend, `lib/auth` holds the provider-aware auth (Supabase or the built-in provider), and `lib/hooks`, `lib/contexts` and `lib/utils.ts` centralize reusable logic. The web app has no database of its own. Static assets are under `public/`; shared types live in `types/`.

### Route groups: when to add one
A route group (`app/(name)/`) earns its keep for exactly one reason: to give a shared `layout.tsx` to routes that **don't share a URL prefix**. The parenthesized folder name is invisible in the URL. Before adding one, check:
- **Multiple prefix-less siblings that need one shell?** → group them. That is why `(marketing)` exists: `/`, `/pricing`, `/blog`, `/vs` share no common prefix but want one header+footer shell.
- **Everything under a single `/foo/*` prefix?** → no group. Give the segment its own `app/foo/layout.tsx`; it already scopes a shared layout to those routes. This is why the app is `app/dashboard/`, not `app/(app)/dashboard/` — a same-named group wrapping the one `dashboard` segment adds a folder and groups nothing.
- **Only one child?** → no group. Put the layout on the segment.
- Don't add a group speculatively. Example: the desktop **settings** page is `/dashboard/settings` and branches on `IS_DESKTOP` *inside* the page, so it stays under the `dashboard` segment and needs no group. You would only introduce an `(app)` group once authenticated areas start living at **other** top-level URLs (e.g. `/settings`, `/billing`) that must share the app shell — group them then, not before.

## Build, Test, and Development Commands
- `pnpm dev` runs the Next.js dev server (Turbopack). Use `pnpm dev:no-turbo` if Turbopack misbehaves.
- `pnpm build` and `pnpm start` produce and run a production build.
- `pnpm lint` runs `tsc` and the house-style script; `pnpm test` runs Vitest. CI runs both (root `AGENTS.md` → Checks).

## Coding Style & Naming Conventions
- TypeScript is required for app code; keep files under `app/**` and `components/**` as `.tsx`. Use PascalCase for components and camelCase for functions, with server-only utilities in `lib/**`.
- Follow the repo’s two-space indentation and Tailwind-first styling; compose classes with `clsx`/`tailwind-merge`.
- Prefer async/await, avoid anonymous default exports, and reuse the `@/` path alias instead of relative `../../` imports.
- Render a keyboard shortcut with `<Kbd>` (`components/ui/kbd.tsx`): the whole chord in one soft chip (pass `keys={comboKeycaps(combo)}`: `⌘ ⇧ F` a hair apart on macOS, `Ctrl+Shift+F` elsewhere), never a bordered box per key, and on the chip's neutral tint, not `bg-muted`, which all but disappears on the dark theme's sidebar and menus. See the sidebar Search entry and the workspace's + menu. Show a shortcut beside the menu row or entry that does the same thing, not on cards or tiles.
- Greys are neutral: a grey token in `app/globals.css` carries no blue in either theme, because a tinted one reads as a colour of its own beside the others. Blue is for meaning (a link, a `#` reference, the awaiting-input dot, a task status), never for a fill or an edge. A hover on the sidebar, a menu or a popover is `hover:bg-foreground/[0.06] dark:hover:bg-foreground/10`, since `bg-muted` is nearly the colour of the dark sidebar.
- Group / section labels in sidebars and panels (a project group, "Today", "Workspace", "Active links") are sentence case in the dashboard sidebar's header style: `text-[0.8rem] font-normal text-muted-foreground` (see the group header in `components/dashboard/sidebar-sessions.tsx`). Never `uppercase`, `tracking-wide` or bold — an all-caps bold label reads as a different product from the rest of the chrome.
- Identities (users, teams, agents) are drawn only with `<PrincipalAvatar>` (`components/ui/principal-avatar.tsx`), never a hand-rolled circle or `<img>`. An emoji avatar has **no background circle** anywhere, including in the avatar stacks on a session (sidebar row, chat header): the emoji sits bare in the avatar's slot, sized to fill most of it, because a fill behind an emoji reads as a second badge around the first. The component also drops a caller's separating ring (`ring-1 ring-background`) for an emoji, since around a bare emoji that ring draws the same shape; keep passing the ring for stacks, it still separates photos and initials. Photos and initials keep their disc. People and teams are circles and an agent is a rounded square; whatever is drawn on top of an avatar takes its corners from `AVATAR_SHAPE`. Don't wrap an avatar in your own coloured circle to "match". The Flutter twin (`apps/mobile/lib/components/principal_avatar/principal_avatar.dart`) follows the same rules.
- A session shown as an item (a list or picker row, a chip or label naming it) is drawn with lucide's `MessageCircle`, the round chat bubble the `#` reference panel uses (`components/dashboard/reference-suggestions.tsx`), in `text-muted-foreground` at the size of its neighbours. Don't reach for `MessagesSquare`, `MessageSquare` or another chat glyph for a session: `MessageSquare` marks a single message (the matched-message line in ⌘K search). Where a row is about which agent ran (sidebar, ⌘K results), `<AgentTypeIcon>` draws the agent's mark instead and falls back to the same `MessageCircle`. The Flutter twin is `Icons.chat_bubble_outline_rounded`.
- An action label never ends in an ellipsis. A button, menu item or link that does something reads `Import sessions` or `Share project`, never `Import sessions…` or `Share project...`, even when it opens a dialog or asks for more input first. Progress text (`Loading…`) and input placeholders are not actions and are not covered by this rule.
- Anything clickable must show the hand cursor on hover — add `cursor-pointer` to every interactive element (buttons, links, tabs, menu items, clickable cards/rows, icon buttons, custom toggles). The browser reset gives native `<button>` a default arrow cursor, so this is required even on real `<button>`/`role="button"` elements, not just `<div>` handlers. Skip it only for disabled controls (pair with `cursor-not-allowed`) and text inputs.
- A toast (`toast.error()` / `toast.success()` from `@/lib/toast`) is titled "Couldn't <do the thing>" (sentence case, no trailing period) and carries the reason in `{ description }` only when the user can act on it (`refusalReason(err)` from `@/lib/backend-api` returns exactly that, or nothing), never a raw HTTP error. A failure inside an open dialog or popover is a toast too: keep it open with what the user entered, for a retry, and let the toast (drawn above dialogs) say what went wrong, rather than squeezing an error line into it. A success the screen already shows (the switch flipped, the row moved) needs no toast. Something outside the page that the user has to fix is a `toast.notice()`: it states the problem, has one button for the fix and stays until it is closed (`lib/hooks/use-notifications-off-toast.ts`). See `togglePin` in `lib/hooks/use-session-operations.ts`, and the save failure in `app/dashboard/tasks/task-dialog.tsx` for a dialog.
- What appears, leaves, moves or changes in place does so with a transition, in the same change that builds it. See [Motion](#motion).
- Hint text (a line telling the user what an input will do, such as the comment box's "haiku-bot will work on this. Start with /note to just leave a note.") is secondary to the content: `text-[11px] text-muted-foreground/60`, a step dimmer than ordinary muted text. Show it only while the input it describes has focus and holds something; for the empty state put the same information in the input's placeholder instead ("Reply to haiku-bot…"). Write it as whole short sentences, never fragments joined by a middle dot (`·`), and say what will happen in the user's terms ("will work on this"), not the system's ("wakes", "resumes"). A follow-up that belongs to a control (the "you can turn it back on in Settings" under a "Don't ask again" checkbox) goes on its own line beneath it, never squeezed into the control's row in parentheses. See `comment-composer.tsx` and `assign-agent-dialog.tsx`.

## Motion

Motion is part of building a piece of UI, like its hover state: nobody will ask for it, and a dialog that pops out of nothing or a row that vanishes is unfinished. The pieces exist, so this is mostly picking one (the marketing pages style themselves and are not covered):

| On screen | Use |
| --- | --- |
| A menu, tooltip, dialog or toast | The `components/ui/` primitive has it. A hand-placed panel takes `motion-menu`, a hand-made modal `<OverlayLayer>` with `motion-dialog` |
| A section that folds, a field that shows up | `<Collapse open>`; `axis="x"` for a button that comes and goes in a row |
| A banner or bar whose content is gone once it closes | `<CollapseOf value>`, which keeps showing the last value on its way out |
| A panel at the side of a page | `<SlidePanel>`, or `motion-drawer` when it lies over the page. A box beside it that is costly to lay out (a transcript, an editor, a long list) takes `useLayoutHold`, and what sits at that box's edge says so with `data-edge` |
| Rows that come, go or change places | `<FlipList>`. When live work reorders them: `most`, so a big change is not animated, and `when={useCalmReorder(…)}`, so two busy agents don't keep it moving |
| A new entry in a list too long or nested to glide (a timeline) | `<Arrival on={arrived(id)}>`, with `arrived` from `useArrivals(ids)` |
| The end of a drag | `<DragOverlay dropAnimation={settleDrop}>` |
| The mark under the selected tab | `<TabIndicator>` |
| Something replaced in place | `<IconSwap>` or `<StateIcon>` for an icon, `<TextSwap>` for a label, `<ContentSwap>` for a block, `useFadeOnChange` for a box redrawn another way (list or tree) that must not remount |
| A count, a percentage, a `+7 -4` | `<RollingNumber>` |
| Steps of a flow | `<StepTransition>` with `useStepSlide` |
| Content that takes over from a skeleton | `useRevealClass(loading)` |
| What waits above a message box to be sent | `<ComposerTray>` |
| Hover and other colour changes | `transition-colors`, with no `duration-*`: the default is set in `motion.css` |

When nothing fits, extend `styles/motion.css` and put a component on top of it. Don't write a one-off keyframe or duration where you need it. A new distance, scale or blur is a token there, so that it goes neutral under `prefers-reduced-motion`.

What must not animate:
- Anything on page load or when a page paints from the cache.
- What follows the keyboard: a focus ring, the highlight in a menu or a search list.
- The height of a row in a virtualized list. It may fade; a height tween makes the scroll jump.
- Streaming text, and one page replacing another.

Before calling it done, do the thing with the mouse and watch both ways, since the way out is the one that gets forgotten: a `{open && …}` has none. Reverse it halfway, reload (nothing plays), and turn on reduced motion (it goes straight to the end). At rest the page looks exactly as it would without the motion. Judge smoothness on a production build; `next dev` drops frames of its own.

## Testing Guidelines
- Vitest (`pnpm test`) runs in CI. New features include unit coverage placed alongside the module (e.g., `lib/foo.test.ts`), or documented manual steps for what a unit test can't reach.
- Capture edge-case scenarios (auth, billing, webhook flows) in your PR description.

## Commit & Pull Request Guidelines
- Follow the existing history: short, imperative commit subjects (for example, `add documentation`, `hide agents tab`). Squash fixup commits locally.
- PRs must describe the change, list required migrations or env vars, and include screenshots/GIFs for UI updates. Link related issues and note any follow-up tasks or Stripe webhook changes.
- Validate locally (`pnpm lint`, `pnpm test`, `pnpm build`, critical flows) before requesting review; note anything you could not verify.
- `.source/index.ts` is generated by Fumadocs from `content/` (MDX, `meta.json`, etc.). When your change touches `content/` and `.source/index.ts` shows up in `git status` as a result, include it in the same commit — otherwise the next dev's build regenerates it and produces a noisy unrelated diff.

## Security & Configuration Tips
- Store secrets in `.env.local` and never commit them.
- Stripe and Supabase webhooks should use environment-specific secrets; rotate keys promptly if exposed and update `source.config.ts` when documentation sources change.


## Adding a New "Featured On" Badge

Badges are listed in `components/landing/sections/featured-section.tsx` and scroll in a marquee on the landing page.

### Steps

1. **Get the badge image.** Try the directory's embed page. If the badge URL is an external SVG or PNG, test it first:
   ```bash
   curl -I <badge-url>
   ```
   If it returns 200, use the external URL directly. If it returns 403 or is Cloudflare-protected, download it manually in a browser and save it to `public/images/featured/<name>-badge.<ext>`.

2. **For local files**, place the image in `public/images/featured/` and reference it as `/images/featured/<name>-badge.<ext>`.

3. **Add the entry** to the `featuredIn` array in `featured-section.tsx`:
   ```ts
   {
     name: 'Directory Name',
     logo: '/images/featured/dirname-badge.svg', // or external URL if reliable
     url: 'https://directory.com/vicoa',
     width: 120,  // check actual badge dimensions
     height: 40,
   },
   ```

4. **Rendering note**: SVGs and `LaunchIgniter` use a plain `<img>` tag (no Next.js Image optimization). All other formats use Next.js `<Image fill>`. This is handled automatically by the component — no code change needed.

5. **Check badge dimensions** — use the actual pixel dimensions of the badge so it renders without distortion. Common sizes: `120×40`, `150×54`, `179×32`.

# 39 — Integration guide for a portfolio's agent
**Status:** done
**Depends on:** 35; the validation run also needs 40, so that the copy of the widget built for the site no longer holds the removed suggestions
**Human required:** yes: the owner says when their site repository (`DayriseA.github.io`) is ready for the validation run, and reviews the integration branch there. Nothing is pushed in that repository.
**Size:** M
## Goal
Someone who clones the public repository next to their own portfolio repository can integrate the widget by following one guide. They can do it by hand, or through their coding agent (Claude Code, Codex, …) asked to "integrate this widget into my portfolio".

Today the pieces are scattered:
- the README snippet;
- `docs/08` §1, §14 and §15;
- a pointer to the human steps in `docs/12` §12.

Nothing gives an ordered path for an agent working in the site's repository. The README and `docs/08` §1 also describe an npm package and a GitHub release asset that are not published (checked on 2026-11-04: `npm view @askfolio/widget` answers 404, and the repository has no release; S39, after 28b).

The new `docs/13-integration-guide.md` gives that path, with stop points for what only a human can do. It is validated like task 35: an agent briefed with the guide alone integrates the widget into the owner's portfolio, on a local branch, against a local service.
## Governing documents
- `docs/08-widget.md`:
  - §1 (loading, embedding, CSP);
  - §2 to §7 (attributes, API, events, lifecycle, Turnstile, states);
  - §13 (theming);
  - §14 (integration recipe);
  - §15 (development recipe).
- `docs/06-security-and-abuse.md` §4.3 (Turnstile hostnames), §10 (notices the integrator displays)
- `docs/03-api-contract.md` §4 (sessions), §9 (health)
- `docs/10-configuration-reference.md` (`ASKFOLIO_ALLOWED_ORIGINS`, the Turnstile keys)
- `docs/12-operator-guide.md` (getting a service: workspace, cards, build, local push, deployment) and its §12 human steps
- `docs/07-maintainer-cli.md` §2.11 (`askfolio guide`)
- Task 35 (validation by an agent briefed with a guide alone), task 28b (the owner's production integration)
## Scope
### In
- `docs/13-integration-guide.md`, written for an agent that works in the portfolio's repository, with the Askfolio checkout next to it. In order:
  1. **A running service comes first.**
     - Locally: the owner path of `docs/12`, up to the local push.
     - Then `deploy/docker-compose.yml`, with the Turnstile always-pass test keys and the site's local origin in `ASKFOLIO_ALLOWED_ORIGINS`.
     - Production comes later (`docs/12` §8 and §12).
  2. **Getting `askfolio-chat.js`.**
     - Today: run `pnpm install && pnpm build` in the checkout, then copy `packages/widget/dist/askfolio-chat.js` into the site.
     - The copy is pinned: the version and the commit are noted next to it.
     - The npm package and the release asset are named as the future channel, not as available, until S39 publishes them.
  3. **Embedding.**
     - Where the script and the element go for common static generators. Plain HTML, Jekyll, Hugo, Astro and a static Next export are examples, not an exhaustive list.
     - The attributes, and `lang`.
     - One scope button per project page, with the project ids from the snapshot: `<checkout>/snapshot/manifest.json`, or the workspace's `askfolio.yaml` (`/v1/health` holds none, S98 (a)).
     - The job-offer button.
     - Theming (§13).
  4. **The site's side of security.**
     - The CSP entries (`docs/08` §1).
     - The origins in `ASKFOLIO_ALLOWED_ORIGINS`.
     - The Turnstile hostnames.
     - The privacy page and the notices (`docs/06` §10).
  5. **The checks.**
     - Health is reachable from the page.
     - A session opens, with the Turnstile test keys.
     - One question in one project scope gets an answer.
     - With the service stopped, the widget shows the `unavailable` state (`docs/08` §15 step 4).
     - The other degraded states are optional.
  - **Stop points**, where the agent asks the human:
    - the production Turnstile widget and its hostnames;
    - the production service URL;
    - the contact address shown to visitors;
    - the wording of the privacy page;
    - going live, which means any push of the site repository: GitHub Pages and similar hosts publish on push.
- **The README and `docs/08` §1.**
  - Fix the README "Integration" section and `docs/08` §1, so that they no longer present the npm package or the release asset as published.
  - Link `docs/13` from the README and from `docs/12` §12.
- **`askfolio guide integration`.**
  - It prints `docs/13` byte for byte, the way `askfolio guide` prints `docs/12`: embedded at build, and tested against the file with no normalisation.
  - `askfolio guide` is unchanged.
  - Update `docs/07` §2.11 and the `--help`.
- **Validation, like task 35.**
  - A fresh agent session works in the owner's site repository (`C:\Users\dayri\Repos\DayriseA.github.io`), on a new local branch.
  - It is briefed with `docs/13` alone, or `askfolio guide integration`, and the request "integrate the Askfolio widget into this portfolio".
  - It works against the local service, which already runs with the current snapshot (the supervisor starts it). Step 1 of the guide is therefore checked by reading, since task 35 already validated the `docs/12` path.
  - It stops where the guide says. The supervising agent answers within the owner's standing instructions and records each stop.
  - Every place where the agent had to look beyond `docs/13`, or went wrong because of it, is fixed in `docs/13` in this task.
### Out (explicitly deferred to which task)
- The production values, publishing the site and the browser checks on the portfolio origin: 28b.
- Publishing `@askfolio/widget` to npm and as a release asset: S39, the owner, after 28b.
## Deliverables
- `docs/13-integration-guide.md`.
- The changes to the README, `docs/08` §1 and `docs/12` §12.
- `askfolio guide integration`, its test, and `docs/07` §2.11.
- In the owner's site repository: a local branch with the integration, not pushed, for the owner's review and for 28b.
- Execution notes:
  - a summary of the agent's transcript;
  - the stop points and their answers;
  - the gaps found and fixed;
  - the checks and their cost.
## Acceptance criteria
1. An agent briefed with `docs/13` alone integrates the widget into the owner's site, on a local branch, and the checks of step 5 pass against the local service.
2. The README and `docs/08` no longer present an unpublished channel as available.
3. `askfolio guide integration` prints `docs/13` byte for byte; `askfolio guide` still prints `docs/12`.
4. Nothing is pushed in the site repository, and the owner reviewed the branch.
## Verification
```bash
node scripts/container.mjs -c 'pnpm lint && pnpm typecheck && pnpm test && pnpm build'
node packages/cli/dist/bin.js guide integration | cmp - docs/13-integration-guide.md   # on the host, after the host build
docker compose -f deploy/docker-compose.yml up -d --build askfolio                     # on the host: test keys, the site's local origin allowed
git -C /c/Users/dayri/Repos/DayriseA.github.io status -sb                              # on the host: the integration branch, nothing pushed
```
## Notes for the implementer
- **The site repository belongs to the owner.**
  - Work only on a new local branch there.
  - Never push it, and never touch its default branch: GitHub Pages publishes on push.
- **The browser checks run on a local origin**, with the Turnstile always-pass test keys. The real production token stays with 28b (S38).
- **Frugality.** The checks of step 5 need one chat turn in one project scope. Run no eval unless a prompt changes; none should.
- **The guide is for any integrator, not only the owner.** It holds no owner-specific value: use placeholders in the style of `example.com`, as `docs/08` §14 does.
- **Timing.** The owner is finishing their site's update. Start the validation run only after the owner says the site repository is ready. The guide itself can be written before that.
## Execution notes

### Writing phase (2026-11-06): everything in "In" except the validation run
The task stays `in-progress`. **What remains: the validation run, on the owner's go-ahead (see "Timing"), and with it acceptance criteria 1 and 4.** Criteria 2 and 3 are met by this phase. The transcript summary, the stop points and their answers, and the cost go below when that run happens.

Done:
- `docs/13-integration-guide.md`: sections 1 to 5 are the task's steps 1 to 5, then 6 the stop points, 7 production. No owner-specific value (a test checks for it).
- `askfolio guide integration`: `guide` takes one optional argument, `integration`; any other is a usage error (exit 2). `scripts/embed-guide.mjs` copies both guides; `files` and `.gitignore` already cover `guide/`. `docs/07` §2.11, `--help` and the layout in `AGENTS.md` updated. `docs/02` untouched (rule 16).
- README "Integration" and `docs/08` §1 no longer present the npm package or the release asset as published. Links to `docs/13` from the README, `docs/12` §12, `docs/08` §1 and §14, `AGENTS.md`.
- Tests: `packages/cli/test/guide.test.ts` (byte for byte with no normalisation, flags, invalid variables, usage errors, the stop points, the test keys against `DEVELOPMENT_DEFAULTS`, no unpublished channel, no owner value) and `packages/widget/test/integration-guide.test.ts` (the attribute table, the 16 properties with their defaults, the states, the Turnstile CSP entries against the code).

Where the code or a source contradicted the task or a doc:
- **`/v1/health` holds no project ids** (`HealthResponseSchema`). The guide reads `<checkout>/snapshot/manifest.json` or `<workspace>/askfolio.yaml`; the task file is corrected (S98 (a)).
- **`docs/02` §3.1 still says "published"**, and §13 does not list `docs/13`: left as is, rule 16 and this run's scope (S98 (b)).
- **`docs/08` §1 CSP sentence** does not cover `style-src`, and the §14 inline script needs a hash under `script-src 'self'`. §1 and §14 now point to `docs/13`; correcting the sentence itself stays with 28b's browser check (S98 (c), (e)).
- **`service-url`**: the code accepts more than the "origin" of `docs/08` §2 (S98 (f)). The guide follows the code.
- **An origin that is not allowed never surfaces as `origin_not_allowed` in a browser.** The `403` is on the preflight, so `fetch` rejects and the widget shows `error.network` with `network_error`, while health works, since it answers every origin. The guide says so, and gives a `curl` preflight that tells allowed from not allowed.
- **Turnstile facts, checked on Cloudflare's pages on 2026-11-06:** the test keys work on any hostname, and `1x00000000000000000000AA` is a visible widget. The CSP page lists `script-src` and `frame-src` and does not mention `style-src`.

Not verified, because this phase runs nothing against a browser or a stack:
- the `style-src` behaviour (the guide marks it as not checked in a browser; check 1 of section 5 covers it);
- the `curl` commands of sections 1.3 and 5 against a running service (they follow the code and `docs/03`; the local stack belongs to task 38's session);
- the generator specifics of section 3.1 (Jekyll, Hugo, Astro, Next), written from knowledge of these tools, not run. The validation run exercises one of them.

Verification:
- Container: `pnpm lint`, typecheck, tests and build pass (shared 312, state 273, widget 224, cli 711, service 818). The first pass failed on a format error, a wrong constant name and a `URL` under happy-dom, all in the new tests and script; after those narrow fixes the failing parts and the build were rerun, not the whole baseline.
- The build prints that the widget is 9 bytes over its validated threshold, within the margin. No widget source changed in this task.
- Host, at `f73a869`: `pnpm install --frozen-lockfile && pnpm build` exit 0; `guide integration | cmp - docs/13-integration-guide.md` exit 0; `guide | cmp - docs/12-operator-guide.md` exit 0; `guide bogus` exit 2.
- No paid call, no eval, no deployment, nothing against Fly or Convex, no `docker compose`, nothing in the site repository.

Independent review of this phase (Fable 5.1 High, 2026-11-06): approve with fixes, all applied by the supervisor.
- Medium: `docs/13` §1.2 and §1.3 told the reader to set `ASKFOLIO_ALLOWED_ORIGINS` with no caveat. That would drop existing entries and recreate a stack the reader may not own. It now says to add `<origin>` to the list, and to ask first if the stack is not theirs.
- Low: the shell assumption stated; how to install pnpm; Hugo's current `baseof.html` path; a plain script tag first for Next; `<checkout>/snapshot`; the scope-change divider only after messages; a console listener so that check 2 can observe `askfolio:error`.
- `docs/06` §4.3: the test secret's hostname claim corrected (S98 (g)).
- Left as is, after review: `docs/02` §3.1 and §13 (S98 (b)), and the `docs/08` §1 CSP sentence, which task 28b owns (S98 (c)). The reviewer could not verify the Jekyll address that `jekyll serve` prints or the dev-server ports from primary pages; §1.3 has the reader take the origin from the address bar, so a wrong one does no harm.

### Validation run (2026-11-06)
Setup, by the supervisor: `dev` merged into this branch (`7cb39eb`), so that the widget holds no built-in suggestion (task 40); host build; `push --target local:` of the owner's snapshot `20261106T134500Z`; the stack started with the test keys and the origins `http://localhost:4000` and `http://127.0.0.1:4000` allowed. A fresh agent (Opus 5.5 High) worked in the site repository, briefed with `docs/13` alone and the owner's request "Integrate the Askfolio widget into this portfolio. Work from the `dev` branch, not `main`."

Transcript summary: it read the guide, found the service running and not its own, checked the origin with the preflight (`204`, so `.env` was neither read nor changed), then followed the plain HTML path: the file and its pin, one button in each of the six project boxes and one job-offer button in the contact section, on the English and the French page, a theme, and draft privacy pages for both languages. It finished everything else before it stopped at its questions. Beyond the guide it looked only at `ls` and `tail` on `dist/`, `git status --ignored` and `git log -1` in the checkout, and `docker ps`.

Result in the site repository: branch `feat/askfolio-widget`, cut from `dev` at `fb188f2`, not pushed; `main` and `dev` untouched. The committed widget file is byte-identical to the build.

Checks of section 5 (`curl` commands and browser pane):
- The two commands: health as expected, `POST /v1/sessions` `201`.
- 1 to 4 passed. Check 3 was one question on `checkout-surge` (`public`): `waiting`, `streaming`, `idle` in about 6 s, 1103 characters, `validation: not_required`, a Sources list.
- 5 passed through the console fallback, since the stack was not the agent's: state `unavailable`, the 7 buttons hidden, the page still rendered, a reload restored them. A real stop of the service and the muted launcher (excluded by `hide-when-unavailable`) were not seen.
- Also seen: a French widget on `/fr/` without `lang`, no horizontal overflow at 375 px, `/privacy/` rendering. The reviewer later saw `/fr/privacy/` render too.

Cost: one paid question, not measured separately; no eval, no job-offer analysis.

Stop points the agent raised, and their answers:
- Contact address: open.
- Privacy wording: open. The drafts carry placeholders (contact, processors, transfer safeguards), and a sentence on the rest of the site that the footer's third-party iframe contradicts.
- Production service URL and Turnstile widget: known from task 28, applied in task 28b.
- Going live: not asked; the branch holds local values.

Gaps found and fixed in `docs/13`:
- Section 3.1 contradicted section 3.2 on `lang`: copied literally, its markup gives an English widget on a French page. `lang` left the markup.
- No warning about a fixed element of the site over the launcher (here a back-to-top button). Added to section 3.6 and check 1.
- "One button per project page" did not fit a single page with project boxes; `service-url` "in one place" had no case for a site with no generator; nothing on a privacy page per language, or on what `/privacy` means on plain HTML. All covered in sections 3.1, 3.3 and 3.4.
- Section 2: building "from the commit the service was built from" gave no way to find it (health holds only the version), the build was not required when `dist` exists, and `core.autocrlf` would change the copy's line ends at a later checkout.
- Section 3.4: the sample draft may not suit a `summary-only` project; an `open()` with no scope also starts a new conversation after a project button.
- Section 3.6: nothing for a site that is always dark.
- Section 4.4: whether the contact stop point covers the privacy page's contact, who states the transfer safeguards, and that the list does not cover what the rest of the site loads.
- Section 5: hidden text in the shadow root reads like a failure, and the network list can report `POST /v1/chat` as aborted because the widget closes the stream after `done` (`stream.ts`).
- Section 6: the contact stop point did not say to propose what the site already shows.
- Section 1 of "The path": the branch to start from.

Not a gap in the guide, raised with the owner: the answer's prose names internal paths such as `projects/checkout-surge/CARD.md`. The system prompt asks for it ("Cite the files you relied on, inline, as code-formatted paths"), so changing it is a prompt change, with a new version and an eval.

Task 28b updated: the branch as its reference, no `private` project left in production (its checks now use the `summary-only` project), the production values at the end of task 38.

Independent review (Fable 5.1 High, 2026-11-06), of the guide's corrections and of the site branch: approve with fixes, applied by the supervisor. The inline script and the hash sentence left in task 28b, which contradicted the branch, are gone, and 28b lists the four files holding `service-url` and what to remove from the privacy pages once they are approved. The `/privacy/` sentence of section 3.1 no longer misleads a Next reader. The reviewer saw the buttons on the right projects on both pages, the privacy pages and `chat.state` `idle` on all four pages, and did not open the panel. For the owner to decide: the sentence on the rest of the site, the controller line, the OpenAI processor line (production holds no `private` project today), and the back-to-top button, now higher on every page even when the widget is hidden.

The owner's answers, 2026-11-06, applied on the site branch by the supervisor: `contact-url` holds the address the site already shows; the template's third-party iframe is removed from the footer, so the privacy pages can say the rest of the site collects nothing of its own (they also name GitHub Pages' logs); the controller line stands; the OpenAI line stays, worded "when the assistant holds any", because the owner would forget to add it back with a private project. The processors were confirmed against the deployment. The transfer safeguards carry a proposed wording, still bracketed. Internal paths in answers became task 42.

The owner tried the branch on the local stack, 2026-11-06, and validated it for this milestone: what is there works (criterion 4). `feat/askfolio-widget` stays local at `ad4abc4`, and the site's `main` and `dev` are untouched at `fb188f2` (criterion 4; origin holds only those two branches). The back-to-top offset stays as the branch has it; the owner raised nothing about it.

Not settled here, and moved to task 28b because nothing is published before it: the owner has not approved the privacy pages, and the transfer safeguards wording is still in brackets. The pages keep their draft banner and `noindex`.

The owner also found the agent far too restricted for a legitimate question, and said other things deserve correcting. That is not this task: it became task 43.

Superseded by the owner's decision of 2026-11-06, when task 28b became "Verify production": the privacy pages and `feat/askfolio-widget` belong to the portfolio's own worksite, outside this backlog.

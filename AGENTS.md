# AGENTS.md

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage labels with default names. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.


# Repository Agent Guidelines

These guidelines come from the upstream skill collection. This repo installs skills under `.agents/skills/` rather than authoring them, so the rules below describe how the installed set is organized and when the upstream authoring conventions apply.

Skills are installed into bucket folders under `.agents/skills/`:
- `engineering/`: daily code work
- `productivity/`: daily non-code workflow tools
- `misc/`: kept around but rarely used, not promoted
- `in-progress/`: beta: public on purpose, feedback wanted, not shipped in the core set
- `deprecated/`: no longer used

Top-level skill folders (`impeccable/`, `playwright-cli/`) are installed directly from their upstream sources and sit outside the buckets.

Every skill in `engineering/` or `productivity/` (the **promoted** buckets) is tracked in `skills-lock.json`. The top-level `README.md` documents the product, not the skill collection, so installed skills do not appear there. Skills in `misc/`, `in-progress/`, and `deprecated/` are installed but not promoted.

Install commands come from the upstream skill sources and are recorded in `skills-lock.json`. Install or update a skill with:

```bash
npx skills add <source> -a opencode
```

Each installed skill is identified by the `name` in its `SKILL.md` frontmatter, which must match its entry in `skills-lock.json`.

The upstream collection gives each bucket a `README.md` that lists every skill in the bucket with a one-line description, with the skill name linked to its `SKILL.md`, and groups the promoted buckets' entries into **User-invoked** and **Model-invoked**. This repo does not author or maintain those files; the upstream source is the canonical index.

The upstream collection also gives skills in `engineering/` and `productivity/` a human-facing docs page at `docs/<bucket>/<skill-name>.md`, published at `https://aihero.dev/skills-<skill-name>`. This repo does not mirror those pages: installed skills keep their documentation upstream, and project-specific documentation lives in `docs/agents/`.

Every `SKILL.md` is either user-invoked (`disable-model-invocation: true` in frontmatter, reachable only via slash command by the human) or model-invoked (model- or user-reachable).

[`ask-matt`](./.agents/skills/engineering/ask-matt/SKILL.md) is the router that maps every user-reachable skill and how they relate. Whenever you add, rename, remove, or change how a user-reachable skill fits the flows, re-read `ask-matt`'s `SKILL.md` and update it so the map stays accurate: a new skill it never mentions, or a stale one it still routes to, is a router that lies.

## OpenCode and Agent Harness Integration

The upstream collection links skills outside `deprecated/` and `misc/` into the local harness skill directories `~/.config/opencode/skills/` and `~/.agents/skills/`. This repo does not maintain those global links: OpenCode reads project skills directly from `.agents/skills/`, and the installer target is `opencode`:

```bash
npx skills add <source> -a opencode
```

Do not create symlink farms or duplicate skill trees for other harnesses. `.github/` and `.codex/` copies are not part of the project.

## Universal Agent Rules

- **No em-dashes:** No em-dashes anywhere in this repo's prose (`SKILL.md` files, docs, `README.md`, `CHANGELOG.md`, ADRs, changesets, code comments). Where a sentence reaches for one, rewrite it instead with a comma, colon, period, parentheses, or a conjunction, whichever the sentence actually wants; never do a blind character substitution.
- **Clean Subagent Context:** Every skill that dispatches a subagent must execute with a fresh context window. OpenCode and other harnesses must not inherit the parent session context, as subagents require clean token isolation.

## Triage and Issues

Canonical names remain unchanged. See `docs/agents/triage-labels.md`. Issues are judged against the project scope described in [`README.md`](./README.md) and the relevant `.scratch/<feature-slug>/spec.md`.

# Website Workflow
1. Style: read DESIGN.md and PRODUCT.md, do not invent your own.
2. New section: use the impeccable skill (craft).
3. Animations: only after the layout is finished.
4. After every change: use playwright-cli to open the page, take a screenshot, and check mobile width and the console.
5. At the end: run impeccable audit, then polish.
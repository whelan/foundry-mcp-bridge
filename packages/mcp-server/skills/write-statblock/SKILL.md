---
name: write-statblock
description: "Write or edit an Obsidian Fantasy Statblocks note in the 2024 action grammar, lint it with the lint_statblock tool and import it into Foundry with import_npc. Use when asked to create, write, convert or check a statblock, make an NPC or monster for Foundry, or ask whether a block is 2024 and will import."
---

# Write a statblock, lint it, import it

The foundry bridge imports **2024 action text only**. A 2014 attack ("Melee Weapon
Attack: +5 to hit") or 2014 save prose ("must succeed on a DC 15 Constitution saving
throw") imports with **no error** as a description-only feat that cannot be rolled.
`lint_statblock` is the only thing that catches this before import, so it is mandatory.

## Workflow

1. Write the note: a fenced ` ```statblock ` block of Fantasy Statblocks YAML
   (layout `basic-5e`), using the grammar below.
2. Call `lint_statblock` with `path` (absolute path of the `.md` on the machine that
   runs the bridge) or `markdown` (the note's text). It runs the importer's own
   parsers, so a clean lint converts exactly as it reads.
3. Fix every `FAIL`: an action that reads as if it rolls but will not. Read every
   `WARN` (for example an unknown damage type); it is not fatal.
4. Repeat until `passed: true`. `statblockFound: false` means no fence was found:
   the note is not a statblock yet, whatever `fails` says.
5. Only then import: `import_npc { markdown, folder?, mode? }` (upsert by name by
   default). It lints again and refuses a block with a FAIL.

If the repo you are in has its own statblock lint (an npm script or a hook), run that
too; it may add house rules on top of the grammar.

## The 2024 grammar

**Attack actions.** The text must read exactly like this:
```
Melee Attack Roll: +5, reach 5 ft. Hit: 10 (2d6 + 3) slashing damage.
Ranged Attack Roll: +4, range 60/240 ft. Hit: 7 (2d6) piercing damage.
```
Extra damage: `... plus 3 (1d6) necrotic damage.`

**Save actions.** Lead with the ability, then the DC:
```
Constitution Saving Throw: DC 15, each creature in a 15-foot cone.
Failure: 22 (4d10) poison damage. Success: Half damage.
```
The flowing form `... or half as much damage on a successful save.` also parses.
DC-first 2014 prose does not, though it reads fine to a human. **This is the most
common mistake**, above all in legendary and lair actions copied from 2014-era text.

**Recharge.** Append `(Recharge 5-6)` or `(Recharge 5)` to the action's `name`.

**Legendary and lair actions.** Separate top-level lists, `legendary_actions:` and
`lair_actions:`, with the same `name`/`desc` shape as `actions`. Each gets its own
activation type.

**Damage-type lists** (`damage_resistances`, `damage_immunities`,
`damage_vulnerabilities`). Plain comma lists work, Oxford "and" included. Keep a
conditional clause in its own semicolon-separated segment:
`damage_resistances: "cold; bludgeoning, piercing, and slashing from nonmagical attacks"`.
Mixed into one comma segment, the qualifier is lost and the type becomes unconditional.

**CR.** A number or a fraction string (`"1/2"`, `"1/4"`, `"1/8"`).

## What the lint checks, and what it does not

It checks every action against the real attack and save parsers, every damage type
against the known set, that CR resolves to an XP value, and that the whole block
converts to a Foundry actor without throwing.

It does not check the math (to-hit and DC against ability plus proficiency), and it
does not model prose like "can take 3 legendary actions"; that stays text on the actor.

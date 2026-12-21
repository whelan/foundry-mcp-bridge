/**
 * M4: Convert parsed statblocks to dnd5e Foundry actor JSON.
 *
 * This module takes a StatblockData and converts it to a Foundry actor document
 * suitable for import. It handles:
 * - Ability scores and modifiers
 * - AC, HP, and speed
 * - Skill and saving throw proficiencies
 * - Item creation (features, weapons)
 * - Traits and resistances
 */

import type { StatblockData } from "./schema.js";
import { skillAbbrev, getSkillAbility, KNOWN_DAMAGE_TYPES, SENSE_RANGE_RE } from "./utils.js";
import { parseAttackAction, parseSaveAction } from "./grammar.js";
import { getProficiencyBonus, getAbilityMod } from "./math.js";
import type { ActivationType } from "./activities.js";
import {
  attackActivity,
  saveActivity,
  utilityActivity,
  toDamagePart,
  parseTemplate,
  stableId,
} from "./activities.js";
import { statblockKey } from "./slug.js";

export interface Dnd5eActorDocument {
  name: string;
  type: "npc" | "character";
  img?: string;
  folder?: string;
  prototypeToken?: { texture?: { src?: string }; sight?: { range: number; visionMode: "basic" | "darkvision" } };
  system: Record<string, unknown>;
  items: Dnd5eItem[];
  effects: unknown[];
  flags?: Record<string, Record<string, unknown>>;
}

export interface Dnd5eItem {
  name: string;
  type: string;
  img?: string;
  system?: Record<string, unknown>;
  flags?: Record<string, Record<string, unknown>>;
}

/**
 * Generic Foundry-core icons used as sensible defaults per item type.
 * These are bundled with Foundry itself (not the dnd5e system), so they're
 * always available regardless of which systems/modules are installed.
 * They are placeholders, not the artwork used by the official monster
 * compendium — matching that requires compendium item lookup (a later tier
 * of this feature, not part of grammar-only conversion).
 */
const DEFAULT_ITEM_ICONS: Record<string, string> = {
  feat: "icons/svg/book.svg",
  weapon: "icons/svg/sword.svg",
};

/**
 * Foundry-core artwork for common monster item names — the same paths the
 * official dnd5e 2024 monsters use (taken from the schema fixtures, plus a
 * few verified against Foundry core's bundled icon library). First match
 * wins; anything unmatched falls back to the per-type svg above.
 */
const ITEM_NAME_ICONS: Array<[RegExp, string]> = [
  [/multiattack/i, "icons/skills/melee/strike-weapons-orange.webp"],
  [/\bclaws?\b/i, "icons/skills/melee/blood-slash-foam-red.webp"],
  [/\bbite\b/i, "icons/creatures/abilities/fangs-teeth-bite.webp"],
  [/\brend\b/i, "icons/skills/melee/shield-damaged-broken-orange.webp"],
  [/\bbreath\b/i, "icons/creatures/abilities/dragon-breath-purple.webp"],
  [/\btail\b/i, "icons/creatures/abilities/tail-swipe-green.webp"],
  [/\bsting(er)?\b/i, "icons/creatures/abilities/stinger-poison-green.webp"],
];

function itemIcon(name: string, type: "weapon" | "feat"): string {
  for (const [re, icon] of ITEM_NAME_ICONS) if (re.test(name)) return icon;
  return DEFAULT_ITEM_ICONS[type]!;
}

const KNOWN_CONDITIONS = new Set([
  "blinded", "charmed", "deafened", "exhaustion", "frightened", "grappled",
  "incapacitated", "invisible", "paralyzed", "petrified", "poisoned", "prone",
  "restrained", "stunned", "unconscious",
]);
const KNOWN_LANGUAGES = new Set([
  "common", "dwarvish", "elvish", "giant", "gnomish", "goblin", "halfling",
  "orc", "abyssal", "celestial", "draconic", "deep speech", "infernal",
  "primordial", "sylvan", "undercommon", "common sign language", "thieves' cant", "druidic",
]);

/** Split a trait list into dnd5e keys vs. free text ("magical bludgeoning…"). */
function splitKnown(values: string[], known: Set<string>): { value: string[]; custom: string } {
  const value: string[] = [];
  const custom: string[] = [];
  for (const v of values) {
    const trimmed = v.trim();
    const k = trimmed.toLowerCase();
    if (known.has(k)) value.push(k);
    else if (trimmed) custom.push(trimmed);
  }
  return { value, custom: custom.join("; ") };
}

/** "darkvision 60 ft." lists → attributes.senses; passive Perception is derived, drop it. */
function buildSenses(senses: string[]): Record<string, unknown> {
  const ranges: Record<string, number | null> = {
    darkvision: null, blindsight: null, tremorsense: null, truesight: null,
  };
  const special: string[] = [];
  for (const s of senses) {
    const m = s.match(SENSE_RANGE_RE);
    if (m) {
      ranges[m[1]!.toLowerCase()] = parseInt(m[2]!, 10);
      // Preserve any trailing qualifier ("(blind beyond this radius)")
      // instead of discarding it now that the range itself is captured.
      const qualifier = s
        .slice(m.index! + m[0].length)
        .replace(/^[.,;\s]+/, "")
        .replace(/^\((.*)\)$/, "$1")
        .trim();
      if (qualifier) special.push(qualifier);
    } else if (!/passive\s+perception/i.test(s)) {
      special.push(s.trim());
    }
  }
  return { units: null, special: special.join("; "), ranges };
}

function buildPrototypeToken(img: string | undefined, sight: ReturnType<typeof tokenSightFromSenses>): Dnd5eActorDocument["prototypeToken"] {
  if (!img && !sight) return undefined;
  return { ...(img ? { texture: { src: img } } : {}), ...(sight ? { sight } : {}) };
}

/**
 * Token sight from the parsed senses: range is the longest of darkvision, blindsight,
 * tremorsense and truesight; darkvision gives the darkvision vision mode, any other
 * sense stays on "basic" (those are detection modes, not a vision mode). Returns
 * undefined when the creature has no sense with a range, so the token keeps Foundry's
 * defaults. `sight.enabled` is left alone: whether an NPC token sees is the GM's call.
 */
export function tokenSightFromSenses(senses: Record<string, unknown>): { range: number; visionMode: "basic" | "darkvision" } | undefined {
  const r = (senses.ranges ?? {}) as Record<string, number | null | undefined>;
  const ranges = ["darkvision", "blindsight", "tremorsense", "truesight"].map((k) => Number(r[k]) || 0);
  const range = Math.max(0, ...ranges);
  if (range === 0) return undefined;
  return { range, visionMode: (Number(r.darkvision) || 0) > 0 ? "darkvision" : "basic" };
}

/**
 * Convert a parsed statblock to a Foundry dnd5e actor document.
 * If `resolvedImagePath` is provided, use it for both img and prototypeToken.texture.src.
 */
export function statblockToFoundryActor(statblock: StatblockData, resolvedImagePath?: string): Dnd5eActorDocument {
  const abilities_ = statblock.abilities_;
  const prof = getProficiencyBonus(statblock.challenge.cr);

  // Skill proficiencies as multipliers; statblock-vs-derived deltas go in roll.bonus
  // (dnd5e 6.0 moved it from bonuses.check; the old path is migrated away, not stored).
  // `ability` must be written explicitly: dnd5e's SkillData default is NOT
  // per-skill, so omitting it made Perception roll off DEX (found live in M6b —
  // the sheet showed Perception +4 instead of +3; the wight fixture stores
  // ability explicitly on every skill).
  const skills: Record<string, Record<string, unknown>> = {};
  for (const p of statblock.skills.proficiencies) {
    const abbrev = skillAbbrev(p.skill);
    if (!abbrev) continue;
    const ability = getSkillAbility(p.skill);
    const mod = getAbilityMod(abilities_, ability);
    const delta = p.bonus - (mod + prof);
    skills[abbrev] = {
      value: 1,
      ability,
      ...(delta === 0 ? {} : { roll: { bonus: String(delta) } }),
    };
  }

  // Ability scores; save proficiencies live on abilities.<abl>.proficient.
  const abilities: Record<string, Record<string, unknown>> = {};
  for (const key of ["str", "dex", "con", "int", "wis", "cha"] as const) {
    abilities[key] = { value: abilities_[key] };
  }
  for (const save of statblock.skills.savingThrows) {
    const key = save.ability.toLowerCase().substring(0, 3);
    if (!abilities[key]) continue;
    const delta = save.bonus - (getAbilityMod(abilities_, key) + prof);
    abilities[key]!.proficient = 1;
    if (delta !== 0) abilities[key]!.save = { roll: { bonus: String(delta) } };
  }

  const dr = splitKnown(statblock.traits.damageResistances, KNOWN_DAMAGE_TYPES);
  const di = splitKnown(statblock.traits.damageImmunities, KNOWN_DAMAGE_TYPES);
  const dv = splitKnown(statblock.traits.damageVulnerabilities, KNOWN_DAMAGE_TYPES);
  const ci = splitKnown(statblock.traits.conditionImmunities, KNOWN_CONDITIONS);
  const langs = splitKnown(statblock.traits.languages, KNOWN_LANGUAGES);

  const legendaryCount = statblock.actions.filter((a) => a.type === "legendary").length;
  const legendaryActionMax = statblock.data.legendary_action_count ?? legendaryCount;
  const legendaryResistance = statblock.abilities.find((a) => a.legendaryResistanceUses !== undefined);
  const hasLairActions = statblock.actions.some((a) => a.type === "lair");

  const spellSlots: Record<string, { value: number; override: number }> = {};
  if (statblock.spellcasting) {
    for (const lvl of statblock.spellcasting.levels) {
      if (lvl.level === 0 || !lvl.slots) continue; // cantrips have no slot bucket
      spellSlots[`spell${lvl.level}`] = { value: lvl.slots, override: lvl.slots };
    }
  }

  // Build system object
  const system: Record<string, unknown> = {
    attributes: {
      // dnd5e 6.0.5 no longer stores `ac.calc` (it is a derived, non-persisted field), so a
      // write that carries it can never read back. Natural armor is calcs ["natural"] with the
      // value in `flat`; any other stated AC is a fixed `override`, which is what the system's own
      // migration turns the old calc "flat" into.
      ac: /natural/i.test(statblock.data.ac_class ?? "")
        ? { flat: statblock.attributes.armorClass, calcs: ["natural"] }
        : { flat: statblock.attributes.armorClass, override: statblock.attributes.armorClass },
      hp: {
        value: statblock.attributes.hitPoints.value,
        max: statblock.attributes.hitPoints.value,
        formula: statblock.attributes.hitPoints.formula,
      },
      movement: {
        // Only the speeds the statblock has — officials omit absent speeds
        // entirely (ghast: walk only; wyrmling: walk/fly/swim/burrow).
        // Values as strings: dnd5e stores speeds as strings (ghast walk: "30") and
        // coerces numbers on write, so a numeric 30 reads back as "30" and fails the
        // pipeline's strict read-back verify (found live in M6a; the mock stores
        // writes verbatim and can't see it). Since dnd5e 6.0 they live under
        // `movement.speeds`; the flat `movement.walk` is migrated away and not stored.
        speeds: Object.fromEntries(
          Object.entries(statblock.attributes.speed)
            .filter(([, v]) => typeof v === "number" && v > 0)
            .map(([k, v]) => [k, String(v)]),
        ),
        units: "ft",
        hover: false,
      },
      senses: buildSenses(statblock.traits.senses),
      ...(statblock.spellcasting ? { spellcasting: statblock.spellcasting.ability } : {}),
    },
    details: {
      biography: { value: "" },
      alignment: statblock.creatureType.alignment,
      type: {
        value: statblock.creatureType.type,
        subtype: statblock.creatureType.subtype ?? "",
      },
      cr: statblock.challenge.cr,
      // No xp (dnd5e derives it from CR) and — critically — no `race`: on
      // NPCs it's a LocalDocumentField (Item reference, officially null); the
      // legacy `race: { value: "" }` is what dry-run rejected with
      // "The value provided to a LocalDocumentField must be a BaseItem instance."
    },
    traits: {
      size: statblock.creatureType.size,
      languages: { value: langs.value, custom: langs.custom, communication: {} },
      dr: { value: dr.value, bypasses: [], custom: dr.custom },
      di: { value: di.value, bypasses: [], custom: di.custom },
      dv: { value: dv.value, bypasses: [], custom: dv.custom },
      ci: { value: ci.value, custom: ci.custom },
    },
    abilities,
    skills,
    resources: {
      legact: { max: legendaryActionMax, spent: 0 },
      legres: { max: legendaryResistance?.legendaryResistanceUses ?? 0, spent: 0 },
      lair: { value: hasLairActions, initiative: hasLairActions ? 20 : null, inside: false },
    },
    ...(statblock.spellcasting ? { spells: spellSlots } : {}),
  };

  // Create embedded items from abilities and actions
  const items: Dnd5eItem[] = [];

  // Add trait features (passive: the "trait" property, no activity)
  for (const ability of statblock.abilities) {
    items.push(
      featItem(ability.name, ability.description, {
        properties: ["trait"],
        flagPrefix: "feat",
        ...(ability.legendaryResistanceUses !== undefined
          ? { uses: dailyUses(ability.legendaryResistanceUses) }
          : {}),
      }),
    );
  }

  // Add actions (weapons and special actions)
  for (const action of statblock.actions) {
    items.push(actionToItem(action));
  }

  const actorImg = resolvedImagePath ?? statblock.data.image ?? undefined;
  return {
    name: statblock.data.name,
    type: "npc",
    img: actorImg,
    system,
    items,
    effects: [],
    prototypeToken: buildPrototypeToken(actorImg, tokenSightFromSenses(buildSenses(statblock.traits.senses))),
    flags: {
      "foundry-mcp-bridge": {
        statblockKey: statblockKey(statblock.data.name),
        tier: 3,
      },
    },
  };
}

/** Item-level `uses` for a recharge action, else the empty default. */
function itemUses(recharge?: { value: number; charged: boolean }): Record<string, unknown> {
  if (!recharge) return { spent: 0, recovery: [], max: "" };
  return {
    spent: 0,
    max: "1",
    recovery: [{ period: "recharge", formula: String(recharge.value), type: "recoverAll" }],
  };
}

/** Item-level `uses` for a daily-recovery feature (e.g. Legendary Resistance), else the empty default. */
function dailyUses(max: number): Record<string, unknown> {
  return {
    spent: 0,
    max: String(max),
    recovery: [{ period: "day", formula: "", type: "recoverAll" }],
  };
}

/** Shared scaffolding for `feat` items (traits, multiattack, save actions, reactions). */
function featSystem(description: string): Record<string, unknown> {
  return {
    description: { value: description, chat: "" },
    type: { value: "monster", subtype: "" },
    properties: [] as string[],
    requirements: "",
    uses: { spent: 0, recovery: [], max: "" },
    activities: {},
  };
}

/** Assemble a `feat` item — the one shape shared by traits, save actions, and purely descriptive actions. */
function featItem(
  name: string,
  description: string,
  opts?: { activities?: Record<string, unknown>; uses?: Record<string, unknown>; properties?: string[]; flagPrefix?: string }
): Dnd5eItem {
  const system = featSystem(description);
  if (opts?.uses) system.uses = opts.uses;
  if (opts?.activities) system.activities = opts.activities;
  if (opts?.properties) system.properties = opts.properties;
  const flags = opts?.flagPrefix
    ? {
        "foundry-mcp-bridge": {
          statblockKey: `${opts.flagPrefix}/${statblockKey(name)}`,
        },
      }
    : undefined;
  return { name, type: "feat", img: itemIcon(name, "feat"), system, ...(flags && { flags }) };
}

/** A zero-damage, typeless base — used when an attack's description had no parseable damage at all. */
const INERT_DAMAGE_PART = {
  number: 0,
  denomination: 0,
  bonus: "",
  types: [] as string[],
  custom: { enabled: false, formula: "" },
  scaling: { number: 1 },
};

/**
 * Convert an action to a Foundry item.
 *
 * Whether an action becomes a rollable "weapon" item or a plain "feat"
 * item is decided by whether the grammar parser actually found an attack
 * roll or saving throw in its description — not by which section it came
 * from. Purely descriptive actions/reactions (e.g. "Multiattack", "Sudden
 * Lurch") have no mechanical roll and belong in the official compendium as
 * "feat" items even though they're under the Actions/Reactions headers.
 */
function actionToItem(action: StatblockData["actions"][0]): Dnd5eItem {
  const attackParsed = parseAttackAction(action.description);
  const saveParsed = parseSaveAction(action.description);
  // action.type's values ("action"/"reaction"/"legendary"/"lair") are exactly
  // dnd5e's activation-type strings — legendary/lair actions must NOT
  // collapse to "action" (that would consume the wrong action-economy slot).
  const activation: ActivationType = action.type;
  // Derived from the item's own stable key, not random: re-synthesizing the
  // same action must produce the same activity id so upsert re-imports with
  // no real edits are true no-ops (see stableId's doc comment).
  const activityId = stableId(`action/${statblockKey(action.name)}`);

  if (attackParsed) {
    const [base, ...extra] = attackParsed.damage;
    return {
      name: action.name,
      type: "weapon",
      img: itemIcon(action.name, "weapon"),
      system: {
        description: { value: action.description, chat: "" },
        type: { value: "natural", baseItem: "" },
        damage: {
          // No parsed damage (rare): an inert base with no types.
          base: base ? toDamagePart(base) : INERT_DAMAGE_PART,
          versatile: {
            number: null,
            denomination: null,
            types: [],
            custom: { enabled: false },
            scaling: { number: 1 },
          },
        },
        range: {
          value: attackParsed.range?.normal ?? null,
          long: attackParsed.range?.long ?? null,
          reach: attackParsed.reach ?? null,
          units: "ft",
        },
        properties: [],
        proficient: null,
        uses: itemUses(action.recharge),
        activities: attackActivity({
          id: activityId,
          bonus: attackParsed.bonus,
          attackType: attackParsed.type === "ranged" ? "ranged" : "melee",
          extraParts: extra.map(toDamagePart),
          activation,
          consumesItemUse: !!action.recharge,
        }),
      },
      flags: {
        "foundry-mcp-bridge": {
          statblockKey: `action/${statblockKey(action.name)}`,
        },
      },
    };
  }

  if (saveParsed) {
    return featItem(action.name, action.description, {
      uses: itemUses(action.recharge),
      flagPrefix: "action",
      activities: saveActivity({
        id: activityId,
        ability: saveParsed.ability.toLowerCase().substring(0, 3),
        dc: saveParsed.dc,
        parts: saveParsed.damage.map(toDamagePart),
        onSave: saveParsed.onSave,
        template: parseTemplate(action.description),
        consumesItemUse: !!action.recharge,
        activation,
      }),
    });
  }

  // Purely descriptive (Multiattack, reactions without rolls, …): a feat with
  // a utility activity so it still shows under the right action economy.
  // Still recharge-limited if the statblock says so (e.g. a narrative-only
  // "Roar (Recharge 5-6)" the grammar parser didn't classify as attack/save).
  return featItem(action.name, action.description, {
    activities: utilityActivity({ id: activityId, activation }),
    uses: itemUses(action.recharge),
    flagPrefix: "action",
  });
}

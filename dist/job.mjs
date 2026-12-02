// meta-job/src/job.ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";

// src/i18n.ts
var current = "en";
var tables = {};
function fill(text, vars) {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (whole, name) => name in vars ? String(vars[name]) : whole);
}
function t(en, vars) {
  const entry = current === "en" ? void 0 : tables[current]?.[en];
  return fill(typeof entry === "string" ? entry : entry?.other ?? en, vars);
}

// src/core/json.ts
var isRow = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : void 0;
var rowsOf = (v) => Array.isArray(v) ? v.filter(isRow) : [];

// src/core/catalog.ts
var CATALOG_URL = "https://assets.clashk.ing/static_data.json";
var TOWN_HALL_ID = 1000001;
var LABORATORY_ID = 1000007;
var PET_HOUSE_ID = 1000068;
var HERO_HALL_ID = 1000071;
var BUILDER_HALL_ID = 1000034;
var STAR_LABORATORY_ID = 1000046;
var SOURCE_KEYS = [
  ["buildings", "building", false],
  ["traps", "trap", false],
  ["troops", "troop", true, ["required_lab_level", LABORATORY_ID]],
  ["spells", "spell", true, ["required_lab_level", LABORATORY_ID]],
  ["heroes", "hero", true, ["required_hero_tavern_level", HERO_HALL_ID]],
  ["pets", "pet", true, ["required_pet_house_level", PET_HOUSE_ID]],
  // Guardians (Town Hall 18) are upgraded by a builder, priced like heroes.
  ["guardians", "guardian", true],
  // Equipment is upgraded instantly with ore; each row holds the ore to reach the next level.
  ["equipment", "equipment", true],
  ["helpers", "helper", false]
];
function indexCatalog(raw, fetchedAt) {
  if (!isRow(raw)) throw new Error(t("Game data is not a JSON object."));
  const items = /* @__PURE__ */ new Map();
  const townHallUnlocks = /* @__PURE__ */ new Map();
  const builderHallUnlocks = /* @__PURE__ */ new Map();
  const crafted = [];
  for (const [key, category, rowCostsNextStep, requirement] of SOURCE_KEYS) {
    for (const src of rowsOf(raw[key])) {
      const id = num(src._id);
      if (id === void 0 || typeof src.name !== "string") continue;
      const village = typeof src.village === "string" ? src.village : "home";
      const requiresId = requirement && (village === "builderBase" && requirement[1] === LABORATORY_ID ? STAR_LABORATORY_ID : requirement[1]);
      const levels = [];
      for (const lv of rowsOf(src.levels)) {
        const level = num(lv.level);
        if (level === void 0) continue;
        const requiredLevel = requirement ? num(lv[requirement[0]]) : void 0;
        const ore = isRow(lv.upgrade_cost) ? lv.upgrade_cost : void 0;
        levels.push({
          level,
          requiredTownHall: num(lv.required_townhall) ?? null,
          time: num(rowCostsNextStep ? lv.upgrade_time : lv.build_time) ?? 0,
          cost: num(rowCostsNextStep ? lv.upgrade_cost : lv.build_cost) ?? 0,
          ...requirement && requiresId && requiredLevel ? { requires: { id: requiresId, level: requiredLevel } } : {},
          ...ore ? { ore: { shiny: num(ore.shiny_ore) ?? 0, glowy: num(ore.glowy_ore) ?? 0, starry: num(ore.starry_ore) ?? 0 } } : {},
          ...isRow(lv.supercharge) ? { supercharge: readSupercharge(lv.supercharge) } : {}
        });
        const unlocksOf = id === TOWN_HALL_ID ? townHallUnlocks : id === BUILDER_HALL_ID ? builderHallUnlocks : void 0;
        if (unlocksOf) {
          unlocksOf.set(
            level,
            rowsOf(lv.unlocks).flatMap((u) => {
              const uid = num(u._id);
              const qty = num(u.quantity);
              return uid !== void 0 && qty !== void 0 ? [{ id: uid, count: qty }] : [];
            })
          );
        }
      }
      levels.sort((a, b) => a.level - b.level);
      const mergedFrom = [];
      const firstLevel = rowsOf(src.levels)[0];
      for (const m of rowsOf(firstLevel?.merge_requirement)) {
        const mid = num(m._id);
        if (mid === void 0) continue;
        const level = num(m.level) ?? 0;
        const existing = mergedFrom.find((s) => s.id === mid);
        if (existing) {
          existing.count++;
          existing.level = Math.max(existing.level, level);
        } else mergedFrom.push({ id: mid, count: 1, level });
      }
      for (const d of rowsOf(src.seasonal_defenses)) {
        const did = num(d._id);
        if (did === void 0 || typeof d.name !== "string") continue;
        const modules = [];
        for (const m of rowsOf(d.modules)) {
          const mid = num(m._id);
          if (mid === void 0 || typeof m.name !== "string") continue;
          modules.push({
            id: mid,
            name: m.name,
            resource: typeof m.upgrade_resource === "string" ? m.upgrade_resource : null,
            levels: readBuildRows(m.levels)
          });
        }
        crafted.push({ id: did, name: d.name, modules });
      }
      items.set(id, {
        id,
        name: src.name,
        category,
        village,
        resource: typeof src.upgrade_resource === "string" ? src.upgrade_resource : null,
        rowCostsNextStep,
        levels,
        mergedFrom,
        ...typeof src.hero === "string" ? { hero: src.hero } : {},
        ...isRow(src.super_troop) && num(src.super_troop.original_id) !== void 0 ? { superOf: num(src.super_troop.original_id) } : {},
        ...num(src.housing_space) !== void 0 ? { housing: num(src.housing_space) } : {},
        ...src.production_building === "Workshop" ? { siege: true } : {}
      });
    }
  }
  if (!items.has(TOWN_HALL_ID)) throw new Error(t("Game data has no Town Hall entry; the format may have changed."));
  return { items, townHallUnlocks, builderHallUnlocks, crafted, fetchedAt };
}
function readBuildRows(raw) {
  const rows = [];
  for (const lv of rowsOf(raw)) {
    const level = num(lv.level);
    if (level === void 0) continue;
    rows.push({ level, requiredTownHall: num(lv.required_townhall) ?? null, time: num(lv.build_time) ?? 0, cost: num(lv.build_cost) ?? 0 });
  }
  return rows.sort((a, b) => a.level - b.level);
}
function readSupercharge(raw) {
  return {
    resource: typeof raw.upgrade_resource === "string" ? raw.upgrade_resource : null,
    requiredTownHall: num(raw.required_townhall) ?? null,
    tiers: readBuildRows(raw.levels).map((r) => ({ tier: r.level, time: r.time, cost: r.cost }))
  };
}

// src/core/army.ts
var TROOP_BASE = 4e6;
var SPELL_BASE = 26e6;
var HERO_BASE = 28e6;
var PET_BASE = 73e6;
var EQUIPMENT_BASE = 9e7;
function codeOf(text) {
  const trimmed = text.trim();
  const match = /[?&]army=([^&\s#]+)/.exec(trimmed);
  return match ? decodeURIComponent(match[1]) : trimmed;
}
function section(code, letter) {
  const match = new RegExp(`${letter}((?:\\d+x\\d+-?)+)`).exec(code);
  if (!match) return [];
  return match[1].split("-").filter(Boolean).map((pair) => {
    const [count, n] = pair.split("x").map(Number);
    return { count, n };
  });
}
function readCode(text) {
  const code = codeOf(text);
  if (!/^[a-z0-9_x-]+$/i.test(code)) return null;
  const parts = (letter, base) => section(code, letter).map(({ count, n }) => ({ id: base + n, count }));
  const heroes = /h((?:\d+(?:m\d+)?(?:p\d+)?(?:e\d+(?:_\d+)*)?-?)+)/.exec(code);
  return {
    units: parts("u", TROOP_BASE),
    spells: parts("s", SPELL_BASE),
    clanUnits: parts("i", TROOP_BASE),
    clanSpells: parts("d", SPELL_BASE),
    heroes: (heroes?.[1].split("-") ?? []).flatMap((part) => {
      const m = /^(\d+)(?:m\d+)?(?:p(\d+))?(?:e(\d+(?:_\d+)*))?$/.exec(part);
      if (!m) return [];
      return [
        {
          id: HERO_BASE + Number(m[1]),
          pet: m[2] === void 0 ? null : PET_BASE + Number(m[2]),
          equipment: m[3] === void 0 ? [] : m[3].split("_").map((e) => EQUIPMENT_BASE + Number(e))
        }
      ];
    })
  };
}
function parseArmy(text, catalog) {
  const code = readCode(text);
  if (!code) return null;
  const parts = /* @__PURE__ */ new Map();
  for (const { id, count } of [...code.units, ...code.spells]) {
    const item = catalog.items.get(id);
    if (!item) continue;
    const researched = item.superOf ?? id;
    parts.set(researched, (parts.get(researched) ?? 0) + count);
  }
  if (parts.size === 0) return null;
  return [...parts].map(([id, count]) => ({ id, count }));
}
function armyUsage(entries, catalog) {
  let attacks = 0;
  const seen = /* @__PURE__ */ new Map();
  for (const e of entries) {
    if (!e.attack || !e.armyShareCode) continue;
    const army = parseArmy(e.armyShareCode, catalog);
    if (!army) continue;
    attacks++;
    for (const part of army) seen.set(part.id, (seen.get(part.id) ?? 0) + 1);
  }
  const used = [...seen].map(([id, n]) => ({ id, attacks: n })).sort((a, b) => b.attacks - a.attacks);
  return { attacks, used };
}
var REGULAR_SHARE = 0.25;
var regulars = (usage) => usage.used.filter((u) => u.attacks >= Math.max(1, usage.attacks * REGULAR_SHARE)).map((u) => u.id);

// src/core/meta.ts
var GLOBAL_PLAYERS = 200;
var SAMPLE_PLAYERS = 1e4;
var LEGEND_LEAGUE_I = 105000036;
var WINDOW_DAYS = 7;
var DAY_MS = 864e5;
var HOUR_MS = 36e5;
var TOWN_HALLS = [19, 18, 17, 16, 15, 14, 13, 12];
var TOWN_HALL_PLAYERS = 2e3;
var TOWN_HALL_DAYS = 30;
var TOWN_HALL_JITTER_DAYS = 10;
var RUN_EVERY_MS = 12 * HOUR_MS;
var MIN_EVERY_MS = 12 * HOUR_MS;
var MAX_EVERY_MS = 72 * HOUR_MS;
var TARGET_NEW = 27;
var OVERFLOW_NEW = 35;
var INACTIVE_DAYS = 7;
var LEGEND_LIST_MS = 24 * HOUR_MS;
function samplePlayers(global, byCountry, cap) {
  const picked = /* @__PURE__ */ new Set();
  for (const tag of global) {
    if (picked.size >= cap) break;
    picked.add(tag);
  }
  const longest = Math.max(0, ...byCountry.map((c) => c.length));
  for (let rank = 0; rank < longest && picked.size < cap; rank++) {
    for (const country of byCountry) {
      if (picked.size >= cap) break;
      if (rank < country.length) picked.add(country[rank]);
    }
  }
  return [...picked];
}
function leaderboardTags(body, tier) {
  const items = isRow(body) && Array.isArray(body.items) ? body.items : [];
  return items.flatMap(
    (p) => isRow(p) && typeof p.tag === "string" && (tier === void 0 || isRow(p.leagueTier) && p.leagueTier.id === tier) ? [p.tag] : []
  );
}
function playerNames(body) {
  const items = isRow(body) ? Array.isArray(body.items) ? body.items : [body] : [];
  return items.flatMap((p) => {
    if (!isRow(p) || typeof p.tag !== "string" || typeof p.name !== "string" || p.name.trim() === "") return [];
    const trophies = num(p.trophies);
    const league = isRow(p.leagueTier) ? num(p.leagueTier.id) : void 0;
    return [[p.tag, { name: p.name, ...trophies !== void 0 ? { trophies } : {}, ...league !== void 0 ? { league } : {} }]];
  });
}
function countryIds(body) {
  const items = isRow(body) && Array.isArray(body.items) ? body.items : [];
  return items.flatMap((l) => isRow(l) && l.isCountry === true && typeof l.id === "number" ? [l.id] : []);
}
function readBattleLog(body) {
  if (!isRow(body) || !Array.isArray(body.items)) return null;
  return body.items.flatMap((item) => {
    if (!isRow(item) || typeof item.attack !== "boolean") return [];
    return [
      {
        attack: item.attack,
        armyShareCode: typeof item.armyShareCode === "string" ? item.armyShareCode : null,
        battleType: typeof item.battleType === "string" ? item.battleType : "",
        stars: num(item.stars) ?? 0,
        destruction: num(item.destructionPercentage) ?? 0,
        opponentTag: typeof item.opponentPlayerTag === "string" ? item.opponentPlayerTag : ""
      }
    ];
  });
}
var LEGEND_TYPES = { legend: true, homeVillage: true };
var TOWN_HALL_TYPES = { legend: true, homeVillage: true, ranked: true };
var MAIN_SHARE = 0.25;
var FULL_ARMY_FILL = 0.75;
var SPELL_FREE_FILL = 0.9;
var FULL_ARMY_PERCENTILE = 0.9;
var MAX_MAIN = 3;
var HERO_SLOTS = 4;
var PART_SHARE = 0.05;
var VARIATIONS = 5;
var LOADOUTS = 2;
var VS_MIN_BATTLES = 20;
var TOP_PLAYER_ATTACKS = 8;
var TOP_PLAYERS = 3;
var OPPONENT_KEYS = ["-2", "-1", "0", "1", "2", "unknown"];
var battleKey = (b) => [b.attacker, b.defender, b.stars, b.destruction, b.code].join("|");
function countBattles(logs, townHallOf = () => 0) {
  const most = /* @__PURE__ */ new Map();
  for (const log of logs) {
    const here = /* @__PURE__ */ new Map();
    const own = townHallOf(log.tag);
    for (const b of log.battles) {
      if (TOWN_HALL_TYPES[b.battleType] !== true || !b.armyShareCode) continue;
      const legend = log.legend && LEGEND_TYPES[b.battleType] === true;
      const th = b.attack ? own : townHallOf(b.opponentTag);
      if (!legend && th === 0) continue;
      const battle = {
        attacker: b.attack ? log.tag : b.opponentTag,
        defender: b.attack ? b.opponentTag : log.tag,
        stars: b.stars,
        destruction: b.destruction,
        code: b.armyShareCode
      };
      const key = battleKey(battle);
      const seen = here.get(key);
      if (seen) here.set(key, { ...seen, n: seen.n + 1, th: seen.th || th, legend: seen.legend || legend });
      else here.set(key, { battle, n: 1, th, legend });
    }
    for (const [key, entry] of here) {
      const seen = most.get(key);
      most.set(key, seen ? { ...seen, n: Math.max(seen.n, entry.n), th: seen.th || entry.th, legend: seen.legend || entry.legend } : entry);
    }
  }
  return most;
}
var partsKey = (parts) => [...parts].sort((a, b) => a.id - b.id).map((p) => `${p.count}x${p.id}`).join("-");
function classify(battle, catalog) {
  const army = readCode(battle.code);
  if (!army) return null;
  const space = /* @__PURE__ */ new Map();
  let siege = null;
  for (const { id, count } of army.units) {
    const item = catalog.items.get(id);
    if (item?.siege) siege ??= id;
    else space.set(id, (space.get(id) ?? 0) + count * (item?.housing ?? 1));
  }
  siege ??= army.clanUnits.find((u) => catalog.items.get(u.id)?.siege)?.id ?? null;
  const housing = [...space.values()].reduce((a, b) => a + b, 0);
  if (housing === 0) return null;
  const spellHousing = army.spells.reduce((a, { id, count }) => a + count * (catalog.items.get(id)?.housing ?? 1), 0);
  const main2 = [...space].sort((a, b) => b[1] - a[1] || a[0] - b[0]).filter(([, s], i) => i === 0 || s >= housing * MAIN_SHARE).slice(0, MAX_MAIN).map(([id]) => id);
  return { battle, army, main: main2, siege, space, housing, spellHousing, armyKey: `${partsKey(army.units)}|${partsKey(army.spells)}` };
}
function isRealAttack({ troops, spells }, capacity) {
  return troops >= capacity * FULL_ARMY_FILL && (spells > 0 || troops >= capacity * SPELL_FREE_FILL);
}
function fullArmy(battles) {
  if (battles.length === 0) return 0;
  const sorted = battles.map((c) => c.housing).sort((a, b) => a - b);
  return sorted[Math.ceil(FULL_ARMY_PERCENTILE * sorted.length) - 1];
}
var kindId = (main2, siege) => `${[...main2].sort((a, b) => a - b).join("-")}${siege === null ? "" : `_${siege}`}`;
function closeness(a, b) {
  const shared = a.main.filter((id) => b.main.includes(id)).length;
  if (shared === 0) return 0;
  const jaccard = shared / (a.main.length + b.main.length - shared);
  return jaccard * 2 + (a.siege === b.siege ? 1 : 0);
}
function byCount(values, keyOf) {
  const groups = /* @__PURE__ */ new Map();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}
var mostCommon = (values, keyOf) => byCount(values, keyOf)[0]?.[0];
function summarize(group, total, catalog) {
  const all = group.all;
  const n = all.length;
  const sum = (f) => all.reduce((a, c) => a + f(c), 0);
  const composition = mostCommon(all, (c) => c.armyKey);
  const sameArmy = all.filter((c) => c.armyKey === composition.armyKey);
  const code = mostCommon(sameArmy, (c) => c.battle.code).battle.code;
  const spellCounts = /* @__PURE__ */ new Map();
  for (const c of all) for (const id of new Set(c.army.spells.map((s) => s.id))) spellCounts.set(id, (spellCounts.get(id) ?? 0) + 1);
  const byHero = /* @__PURE__ */ new Map();
  for (const c of all) {
    for (const h of c.army.heroes) {
      const list = byHero.get(h.id) ?? [];
      list.push({ pet: h.pet, equipment: [...h.equipment].sort((a, b) => a - b) });
      byHero.set(h.id, list);
    }
  }
  const heroes = [...byHero].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).slice(0, HERO_SLOTS).map(([id, loadouts]) => {
    const pets = loadouts.flatMap((l) => l.pet === null ? [] : [l.pet]);
    const gear = loadouts.filter((l) => l.equipment.length > 0);
    return {
      id,
      battles: loadouts.length,
      pet: mostCommon(pets, String) ?? null,
      equipment: mostCommon(gear, (l) => l.equipment.join("_"))?.equipment ?? []
    };
  });
  return {
    main: group.main,
    siege: group.siege,
    battles: n,
    share: n / total,
    threeStarRate: all.filter((c) => c.battle.stars === 3).length / n,
    avgStars: sum((c) => c.battle.stars) / n,
    avgDestruction: sum((c) => c.battle.destruction) / n,
    army: { code, units: composition.army.units, spells: composition.army.spells, battles: sameArmy.length },
    spells: [...spellCounts].map(([id, battles]) => ({ id, battles })).sort((a, b) => b.battles - a.battles || a.id - b.id),
    heroes,
    research: regulars(armyUsage(all.map((c) => ({ attack: true, armyShareCode: c.battle.code })), catalog))
  };
}
var round = (x, places) => Math.round(x * 10 ** places) / 10 ** places;
var SHARE_PLACES = 4;
function results(battles) {
  let three = 0;
  let stars = 0;
  for (const { battle } of battles) {
    if (battle.stars === 3) three++;
    stars += battle.stars;
  }
  return { threeStarRate: round(three / battles.length, SHARE_PLACES), avgStars: round(stars / battles.length, 3) };
}
function vsResults(battles, townHall) {
  const vs = battles.filter((c) => (c.battle.defTh ?? 0) >= townHall);
  if (vs.length < VS_MIN_BATTLES) return { battles: vs.length, threeStarRate: null, avgStars: null, avgDestruction: null };
  return { battles: vs.length, ...results(vs), avgDestruction: round(vs.reduce((a, c) => a + c.battle.destruction, 0) / vs.length, 2) };
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}
var loadoutKey = (heroes) => heroes.map((h) => `${h.id}:${h.pet ?? ""}:${[...h.equipment].sort((a, b) => a - b).join("_")}`).sort().join("|");
function variationHeroes(same) {
  const byHero = /* @__PURE__ */ new Map();
  for (const c of same) {
    for (const h of c.army.heroes) {
      const list = byHero.get(h.id) ?? [];
      list.push(h);
      byHero.set(h.id, list);
    }
  }
  return [...byHero].filter(([, loadouts]) => loadouts.length >= same.length * REGULAR_SHARE).sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).slice(0, HERO_SLOTS).map(([id, loadouts]) => {
    const pets = loadouts.flatMap((l) => l.pet === null ? [] : [l.pet]);
    const pairs = loadouts.flatMap((l) => l.equipment.length > 0 ? [[...l.equipment].sort((a, b) => a - b)] : []);
    return {
      id,
      share: round(loadouts.length / same.length, SHARE_PLACES),
      pet: mostCommon(pets, String) ?? null,
      equipment: mostCommon(pairs, (ids) => ids.join("_")) ?? []
    };
  });
}
var ccKey = (c) => `${partsKey(c.army.clanUnits)}|${partsKey(c.army.clanSpells)}`;
var emptyCc = (c) => c.army.clanUnits.length === 0 && c.army.clanSpells.length === 0;
function exactArmy(same) {
  const heroes = variationHeroes(same);
  const loadout = loadoutKey(heroes);
  const exact = same.filter((c) => loadoutKey(c.army.heroes) === loadout);
  const codeWith = (cc2, fallback) => {
    const withCc = exact.filter((c) => ccKey(c) === ccKey(cc2));
    return mostCommon(withCc.length > 0 ? withCc : fallback, (c) => c.battle.code).battle.code;
  };
  const usualCc = byCount(same, ccKey)[0];
  const cc = { units: usualCc[0].army.clanUnits, spells: usualCc[0].army.clanSpells, share: round(usualCc.length / same.length, SHARE_PLACES) };
  const code = codeWith(usualCc[0], exact.length > 0 ? exact : same);
  const army = { code, units: same[0].army.units, spells: same[0].army.spells, heroes, cc };
  const filled = same.filter((c) => !emptyCc(c));
  if (!emptyCc(usualCc[0]) || filled.length === 0) return army;
  const usualFilled = byCount(filled, ccKey)[0];
  const ccFilled = {
    units: usualFilled[0].army.clanUnits,
    spells: usualFilled[0].army.clanSpells,
    share: round(usualFilled.length / filled.length, SHARE_PLACES),
    filled: round(filled.length / same.length, SHARE_PLACES),
    code: codeWith(usualFilled[0], usualFilled)
  };
  return { ...army, ccFilled };
}
var TOP_CANDIDATES = 6;
function rankPlayers(all, townHall) {
  const byAttacker = /* @__PURE__ */ new Map();
  for (const c of all) {
    const own = byAttacker.get(c.battle.attacker);
    if (own) own.push(c);
    else byAttacker.set(c.battle.attacker, [c]);
  }
  const ranked = [...byAttacker].flatMap(([tag, own]) => {
    const rated = townHall === void 0 ? own : own.filter((c) => (c.battle.defTh ?? 0) >= townHall);
    if (rated.length < TOP_PLAYER_ATTACKS) return [];
    const three = rated.filter((c) => c.battle.stars === 3).length;
    return [{ tag, own, rated, low: wilson(three / rated.length, rated.length).low }];
  });
  return ranked.sort((a, b) => b.low - a.low || b.rated.length - a.rated.length || (a.tag < b.tag ? -1 : 1));
}
function topPlayers(all, townHall, names) {
  return rankPlayers(all, townHall).flatMap((p) => {
    const name = names.get(p.tag)?.name;
    return name ? [{ ...p, name }] : [];
  }).slice(0, TOP_PLAYERS).map(({ tag, name, own, rated }) => ({
    name,
    tag,
    attacks: rated.length,
    ...results(rated),
    army: exactArmy(byCount(own, (c) => c.armyKey)[0])
  }));
}
function summarizeKind(group, total, catalog, townHall, names) {
  const all = group.all;
  const n = all.length;
  const share = (part, whole) => round(part / whole, SHARE_PLACES);
  const variations = byCount(all, (c) => c.armyKey).slice(0, VARIATIONS).map((same) => {
    const { code, units, spells, heroes: heroes2, cc: cc2, ccFilled } = exactArmy(same);
    const variation = { code, units, spells, battles: same.length, ...results(same), heroes: heroes2, cc: cc2, ...ccFilled && { ccFilled } };
    if (townHall === void 0) return variation;
    const { avgDestruction: _, ...vs } = vsResults(same, townHall);
    return { ...variation, vsSameOrHigher: vs };
  });
  const brought = (these, troops, spells) => {
    const counts = /* @__PURE__ */ new Map();
    const add = (parts2, spell) => {
      const here = /* @__PURE__ */ new Map();
      for (const { id, count } of parts2) here.set(id, (here.get(id) ?? 0) + count);
      for (const [id, count] of here) {
        const entry = counts.get(id) ?? { spell, counts: [] };
        entry.counts.push(count);
        counts.set(id, entry);
      }
    };
    for (const c of these) {
      add(troops(c), false);
      add(spells(c), true);
    }
    return [...counts].filter(([, p]) => p.counts.length >= these.length * PART_SHARE).sort(([idA, a], [idB, b]) => Number(a.spell) - Number(b.spell) || b.counts.length - a.counts.length || idA - idB).map(([id, p]) => ({ id, share: share(p.counts.length, these.length), typical: median(p.counts) }));
  };
  const parts = brought(
    all,
    // A siege machine from the Clan Castle sets the kind as one of its own does, so it is listed with it.
    (c) => [...c.army.units, ...c.siege !== null && !c.army.units.some((u) => u.id === c.siege) ? c.army.clanUnits.filter((u) => u.id === c.siege) : []],
    (c) => c.army.spells
  );
  const clanUnits = (c) => c.army.clanUnits;
  const clanSpells = (c) => c.army.clanSpells;
  const cc = brought(all, clanUnits, clanSpells);
  const filled = all.filter((c) => !emptyCc(c));
  const ccEmpty = share(n - filled.length, n);
  const ccWhenFilled = filled.length > 0 && filled.length < n ? brought(filled, clanUnits, clanSpells) : void 0;
  const byHero = /* @__PURE__ */ new Map();
  for (const c of all) {
    for (const h of c.army.heroes) {
      const list = byHero.get(h.id) ?? [];
      list.push(h);
      byHero.set(h.id, list);
    }
  }
  const heroes = [...byHero].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]).slice(0, HERO_SLOTS).map(([id, loadouts]) => {
    const pets = loadouts.flatMap((l) => l.pet === null ? [] : [l.pet]);
    const pairs = loadouts.flatMap((l) => l.equipment.length > 0 ? [[...l.equipment].sort((a, b) => a - b)] : []);
    return {
      id,
      share: share(loadouts.length, n),
      pets: byCount(pets, String).slice(0, LOADOUTS).map((same) => ({ id: same[0], share: share(same.length, loadouts.length) })),
      equipment: byCount(pairs, (ids) => ids.join("_")).slice(0, LOADOUTS).map((same) => ({ ids: same[0], share: share(same.length, loadouts.length) }))
    };
  });
  const kind = {
    id: kindId(group.main, group.siege),
    main: group.main,
    siege: group.siege,
    battles: n,
    share: share(n, total),
    ...results(all),
    avgDestruction: round(all.reduce((a, c) => a + c.battle.destruction, 0) / n, 2),
    variations,
    parts,
    cc,
    ccEmpty,
    ...ccWhenFilled && { ccWhenFilled },
    heroes,
    research: regulars(armyUsage(all.map((c) => ({ attack: true, armyShareCode: c.battle.code })), catalog))
  };
  const withVs = townHall === void 0 ? kind : { ...kind, vsSameOrHigher: vsResults(all, townHall) };
  const top = names ? topPlayers(all, townHall, names) : [];
  return top.length > 0 ? { ...withVs, topPlayers: top } : withVs;
}
function groupBattles(battles, catalog, { minBattles = 15, minShare = 0.01, keepIncomplete = false }) {
  const all = battles.flatMap((b) => classify(b, catalog) ?? []);
  const capacity = fullArmy(all);
  const classified = keepIncomplete ? all : all.filter((c) => isRealAttack({ troops: c.housing, spells: c.spellHousing }, capacity));
  const total = classified.length;
  const incomplete = battles.length - total;
  const groups = /* @__PURE__ */ new Map();
  for (const c of classified) {
    const key = kindId(c.main, c.siege);
    const group = groups.get(key) ?? { main: [], siege: c.siege, own: [], all: [] };
    group.own.push(c);
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const space = /* @__PURE__ */ new Map();
    for (const c of group.own) for (const id of c.main) space.set(id, (space.get(id) ?? 0) + (c.space.get(id) ?? 0));
    group.main = [...space].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([id]) => id);
    group.all = [...group.own];
  }
  const keepAt = Math.max(minBattles, total * minShare);
  const sorted = [...groups.values()].sort((a, b) => b.own.length - a.own.length);
  const kept = sorted.filter((g) => g.own.length >= keepAt);
  let other = 0;
  for (const small of sorted.filter((g) => g.own.length < keepAt)) {
    let target = null;
    let best = 0;
    for (const k of kept) {
      const near = closeness(small, k);
      if (near > best) [target, best] = [k, near];
    }
    if (target) target.all.push(...small.own);
    else other += small.own.length;
  }
  return { classified, total, other, incomplete, kept };
}
var mostUsedFirst = (a, b) => b.battles - a.battles || b.threeStarRate - a.threeStarRate;
function summarizeMeta(battles, players, catalog, fetchedAt, options = {}) {
  const { total, other, kept } = groupBattles(battles, catalog, options);
  const archetypes = kept.map((g) => summarize(g, total, catalog)).sort(mostUsedFirst);
  return { fetchedAt, players, battles: total, other, archetypes };
}
function summarizeMetaV2(battles, players, catalog, fetchedAt, options = {}, townHall) {
  const { classified, total, other, incomplete, kept } = groupBattles(battles, catalog, options);
  const kinds = kept.map((g) => summarizeKind(g, total, catalog, townHall, options.names)).sort(mostUsedFirst);
  if (townHall === void 0) return { fetchedAt, players, battles: total, other, incomplete, kinds };
  const opponents = { "-2": 0, "-1": 0, "0": 0, "1": 0, "2": 0, unknown: 0 };
  for (const { battle } of classified) {
    const defTh = battle.defTh ?? 0;
    opponents[defTh === 0 ? "unknown" : String(Math.max(-2, Math.min(2, defTh - townHall)))]++;
  }
  return { fetchedAt, players, battles: total, other, incomplete, kinds, opponents };
}
var emptyHistory = () => ({
  battles: /* @__PURE__ */ new Map(),
  players: /* @__PURE__ */ new Map(),
  townHalls: /* @__PURE__ */ new Map(),
  panel: /* @__PURE__ */ new Map(),
  clans: /* @__PURE__ */ new Map(),
  legendList: [],
  countries: [],
  legendListAt: 0,
  names: /* @__PURE__ */ new Map()
});
var NAME_DAYS = 7;
var NAME_LOOKUPS = 1500;
function learnNames(names, found, keep, at) {
  const kept = /* @__PURE__ */ new Map();
  for (const tag of keep) {
    const now = found.get(tag);
    const name = now ? { ...now, seen: at } : names.get(tag);
    if (name) kept.set(tag, name);
  }
  return kept;
}
function topPlayerCandidates(history, catalog, at, windowDays = WINDOW_DAYS, options = {}) {
  const tags = /* @__PURE__ */ new Set();
  for (const townHall of [void 0, ...TOWN_HALLS]) {
    const { kept } = groupBattles(inWindow(history, at, windowDays, townHall).battles, catalog, options);
    for (const group of kept) for (const { tag } of rankPlayers(group.all, townHall).slice(0, TOP_CANDIDATES)) tags.add(tag);
  }
  return [...tags];
}
function nameLookups(history, candidates, at, budget = NAME_LOOKUPS) {
  return candidates.filter((tag) => {
    const known = history.names.get(tag);
    return !known || at - known.seen >= NAME_DAYS * DAY_MS;
  }).slice(0, budget);
}
function fnv(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619) >>> 0;
  return hash;
}
function townHallLife(tag) {
  return TOWN_HALL_DAYS * DAY_MS - fnv(tag) % (TOWN_HALL_JITTER_DAYS * 24) * HOUR_MS;
}
function knownTownHall(history, tag, at) {
  const known = history.townHalls.get(tag);
  return known && known.seen + townHallLife(tag) > at ? known.th : 0;
}
function townHallLookups(history, tags, learned, at) {
  return tags.filter((tag) => !learned.has(tag) && knownTownHall(history, tag, at) === 0);
}
var entryKey = (b) => [b.attack ? 1 : 0, b.battleType, b.opponentTag, b.stars, b.destruction, b.armyShareCode ?? ""].join("|");
var topAt = (battles, from) => fnv(battles.slice(from, from + 2).map(entryKey).join("\n"));
var logTop = (battles) => topAt(battles, 0);
function newEntries(top, battles) {
  if (top === null) return battles.length;
  for (let i = 0; i <= battles.length; i++) if (topAt(battles, i) === top) return i;
  return battles.length;
}
var clampEvery = (ms) => Math.round(Math.min(MAX_EVERY_MS, Math.max(MIN_EVERY_MS, ms)) / HOUR_MS) * HOUR_MS;
function schedule(prev, found, at) {
  if (!prev || prev.top === null) return { every: MIN_EVERY_MS, overflow: false };
  const waited = Math.max(at - prev.last, 1);
  if (found >= OVERFLOW_NEW) return { every: clampEvery(waited / 2), overflow: true };
  return { every: found === 0 ? MAX_EVERY_MS : clampEvery(TARGET_NEW * waited / found), overflow: false };
}
function isDue(read, at) {
  return !read || read.last + read.every < at + RUN_EVERY_MS;
}
function legendListDue(history, at) {
  return history.legendList.length === 0 || at - history.legendListAt > LEGEND_LIST_MS - RUN_EVERY_MS / 2;
}
function refreshPanel(history, learned, at) {
  const panel = /* @__PURE__ */ new Map();
  for (const [tag, player] of history.panel) {
    const active = Math.max(history.players.get(tag)?.active ?? 0, player.since);
    if (at - active >= INACTIVE_DAYS * DAY_MS) continue;
    const th = Math.max(player.th, learned.get(tag) ?? 0, knownTownHall(history, tag, at));
    if (th === player.th) panel.set(tag, player);
    else if (TOWN_HALLS.includes(th)) panel.set(tag, { ...player, th });
  }
  return panel;
}
var DEFENDER_LOOKUPS = 3e4;
function defenderLookups(history, at, budget = DEFENDER_LOOKUPS, windowDays = WINDOW_DAYS) {
  const cutoff = at - windowDays * DAY_MS;
  const unknown = [...history.battles.values()].filter((k) => k.first > cutoff && k.defTh === 0 && TOWN_HALLS.includes(k.th));
  unknown.sort((a, b) => b.last - a.last || b.first - a.first);
  const queues = new Map(TOWN_HALLS.map((th) => [th, []]));
  for (const { th, battle } of unknown) queues.get(th).push(battle.defender);
  const picked = /* @__PURE__ */ new Set();
  const take = (queue, from) => {
    let i = from;
    while (i < queue.length && picked.has(queue[i])) i++;
    if (i < queue.length) picked.add(queue[i]);
    return i + 1;
  };
  const [highest, ...lower] = TOWN_HALLS;
  const next = lower.map(() => 0);
  while (picked.size < budget && lower.some((th, i) => next[i] < queues.get(th).length)) {
    for (let i = 0; i < lower.length && picked.size < budget; i++) next[i] = take(queues.get(lower[i]), next[i]);
  }
  const top = queues.get(highest);
  for (let i = 0; i < top.length && picked.size < budget; ) i = take(top, i);
  return [...picked];
}
function mergeRun(history, logs, at, learned = /* @__PURE__ */ new Map(), windowDays = WINDOW_DAYS) {
  const cutoff = at - windowDays * DAY_MS;
  const townHalls = /* @__PURE__ */ new Map();
  for (const [tag, known] of history.townHalls) if (knownTownHall(history, tag, at) > 0) townHalls.set(tag, known);
  for (const [tag, th] of learned) townHalls.set(tag, { th: Math.max(th, townHalls.get(tag)?.th ?? 0), seen: at });
  const townHallOf = (tag) => townHalls.get(tag)?.th ?? history.panel.get(tag)?.th ?? 0;
  const battles = /* @__PURE__ */ new Map();
  for (const [key, kept] of history.battles) if (kept.last > cutoff) battles.set(key, kept);
  for (const [key, { battle, n, th, legend }] of countBattles(logs, townHallOf)) {
    const kept = battles.get(key);
    battles.set(
      key,
      kept ? { ...kept, n: Math.max(kept.n, n), last: at, th: th || kept.th, legend: kept.legend || legend } : { battle, n, first: at, last: at, th, defTh: 0, legend }
    );
  }
  for (const [key, kept] of battles) {
    const th = kept.th || townHallOf(kept.battle.attacker);
    const defTh = kept.defTh || townHallOf(kept.battle.defender);
    if (th !== kept.th || defTh !== kept.defTh) battles.set(key, { ...kept, th, defTh });
  }
  const players = /* @__PURE__ */ new Map();
  for (const [tag, read] of history.players) if (read.last > cutoff) players.set(tag, read);
  for (const log of logs) {
    const prev = players.get(log.tag);
    const found = newEntries(prev?.top ?? null, log.battles);
    players.set(log.tag, {
      last: at,
      legend: log.legend ? at : prev?.legend ?? 0,
      th: townHallOf(log.tag),
      ...schedule(prev, found, at),
      found,
      top: logTop(log.battles),
      active: found > 0 ? at : prev?.active ?? 0
    });
  }
  return { ...history, battles, players, townHalls };
}
function inWindow(history, at, windowDays, townHall) {
  const cutoff = at - windowDays * DAY_MS;
  const battles = [];
  let from = at;
  for (const kept of history.battles.values()) {
    if (kept.first <= cutoff || (townHall === void 0 ? !kept.legend : kept.th !== townHall)) continue;
    const battle = townHall === void 0 ? kept.battle : { ...kept.battle, defTh: kept.defTh };
    for (let i = 0; i < kept.n; i++) battles.push(battle);
    from = Math.min(from, kept.first);
  }
  let players = 0;
  for (const read of history.players.values()) {
    if (townHall === void 0 ? read.legend > cutoff : read.last > cutoff && read.th === townHall) players++;
  }
  return { battles, from, players };
}
function summarizeHistory(history, catalog, at, windowDays = WINDOW_DAYS, options) {
  const { battles, from, players } = inWindow(history, at, windowDays);
  return { version: 1, ...summarizeMeta(battles, players, catalog, at, options), from, windowDays };
}
function summarizeHistoryV2(history, catalog, at, windowDays = WINDOW_DAYS, options) {
  const { battles, from, players } = inWindow(history, at, windowDays);
  return { version: 2, ...summarizeMetaV2(battles, players, catalog, at, { ...options, names: options?.names ?? history.names }), from, windowDays };
}
function summarizeTownHall(history, catalog, at, townHall, windowDays = WINDOW_DAYS, options) {
  const { battles, from, players } = inWindow(history, at, windowDays, townHall);
  return { version: 2, townHall, ...summarizeMetaV2(battles, players, catalog, at, { ...options, names: options?.names ?? history.names }, townHall), from, windowDays };
}
function townHallEntries(summaries) {
  return summaries.flatMap(
    ({ townHall, players, battles, kinds }) => townHall !== void 0 && kinds.length > 0 ? [{ townHall, players, battles }] : []
  );
}
var BATTLE_FIELDS = { 1: 8, 2: 10, 3: 11, 4: 11, 5: 11, 6: 11 };
var PLAYER_FIELDS = { 1: 2, 2: 4, 3: 4, 4: 9, 5: 9, 6: 9 };
function encodeHistory(history) {
  const lists = { reads: /* @__PURE__ */ new Map(), tags: /* @__PURE__ */ new Map(), codes: /* @__PURE__ */ new Map() };
  const index = (list, value) => {
    let i = list.get(value);
    if (i === void 0) list.set(value, i = list.size);
    return i;
  };
  const readOrNone = (time) => time > 0 ? index(lists.reads, time) : -1;
  const battles = [];
  for (const { battle: b, n, first, last, th, legend, defTh } of history.battles.values()) {
    battles.push(
      index(lists.tags, b.attacker),
      index(lists.tags, b.defender),
      b.stars,
      b.destruction,
      index(lists.codes, b.code),
      n,
      index(lists.reads, first),
      index(lists.reads, last),
      th,
      legend ? 1 : 0,
      defTh
    );
  }
  const players = [];
  for (const [tag, read] of history.players) {
    players.push(
      index(lists.tags, tag),
      index(lists.reads, read.last),
      readOrNone(read.legend),
      read.th,
      Math.round(read.every / HOUR_MS),
      read.found,
      read.top ?? -1,
      readOrNone(read.active),
      read.overflow ? 1 : 0
    );
  }
  const townHalls = [];
  for (const [tag, { th, seen }] of history.townHalls) townHalls.push(index(lists.tags, tag), th, index(lists.reads, seen));
  const panel = [];
  for (const [tag, { th, since }] of history.panel) panel.push(index(lists.tags, tag), th, index(lists.reads, since));
  const clans = [];
  for (const [tag, last] of history.clans) clans.push(index(lists.tags, tag), index(lists.reads, last));
  const legendList = history.legendList.map((tag) => index(lists.tags, tag));
  const nameList = /* @__PURE__ */ new Map();
  const names = [];
  for (const [tag, { name, trophies, league, seen }] of history.names) {
    names.push(index(lists.tags, tag), index(nameList, name), trophies ?? -1, league ?? -1, readOrNone(seen));
  }
  return {
    version: 6,
    reads: [...lists.reads.keys()],
    tags: [...lists.tags.keys()],
    codes: [...lists.codes.keys()],
    battles,
    players,
    townHalls,
    panel,
    clans,
    legendList,
    countries: history.countries,
    legendListAt: history.legendListAt,
    nameList: [...nameList.keys()],
    names
  };
}
var isNumbers = (v) => Array.isArray(v) && v.every((x) => num(x) !== void 0);
var isStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
var isTownHall = (th) => Number.isInteger(th) && th >= 0;
function decodeHistory(raw) {
  if (!isRow(raw) || ![1, 2, 3, 4, 5, 6].includes(raw.version)) return null;
  const version = raw.version;
  const battleFields = BATTLE_FIELDS[version];
  const playerFields = PLAYER_FIELDS[version];
  const { reads, tags, codes, battles, players } = raw;
  const townHalls = version === 1 ? [] : raw.townHalls;
  const [panel, clans, legendList, countries, legendListAt] = version < 4 ? [[], [], [], [], 0] : [raw.panel, raw.clans, raw.legendList, raw.countries, raw.legendListAt];
  if (!isNumbers(reads) || !isStrings(tags) || !isStrings(codes) || !isNumbers(battles) || !isNumbers(players) || !isNumbers(townHalls)) return null;
  const [nameList, names] = version < 5 ? [[], []] : [raw.nameList, raw.names];
  if (!isNumbers(panel) || !isNumbers(clans) || !isNumbers(legendList) || !isNumbers(countries) || typeof legendListAt !== "number") return null;
  const nameFields = version < 6 ? 4 : 5;
  if (!isStrings(nameList) || !isNumbers(names) || names.length % nameFields !== 0) return null;
  if (battles.length % battleFields !== 0 || players.length % playerFields !== 0 || townHalls.length % 3 !== 0) return null;
  if (panel.length % 3 !== 0 || clans.length % 2 !== 0) return null;
  const at = (list, i) => Number.isInteger(i) ? list[i] : void 0;
  const readOrNone = (i) => i === -1 ? 0 : at(reads, i);
  const history = { ...emptyHistory(), countries, legendListAt };
  for (let i = 0; i < battles.length; i += battleFields) {
    const [attacker, defender, stars, destruction, code, n, first, last, th = 0, legend = 1, defTh = 0] = battles.slice(i, i + battleFields);
    const battle = { attacker: at(tags, attacker), defender: at(tags, defender), stars, destruction, code: at(codes, code) };
    const firstAt = at(reads, first);
    const lastAt = at(reads, last);
    if (battle.attacker === void 0 || battle.defender === void 0 || battle.code === void 0) return null;
    if (firstAt === void 0 || lastAt === void 0 || !Number.isInteger(n) || n < 1) return null;
    if (!isTownHall(th) || !isTownHall(defTh) || legend !== 0 && legend !== 1) return null;
    history.battles.set(battleKey(battle), { battle, n, first: firstAt, last: lastAt, th, defTh, legend: legend === 1 });
  }
  for (let i = 0; i < players.length; i += playerFields) {
    const [tagAt, lastAt, legendAt = lastAt, th = 0, hours = 0, found = 0, top = -1, activeAt = lastAt, overflow = 0] = players.slice(i, i + playerFields);
    const tag = at(tags, tagAt);
    const last = at(reads, lastAt);
    const legend = version === 1 ? last : readOrNone(legendAt);
    const active = version < 4 ? last : readOrNone(activeAt);
    if (tag === void 0 || last === void 0 || legend === void 0 || active === void 0 || !isTownHall(th)) return null;
    if (![hours, found].every((x) => Number.isInteger(x) && x >= 0) || !Number.isInteger(top) || overflow !== 0 && overflow !== 1) return null;
    history.players.set(tag, { last, legend, th, every: hours * HOUR_MS, found, top: top === -1 ? null : top, active, overflow: overflow === 1 });
  }
  for (let i = 0; i < townHalls.length; i += 3) {
    const tag = at(tags, townHalls[i]);
    const th = townHalls[i + 1];
    const seen = at(reads, townHalls[i + 2]);
    if (tag === void 0 || seen === void 0 || !isTownHall(th) || th === 0) return null;
    history.townHalls.set(tag, { th, seen });
  }
  for (let i = 0; i < panel.length; i += 3) {
    const tag = at(tags, panel[i]);
    const th = panel[i + 1];
    const since = at(reads, panel[i + 2]);
    if (tag === void 0 || since === void 0 || !isTownHall(th) || th === 0) return null;
    history.panel.set(tag, { th, since });
  }
  for (let i = 0; i < clans.length; i += 2) {
    const tag = at(tags, clans[i]);
    const last = at(reads, clans[i + 1]);
    if (tag === void 0 || last === void 0) return null;
    history.clans.set(tag, last);
  }
  for (const i of legendList) {
    const tag = at(tags, i);
    if (tag === void 0) return null;
    history.legendList.push(tag);
  }
  for (let i = 0; i < names.length; i += nameFields) {
    const tag = at(tags, names[i]);
    const name = at(nameList, names[i + 1]);
    const [trophies, league, seenAt = -1] = names.slice(i + 2, i + nameFields);
    const seen = readOrNone(seenAt);
    if (tag === void 0 || name === void 0 || seen === void 0) return null;
    history.names.set(tag, { name, ...trophies >= 0 ? { trophies } : {}, ...league >= 0 ? { league } : {}, seen });
  }
  return history;
}
var isParts = (v) => Array.isArray(v) && v.every((p) => isRow(p) && num(p.id) !== void 0 && num(p.count) !== void 0);
function isArchetype(v) {
  if (!isRow(v) || !isNumbers(v.main) || !(v.siege === null || num(v.siege) !== void 0) || !isNumbers(v.research)) return false;
  if (![v.battles, v.share, v.threeStarRate, v.avgStars, v.avgDestruction].every((x) => num(x) !== void 0)) return false;
  const { army, spells, heroes } = v;
  if (!isRow(army) || typeof army.code !== "string" || !isParts(army.units) || !isParts(army.spells) || num(army.battles) === void 0) return false;
  if (!Array.isArray(spells) || !spells.every((s) => isRow(s) && num(s.id) !== void 0 && num(s.battles) !== void 0)) return false;
  return Array.isArray(heroes) && heroes.every(
    (h) => isRow(h) && num(h.id) !== void 0 && num(h.battles) !== void 0 && (h.pet === null || num(h.pet) !== void 0) && isNumbers(h.equipment)
  );
}
function readPublishedMeta(raw) {
  if (!isRow(raw) || raw.version !== 1) return null;
  if (![raw.fetchedAt, raw.from, raw.windowDays, raw.players, raw.battles, raw.other].every((x) => num(x) !== void 0)) return null;
  if (!Array.isArray(raw.archetypes) || !raw.archetypes.every(isArchetype)) return null;
  return raw;
}
var isNum = (v) => num(v) !== void 0;
var isList = (v, each) => Array.isArray(v) && v.every(each);
var isRate = (v) => v === null || isNum(v);
var isVs = (v, destruction) => v === void 0 || isRow(v) && isNum(v.battles) && isRate(v.threeStarRate) && isRate(v.avgStars) && (!destruction || isRate(v.avgDestruction));
var isVariation = (a) => isRow(a) && typeof a.code === "string" && isParts(a.units) && isParts(a.spells) && [a.battles, a.threeStarRate, a.avgStars].every(isNum) && isVs(a.vsSameOrHigher, false) && (a.heroes === void 0 || isList(a.heroes, isVariationHero)) && (a.cc === void 0 || isClanCastle(a.cc)) && (a.ccFilled === void 0 || isFilledClanCastle(a.ccFilled));
var isVariationHero = (h) => isRow(h) && isNum(h.id) && isNum(h.share) && (h.pet === null || isNum(h.pet)) && isNumbers(h.equipment);
var isClanCastle = (v) => isRow(v) && isParts(v.units) && isParts(v.spells) && isNum(v.share);
var isFilledClanCastle = (v) => isClanCastle(v) && isRow(v) && isNum(v.filled) && typeof v.code === "string";
var isPart = (p) => isRow(p) && [p.id, p.share, p.typical].every(isNum);
var isTopPlayer = (p) => isRow(p) && typeof p.name === "string" && typeof p.tag === "string" && [p.attacks, p.threeStarRate, p.avgStars].every(isNum) && isRow(p.army) && typeof p.army.code === "string" && isParts(p.army.units) && isParts(p.army.spells) && isList(p.army.heroes, isVariationHero) && (p.army.cc === void 0 || isClanCastle(p.army.cc)) && (p.army.ccFilled === void 0 || isFilledClanCastle(p.army.ccFilled));
function isKind(v) {
  if (!isRow(v) || typeof v.id !== "string" || !/^[\w-]+$/.test(v.id)) return false;
  if (!isNumbers(v.main) || v.main.length === 0 || !(v.siege === null || isNum(v.siege)) || !isNumbers(v.research)) return false;
  if (![v.battles, v.share, v.threeStarRate, v.avgStars, v.avgDestruction].every(isNum) || !isVs(v.vsSameOrHigher, true)) return false;
  if (v.topPlayers !== void 0 && !isList(v.topPlayers, isTopPlayer)) return false;
  if (v.cc !== void 0 && !isList(v.cc, isPart)) return false;
  if (v.ccEmpty !== void 0 && !isNum(v.ccEmpty)) return false;
  if (v.ccWhenFilled !== void 0 && !isList(v.ccWhenFilled, isPart)) return false;
  return isList(v.variations, isVariation) && isList(v.parts, isPart) && isList(
    v.heroes,
    (h) => isRow(h) && isNum(h.id) && isNum(h.share) && isList(h.pets, (p) => isRow(p) && isNum(p.id) && isNum(p.share)) && isList(h.equipment, (e) => isRow(e) && isNumbers(e.ids) && isNum(e.share))
  );
}
var isTownHallEntry = (v) => isRow(v) && Number.isInteger(v.townHall) && v.townHall > 0 && isNum(v.players) && isNum(v.battles);
function readPublishedMetaV2(raw, townHall) {
  if (!isRow(raw) || raw.version !== 2 || raw.townHall !== townHall) return null;
  if (![raw.fetchedAt, raw.from, raw.windowDays, raw.players, raw.battles, raw.other].every(isNum)) return null;
  if (!isList(raw.kinds, isKind)) return null;
  if (raw.townHalls !== void 0 && !isList(raw.townHalls, isTownHallEntry)) return null;
  if (raw.opponents !== void 0 && !(isRow(raw.opponents) && OPPONENT_KEYS.every((key) => isNum(raw.opponents[key])))) return null;
  if (raw.incomplete !== void 0 && !isNum(raw.incomplete)) return null;
  return raw;
}
function wilson(rate, n) {
  if (n <= 0) return { low: 0, high: 1 };
  const z2 = 1.96 * 1.96;
  const center = (rate + z2 / (2 * n)) / (1 + z2 / n);
  const half = Math.sqrt(rate * (1 - rate) / n + z2 / (4 * n * n)) * (1.96 / (1 + z2 / n));
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

// src/core/meta-sample.ts
var REVISIT_MS = INACTIVE_DAYS * 864e5;
var WALK = {
  townHalls: TOWN_HALLS,
  perTownHall: TOWN_HALL_PLAYERS,
  maxClans: 600,
  pages: 3,
  clansPerSearch: 10,
  minMembers: 20
};
function clanTags(body) {
  const items = isRow(body) && Array.isArray(body.items) ? body.items : [];
  return items.flatMap((c) => isRow(c) && typeof c.tag === "string" ? [c.tag] : []);
}
function nextCursor(body) {
  const cursors = isRow(body) && isRow(body.paging) && isRow(body.paging.cursors) ? body.paging.cursors : null;
  return cursors && typeof cursors.after === "string" && cursors.after !== "" ? cursors.after : null;
}
function memberTownHalls(body) {
  const items = isRow(body) && Array.isArray(body.items) ? body.items : [];
  return items.flatMap(
    (m) => isRow(m) && typeof m.tag === "string" && Number.isInteger(m.townHallLevel) ? [{ tag: m.tag, th: m.townHallLevel }] : []
  );
}
function playerTownHall(body) {
  return isRow(body) && Number.isInteger(body.townHallLevel) && body.townHallLevel > 0 ? body.townHallLevel : 0;
}
var TownHallWalk = class {
  /**
   * @param panel the players kept, by tag, with their Town Halls
   * @param known clans read before, with the last read that did
   */
  constructor(countries, options = WALK, panel = /* @__PURE__ */ new Map(), known = /* @__PURE__ */ new Map()) {
    this.countries = countries;
    this.options = options;
    this.panel = panel;
    this.known = known;
    for (const th of panel.values()) this.counts.set(th, this.count(th) + 1);
  }
  countries;
  options;
  panel;
  known;
  /** The players found to add to the panel, with their Town Halls, in the order found. */
  players = /* @__PURE__ */ new Map();
  /** Every member of a Town Hall summed up whose list was read, found or not, with their Town Hall. */
  learned = /* @__PURE__ */ new Map();
  /** Clans whose members were read. */
  clansRead = [];
  counts = /* @__PURE__ */ new Map();
  /** Each country's cursor to its next page; null when it has no more. */
  cursors = /* @__PURE__ */ new Map();
  /** Clans found since the last `clans()`, by country. */
  found = /* @__PURE__ */ new Map();
  /** Clans handed out to read. */
  queued = /* @__PURE__ */ new Set();
  page = 0;
  /** Players of a Town Hall in the panel and found. */
  count(th) {
    return this.counts.get(th) ?? 0;
  }
  /** Every Town Hall has its players. */
  done() {
    return this.options.townHalls.every((th) => this.count(th) >= this.options.perTownHall);
  }
  /** The clans read before to read again, last read longest ago first, none read in the last week; none once done. */
  revisits(at) {
    if (this.done()) return [];
    const due = [...this.known].filter(([tag, last]) => at - last >= REVISIT_MS && !this.queued.has(tag)).sort((a, b) => a[1] - b[1]);
    const clans = due.slice(0, Math.max(0, this.options.maxClans - this.queued.size)).map(([tag]) => tag);
    for (const tag of clans) this.queued.add(tag);
    return clans;
  }
  /**
   * The searches for the next page of clans: one per country that has more; none once every Town Hall
   * has its players, every page is searched or `maxClans` clans are handed out.
   */
  searches() {
    const { pages, maxClans, minMembers, clansPerSearch } = this.options;
    if (this.done() || this.page >= pages || this.queued.size >= maxClans) return [];
    this.page++;
    return this.countries.flatMap((country) => {
      const after = this.cursors.get(country);
      if (after === null) return [];
      const page = after === void 0 ? "" : `&after=${encodeURIComponent(after)}`;
      return [{ country, path: `/clans?locationId=${country}&minMembers=${minMembers}&limit=${clansPerSearch}${page}` }];
    });
  }
  /** Takes a search's answer; a failed one (null) ends that country's pages. */
  searched(country, body) {
    this.found.set(country, clanTags(body));
    this.cursors.set(country, body === null ? null : nextCursor(body));
  }
  /**
   * The clans to read from the searches since the last call, in turns by country (every country's
   * first, then every second, …), each clan once in the walk and none read before (see revisits), up
   * to `maxClans` handed out in all.
   */
  clans() {
    const byCountry = this.countries.map((country) => (this.found.get(country) ?? []).filter((tag) => !this.queued.has(tag) && !this.known.has(tag)));
    this.found.clear();
    const clans = samplePlayers([], byCountry, this.options.maxClans - this.queued.size);
    for (const tag of clans) this.queued.add(tag);
    return clans;
  }
  /** Takes a clan's member list (null when it couldn't be read): its members of a Town Hall still short of players, not in the panel, are found. */
  members(clan, body) {
    this.clansRead.push(clan);
    for (const { tag, th } of memberTownHalls(body)) {
      if (!this.options.townHalls.includes(th)) continue;
      this.learned.set(tag, th);
      if (this.panel.has(tag) || this.players.has(tag) || this.count(th) >= this.options.perTownHall) continue;
      this.players.set(tag, th);
      this.counts.set(th, this.count(th) + 1);
    }
  }
};

// meta-job/src/job.ts
var PROXY = "https://cocproxy.royaleapi.dev/v1";
var PROXY_IP = "45.79.218.79";
var REQUESTS_AT_ONCE = 8;
var TRIES = 5;
var REQUEST_TIMEOUT_MS = 3e4;
var BUDGET_MS = 50 * 6e4;
var Fatal = class extends Error {
};
var seconds = (since) => `${Math.round((Date.now() - since) / 1e3)} s`;
var kb = (data) => `${Math.round(data.length / 1024)} KB`;
function option(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return void 0;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Fatal(`${name} needs a value.`);
  return value;
}
var failures = /* @__PURE__ */ new Map();
var requests = 0;
var heard = /* @__PURE__ */ new Map();
function hear(body) {
  for (const [tag, name] of playerNames(body)) heard.set(tag, name);
  return body;
}
async function getFromApi(path, key, deadline) {
  requests++;
  for (let attempt = 1; ; attempt++) {
    let reason;
    let retry = true;
    let wait = 1e3 * 2 ** attempt;
    try {
      const response = await fetch(`${PROXY}${path}`, {
        headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });
      if (response.ok) return await response.json();
      if (response.status === 403) throw new Fatal(`The API refused the key (403). Check COC_API_KEY and that the key allows the IP ${PROXY_IP}.`);
      reason = String(response.status);
      retry = response.status === 429 || response.status >= 500;
      const retryAfter = Number(response.headers.get("retry-after"));
      if (retryAfter > 0) wait = Math.max(wait, retryAfter * 1e3);
    } catch (error) {
      if (error instanceof Fatal) throw error;
      reason = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "no answer";
    }
    if (!retry || attempt >= TRIES || Date.now() + wait > deadline) {
      failures.set(reason, (failures.get(reason) ?? 0) + 1);
      return null;
    }
    await sleep(wait + Math.random() * 500);
  }
}
function getFromFixture(api) {
  return async (path) => {
    requests++;
    if (path in api) return api[path];
    failures.set("404", (failures.get("404") ?? 0) + 1);
    return null;
  };
}
async function inTurns(count, deadline, task, stop = () => false) {
  let next = 0;
  const worker = async () => {
    while (next < count && Date.now() < deadline && !stop()) await task(next++);
  };
  await Promise.all(Array.from({ length: Math.min(REQUESTS_AT_ONCE, count) }, worker));
}
var FORGET_CLANS_MS = 60 * 864e5;
async function readLegendList(get, history, at, started, deadline) {
  if (!legendListDue(history, at)) {
    console.log(`${history.legendList.length} Legend League I players as listed ${Math.round((at - history.legendListAt) / 36e5)} h ago.`);
    return { legendList: history.legendList, countries: history.countries, legendListAt: history.legendListAt };
  }
  const top = leaderboardTags(hear(await get(`/locations/global/rankings/players?limit=${GLOBAL_PLAYERS}`)));
  if (top.length === 0) {
    if (history.legendList.length === 0) throw new Fatal("The global leaderboard could not be read.");
    console.log("The global leaderboard could not be read; Legend League I as listed before.");
    return { legendList: history.legendList, countries: history.countries, legendListAt: history.legendListAt };
  }
  const countries = countryIds(await get("/locations?limit=400"));
  const byCountry = countries.map(() => []);
  await inTurns(countries.length, deadline, async (i) => {
    byCountry[i] = leaderboardTags(hear(await get(`/locations/${countries[i]}/rankings/players?limit=200`)), LEGEND_LEAGUE_I);
  });
  const legendList = samplePlayers(top, byCountry, SAMPLE_PLAYERS);
  console.log(`${legendList.length} Legend League I players: the global top ${top.length} and ${countries.length} countries' (${seconds(started)}).`);
  return { legendList, countries: countries.length > 0 ? countries : history.countries, legendListAt: at };
}
async function readLogs(get, kept, at, started, deadline, walkOptions) {
  const list = await readLegendList(get, kept, at, started, deadline);
  const legend = list.legendList;
  const before = refreshPanel(kept, /* @__PURE__ */ new Map(), at);
  const walk = new TownHallWalk(list.countries, walkOptions, new Map([...before].map(([tag, p]) => [tag, p.th])), kept.clans);
  const readMembers = async (clans2) => {
    await inTurns(
      clans2.length,
      deadline,
      async (i) => walk.members(clans2[i], hear(await get(`/clans/${encodeURIComponent(clans2[i])}/members?limit=50`))),
      () => walk.done()
    );
  };
  await readMembers(walk.revisits(at));
  for (let searches = walk.searches(); searches.length > 0 && Date.now() < deadline; searches = walk.searches()) {
    await inTurns(searches.length, deadline, async (i) => walk.searched(searches[i].country, await get(searches[i].path)));
    await readMembers(walk.clans());
  }
  const clans = new Map([...kept.clans].filter(([, last]) => at - last < FORGET_CLANS_MS));
  for (const clan of walk.clansRead) clans.set(clan, at);
  const added = new Map(before);
  for (const [tag, th] of walk.players) added.set(tag, { th, since: at });
  console.log(
    `Panel: kept ${before.size} of ${kept.panel.size}, added ${walk.players.size} from ${walk.clansRead.length} clans; ${walkOptions.townHalls.map((th) => `TH${th} ${walk.count(th)}`).join(", ")} (${seconds(started)}).`
  );
  const learned = new Map(walk.learned);
  const lookups = townHallLookups(kept, [.../* @__PURE__ */ new Set([...legend, ...added.keys()])], learned, at);
  await inTurns(lookups.length, deadline, async (i) => {
    const th = playerTownHall(hear(await get(`/players/${encodeURIComponent(lookups[i])}`)));
    if (th > 0) learned.set(lookups[i], th);
  });
  const panel = refreshPanel({ ...kept, panel: added }, learned, at);
  console.log(`Looked up ${lookups.length} players' Town Halls, found ${lookups.filter((tag) => learned.has(tag)).length} (${seconds(started)}).`);
  const isLegend = new Set(legend);
  const players = [.../* @__PURE__ */ new Set([...legend, ...panel.keys()])];
  const tags = players.filter((tag) => isDue(kept.players.get(tag), at));
  const logs = tags.map(() => null);
  await inTurns(tags.length, deadline, async (i) => {
    const battles = readBattleLog(await get(`/players/${encodeURIComponent(tags[i])}/battlelog`));
    if (battles) logs[i] = { tag: tags[i], battles, legend: isLegend.has(tags[i]) };
  });
  const read = logs.flatMap((l) => l ?? []);
  const failed = [...failures].map(([reason, n]) => `${n} \xD7 ${reason}`).join(", ");
  console.log(
    `Read ${read.length} of ${tags.length} battle logs due (of ${players.length} players) in ${requests} requests so far (${seconds(started)}).${failed ? ` Failed requests: ${failed}.` : ""}`
  );
  return { logs: read, learned, history: { ...kept, ...list, panel, clans } };
}
async function readNames(get, kept, read, catalog, at, started, deadline) {
  const candidates = topPlayerCandidates(read, catalog, at);
  const keep = /* @__PURE__ */ new Set([...read.players.keys(), ...candidates]);
  const lookups = nameLookups({ names: learnNames(kept.names, heard, keep, at) }, candidates, at);
  await inTurns(lookups.length, deadline, async (i) => {
    hear(await get(`/players/${encodeURIComponent(lookups[i])}`));
  });
  const names = learnNames(kept.names, heard, keep, at);
  const named = candidates.filter((tag) => names.has(tag)).length;
  console.log(
    `Looked up ${lookups.length} top players' names (at most ${NAME_LOOKUPS}); ${named} of ${candidates.length} candidates named (${seconds(started)}).`
  );
  return { ...read, names };
}
async function readDefenders(get, history, at, started, deadline, budget) {
  const tags = defenderLookups(history, at, budget);
  const found = /* @__PURE__ */ new Map();
  await inTurns(tags.length, deadline, async (i) => {
    const th = playerTownHall(await get(`/players/${encodeURIComponent(tags[i])}`));
    if (th > 0) found.set(tags[i], th);
  });
  const merged = mergeRun(history, [], at, found);
  let known = 0;
  let all = 0;
  for (const kept of merged.battles.values()) {
    if (kept.th === 0) continue;
    all++;
    if (kept.defTh > 0) known++;
  }
  console.log(
    `Looked up ${tags.length} defenders' Town Halls (at most ${budget}), found ${found.size}; ${all > 0 ? Math.round(known / all * 100) : 0}% of ${all} Town Hall attacks kept have a known defender (${seconds(started)}).`
  );
  return merged;
}
async function loadHistory(path) {
  let raw;
  try {
    raw = await readFile(path);
  } catch {
    console.log("No battles kept from earlier runs; starting over.");
    return emptyHistory();
  }
  let history = null;
  try {
    history = decodeHistory(JSON.parse(gunzipSync(raw).toString("utf8")));
  } catch {
  }
  if (!history) console.log("The kept battles were unreadable; starting over.");
  return history ?? emptyHistory();
}
async function writeFileIn(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}
function published(summary, readBack, name) {
  const json = `${JSON.stringify(summary)}
`;
  if (readBack(JSON.parse(json)) === null) throw new Fatal(`${name} would not pass the app's check; nothing published.`);
  return json;
}
async function main() {
  const started = Date.now();
  const deadline = started + BUDGET_MS;
  const statePath = option("--state") ?? "state/battles.json.gz";
  const outPath = option("--out") ?? "meta.json";
  const outV2Path = option("--out-v2") ?? join(dirname(outPath), "meta-v2.json");
  const fixturePath = option("--dry-run");
  let catalogRaw;
  let get;
  let at = started;
  let walkOptions = WALK;
  let defenderBudget = DEFENDER_LOOKUPS;
  if (fixturePath) {
    const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
    if (!isRow(fixture) || !isRow(fixture.api)) throw new Fatal('The fixture needs "catalog" (game data) and "api" (answers by request path).');
    catalogRaw = fixture.catalog;
    get = getFromFixture(fixture.api);
    if (typeof fixture.at === "number") at = fixture.at;
    const atOption = option("--at");
    if (atOption !== void 0) at = Number(atOption);
    if (isRow(fixture.walk)) walkOptions = { ...WALK, ...fixture.walk };
    if (typeof fixture.defenderLookups === "number") defenderBudget = fixture.defenderLookups;
    console.log(`Dry run: answers from ${fixturePath}.`);
  } else {
    const key = process.env.COC_API_KEY?.trim();
    if (!key) throw new Fatal("COC_API_KEY is not set.");
    const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(6e4) });
    if (!response.ok) throw new Fatal(`The game data could not be downloaded (${response.status}).`);
    catalogRaw = await response.json();
    get = (path) => getFromApi(path, key, deadline);
  }
  const catalog = indexCatalog(catalogRaw, at);
  const kept = await loadHistory(statePath);
  const run = await readLogs(get, kept, at, started, deadline, walkOptions);
  const merged = mergeRun(run.history, run.logs, at, run.learned);
  const overflows = run.logs.filter((log) => merged.players.get(log.tag)?.overflow).length;
  console.log(`${overflows} battle logs read found ${OVERFLOW_NEW} or more new battles and may have missed some; they are read again sooner.`);
  const read = await readDefenders(get, merged, at, started, deadline, defenderBudget);
  const history = await readNames(get, kept, read, catalog, at, started, deadline);
  const meta = summarizeHistory(history, catalog, at);
  if (meta.battles === 0) throw new Fatal("The battles kept have no Legend League attacks; nothing published.");
  const byTownHall = TOWN_HALLS.map((th) => summarizeTownHall(history, catalog, at, th));
  const metaV2 = { ...summarizeHistoryV2(history, catalog, at), townHalls: townHallEntries(byTownHall) };
  const json = published(meta, readPublishedMeta, "meta.json");
  const jsonV2 = published(metaV2, (raw) => readPublishedMetaV2(raw), "meta-v2.json");
  const townHallFiles = byTownHall.map((summary) => {
    const th = summary.townHall;
    const name = `meta-v2-th${th}.json`;
    return { th, summary, name, path: join(dirname(outV2Path), name), json: published(summary, (raw) => readPublishedMetaV2(raw, th), name) };
  });
  const state = gzipSync(JSON.stringify(encodeHistory(history)));
  await writeFileIn(statePath, state);
  await writeFileIn(outPath, json);
  await writeFileIn(outV2Path, jsonV2);
  for (const file of townHallFiles) await writeFileIn(file.path, file.json);
  for (const { th, summary, name, json: thJson } of townHallFiles) {
    console.log(`Town Hall ${th}: ${summary.battles} attacks by ${summary.players} players in ${summary.kinds.length} kinds of army (${name} ${kb(thJson)}).`);
  }
  console.log(
    `Kept ${history.battles.size} battles and ${history.townHalls.size} players' Town Halls (${kb(state)}) after ${requests} requests. Published ${meta.battles} Legend League I battles by and against ${meta.players} players in ${meta.archetypes.length} kinds of army (meta.json ${kb(json)}, meta-v2.json ${kb(jsonV2)}, ${seconds(started)}).`
  );
}
main().catch((error) => {
  console.error(error instanceof Fatal ? error.message : error);
  process.exitCode = 1;
});

// meta-job/src/job.ts
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { gunzipSync, gzipSync } from "node:zlib";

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
  if (!isRow(raw)) throw new Error("Game data is not a JSON object.");
  const items = /* @__PURE__ */ new Map();
  const townHallUnlocks = /* @__PURE__ */ new Map();
  const crafted = [];
  for (const [key, category, rowCostsNextStep, requirement] of SOURCE_KEYS) {
    for (const src of rowsOf(raw[key])) {
      const id = num(src._id);
      if (id === void 0 || typeof src.name !== "string") continue;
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
          ...requirement && requiredLevel ? { requires: { id: requirement[1], level: requiredLevel } } : {},
          ...ore ? { ore: { shiny: num(ore.shiny_ore) ?? 0, glowy: num(ore.glowy_ore) ?? 0, starry: num(ore.starry_ore) ?? 0 } } : {},
          ...isRow(lv.supercharge) ? { supercharge: readSupercharge(lv.supercharge) } : {}
        });
        if (id === TOWN_HALL_ID) {
          townHallUnlocks.set(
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
        village: typeof src.village === "string" ? src.village : "home",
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
  if (!items.has(TOWN_HALL_ID)) throw new Error("Game data has no Town Hall entry; the format may have changed.");
  return { items, townHallUnlocks, crafted, fetchedAt };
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
var COUNTED_TYPES = { legend: true, homeVillage: true };
var MAIN_SHARE = 0.25;
var MAX_MAIN = 3;
var HERO_SLOTS = 4;
var PART_SHARE = 0.05;
var VARIATIONS = 5;
var LOADOUTS = 2;
var battleKey = (b) => [b.attacker, b.defender, b.stars, b.destruction, b.code].join("|");
function countBattles(logs) {
  const most = /* @__PURE__ */ new Map();
  for (const log of logs) {
    const here = /* @__PURE__ */ new Map();
    for (const b of log.battles) {
      if (COUNTED_TYPES[b.battleType] !== true || !b.armyShareCode) continue;
      const battle = {
        attacker: b.attack ? log.tag : b.opponentTag,
        defender: b.attack ? b.opponentTag : log.tag,
        stars: b.stars,
        destruction: b.destruction,
        code: b.armyShareCode
      };
      const key = battleKey(battle);
      const seen = here.get(key);
      if (seen) seen.n++;
      else here.set(key, { battle, n: 1 });
    }
    for (const [key, entry] of here) {
      if ((most.get(key)?.n ?? 0) < entry.n) most.set(key, entry);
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
  const total = [...space.values()].reduce((a, b) => a + b, 0);
  if (total === 0) return null;
  const main2 = [...space].sort((a, b) => b[1] - a[1] || a[0] - b[0]).filter(([, s], i) => i === 0 || s >= total * MAIN_SHARE).slice(0, MAX_MAIN).map(([id]) => id);
  return { battle, army, main: main2, siege, space, armyKey: `${partsKey(army.units)}|${partsKey(army.spells)}` };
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
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}
function summarizeKind(group, total, catalog) {
  const all = group.all;
  const n = all.length;
  const share = (part, whole) => round(part / whole, SHARE_PLACES);
  const variations = byCount(all, (c) => c.armyKey).slice(0, VARIATIONS).map((same) => ({
    code: mostCommon(same, (c) => c.battle.code).battle.code,
    units: same[0].army.units,
    spells: same[0].army.spells,
    battles: same.length,
    ...results(same)
  }));
  const brought = /* @__PURE__ */ new Map();
  const add = (parts2, spell) => {
    const here = /* @__PURE__ */ new Map();
    for (const { id, count } of parts2) here.set(id, (here.get(id) ?? 0) + count);
    for (const [id, count] of here) {
      const entry = brought.get(id) ?? { spell, counts: [] };
      entry.counts.push(count);
      brought.set(id, entry);
    }
  };
  for (const c of all) {
    const clanSiege = c.siege !== null && !c.army.units.some((u) => u.id === c.siege) ? c.army.clanUnits.filter((u) => u.id === c.siege) : [];
    add([...c.army.units, ...clanSiege], false);
    add(c.army.spells, true);
  }
  const parts = [...brought].filter(([, p]) => p.counts.length >= n * PART_SHARE).sort(([idA, a], [idB, b]) => Number(a.spell) - Number(b.spell) || b.counts.length - a.counts.length || idA - idB).map(([id, p]) => ({ id, share: share(p.counts.length, n), typical: median(p.counts) }));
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
  return {
    id: kindId(group.main, group.siege),
    main: group.main,
    siege: group.siege,
    battles: n,
    share: share(n, total),
    ...results(all),
    avgDestruction: round(all.reduce((a, c) => a + c.battle.destruction, 0) / n, 2),
    variations,
    parts,
    heroes,
    research: regulars(armyUsage(all.map((c) => ({ attack: true, armyShareCode: c.battle.code })), catalog))
  };
}
function groupBattles(battles, catalog, { minBattles = 15, minShare = 0.01 }) {
  const classified = battles.flatMap((b) => classify(b, catalog) ?? []);
  const total = classified.length;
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
  return { total, other, kept };
}
var mostUsedFirst = (a, b) => b.battles - a.battles || b.threeStarRate - a.threeStarRate;
function summarizeMeta(battles, players, catalog, fetchedAt, options = {}) {
  const { total, other, kept } = groupBattles(battles, catalog, options);
  const archetypes = kept.map((g) => summarize(g, total, catalog)).sort(mostUsedFirst);
  return { fetchedAt, players, battles: total, other, archetypes };
}
function summarizeMetaV2(battles, players, catalog, fetchedAt, options = {}) {
  const { total, other, kept } = groupBattles(battles, catalog, options);
  const kinds = kept.map((g) => summarizeKind(g, total, catalog)).sort(mostUsedFirst);
  return { fetchedAt, players, battles: total, other, kinds };
}
var emptyHistory = () => ({ battles: /* @__PURE__ */ new Map(), players: /* @__PURE__ */ new Map() });
function mergeRun(history, logs, at, windowDays = WINDOW_DAYS) {
  const cutoff = at - windowDays * DAY_MS;
  const battles = /* @__PURE__ */ new Map();
  for (const [key, kept] of history.battles) if (kept.last > cutoff) battles.set(key, kept);
  for (const [key, { battle, n }] of countBattles(logs)) {
    const kept = battles.get(key);
    battles.set(key, kept ? { ...kept, n: Math.max(kept.n, n), last: at } : { battle, n, first: at, last: at });
  }
  const players = /* @__PURE__ */ new Map();
  for (const [tag, last] of history.players) if (last > cutoff) players.set(tag, last);
  for (const log of logs) players.set(log.tag, at);
  return { battles, players };
}
function inWindow(history, at, windowDays) {
  const cutoff = at - windowDays * DAY_MS;
  const battles = [];
  let from = at;
  for (const kept of history.battles.values()) {
    if (kept.first <= cutoff) continue;
    for (let i = 0; i < kept.n; i++) battles.push(kept.battle);
    from = Math.min(from, kept.first);
  }
  let players = 0;
  for (const last of history.players.values()) if (last > cutoff) players++;
  return { battles, from, players };
}
function summarizeHistory(history, catalog, at, windowDays = WINDOW_DAYS, options) {
  const { battles, from, players } = inWindow(history, at, windowDays);
  return { version: 1, ...summarizeMeta(battles, players, catalog, at, options), from, windowDays };
}
function summarizeHistoryV2(history, catalog, at, windowDays = WINDOW_DAYS, options) {
  const { battles, from, players } = inWindow(history, at, windowDays);
  return { version: 2, ...summarizeMetaV2(battles, players, catalog, at, options), from, windowDays };
}
var BATTLE_FIELDS = 8;
function encodeHistory(history) {
  const lists = { reads: /* @__PURE__ */ new Map(), tags: /* @__PURE__ */ new Map(), codes: /* @__PURE__ */ new Map() };
  const index = (list, value) => {
    let i = list.get(value);
    if (i === void 0) list.set(value, i = list.size);
    return i;
  };
  const battles = [];
  for (const { battle: b, n, first, last } of history.battles.values()) {
    battles.push(
      index(lists.tags, b.attacker),
      index(lists.tags, b.defender),
      b.stars,
      b.destruction,
      index(lists.codes, b.code),
      n,
      index(lists.reads, first),
      index(lists.reads, last)
    );
  }
  const players = [];
  for (const [tag, last] of history.players) players.push(index(lists.tags, tag), index(lists.reads, last));
  return { version: 1, reads: [...lists.reads.keys()], tags: [...lists.tags.keys()], codes: [...lists.codes.keys()], battles, players };
}
var isNumbers = (v) => Array.isArray(v) && v.every((x) => num(x) !== void 0);
var isStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
function decodeHistory(raw) {
  if (!isRow(raw) || raw.version !== 1) return null;
  const { reads, tags, codes, battles, players } = raw;
  if (!isNumbers(reads) || !isStrings(tags) || !isStrings(codes) || !isNumbers(battles) || !isNumbers(players)) return null;
  if (battles.length % BATTLE_FIELDS !== 0 || players.length % 2 !== 0) return null;
  const at = (list, i) => Number.isInteger(i) ? list[i] : void 0;
  const history = emptyHistory();
  for (let i = 0; i < battles.length; i += BATTLE_FIELDS) {
    const [attacker, defender, stars, destruction, code, n, first, last] = battles.slice(i, i + BATTLE_FIELDS);
    const battle = { attacker: at(tags, attacker), defender: at(tags, defender), stars, destruction, code: at(codes, code) };
    const firstAt = at(reads, first);
    const lastAt = at(reads, last);
    if (battle.attacker === void 0 || battle.defender === void 0 || battle.code === void 0) return null;
    if (firstAt === void 0 || lastAt === void 0 || !Number.isInteger(n) || n < 1) return null;
    history.battles.set(battleKey(battle), { battle, n, first: firstAt, last: lastAt });
  }
  for (let i = 0; i < players.length; i += 2) {
    const tag = at(tags, players[i]);
    const last = at(reads, players[i + 1]);
    if (tag === void 0 || last === void 0) return null;
    history.players.set(tag, last);
  }
  return history;
}

// meta-job/src/job.ts
var PROXY = "https://cocproxy.royaleapi.dev/v1";
var PROXY_IP = "45.79.218.79";
var REQUESTS_AT_ONCE = 8;
var TRIES = 5;
var REQUEST_TIMEOUT_MS = 3e4;
var BUDGET_MS = 40 * 6e4;
var Fatal = class extends Error {
};
var seconds = (since) => `${Math.round((Date.now() - since) / 1e3)} s`;
function option(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return void 0;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) throw new Fatal(`${name} needs a value.`);
  return value;
}
var failures = /* @__PURE__ */ new Map();
async function get(path, key, deadline) {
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
async function inTurns(count, deadline, task) {
  let next = 0;
  const worker = async () => {
    while (next < count && Date.now() < deadline) await task(next++);
  };
  await Promise.all(Array.from({ length: Math.min(REQUESTS_AT_ONCE, count) }, worker));
}
async function readLogs(key, started) {
  const deadline = started + BUDGET_MS;
  const top = leaderboardTags(await get(`/locations/global/rankings/players?limit=${GLOBAL_PLAYERS}`, key, deadline));
  if (top.length === 0) throw new Fatal("The global leaderboard could not be read.");
  const countries = countryIds(await get("/locations?limit=400", key, deadline));
  const byCountry = countries.map(() => []);
  await inTurns(countries.length, deadline, async (i) => {
    byCountry[i] = leaderboardTags(await get(`/locations/${countries[i]}/rankings/players?limit=200`, key, deadline), LEGEND_LEAGUE_I);
  });
  const tags = samplePlayers(top, byCountry, SAMPLE_PLAYERS);
  console.log(`${tags.length} players: the global top ${top.length} and ${countries.length} countries' Legend League I (${seconds(started)}).`);
  const logs = tags.map(() => null);
  await inTurns(tags.length, deadline, async (i) => {
    const battles = readBattleLog(await get(`/players/${encodeURIComponent(tags[i])}/battlelog`, key, deadline));
    if (battles) logs[i] = { tag: tags[i], battles };
  });
  const read = logs.flatMap((l) => l ?? []);
  const failed = [...failures].map(([reason, n]) => `${n} \xD7 ${reason}`).join(", ");
  console.log(`Read ${read.length} of ${tags.length} battle logs (${seconds(started)}).${failed ? ` Failed requests: ${failed}.` : ""}`);
  return read;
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
async function main() {
  const started = Date.now();
  const statePath = option("--state") ?? "state/battles.json.gz";
  const outPath = option("--out") ?? "meta.json";
  const outV2Path = option("--out-v2") ?? join(dirname(outPath), "meta-v2.json");
  const fixturePath = option("--dry-run");
  let catalogRaw;
  let logs;
  let at = started;
  if (fixturePath) {
    const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
    if (!isRow(fixture) || !Array.isArray(fixture.logs)) throw new Fatal('The fixture needs "catalog" (game data) and "logs" (battle logs).');
    catalogRaw = fixture.catalog;
    logs = fixture.logs;
    if (typeof fixture.at === "number") at = fixture.at;
    console.log(`Dry run: ${logs.length} battle logs from ${fixturePath}.`);
  } else {
    const key = process.env.COC_API_KEY?.trim();
    if (!key) throw new Fatal("COC_API_KEY is not set.");
    const response = await fetch(CATALOG_URL, { signal: AbortSignal.timeout(6e4) });
    if (!response.ok) throw new Fatal(`The game data could not be downloaded (${response.status}).`);
    catalogRaw = await response.json();
    logs = await readLogs(key, started);
  }
  const catalog = indexCatalog(catalogRaw, at);
  if (logs.length === 0) throw new Fatal("No battle log could be read.");
  const history = mergeRun(await loadHistory(statePath), logs, at);
  const meta = summarizeHistory(history, catalog, at);
  if (meta.battles === 0) throw new Fatal("The battles kept have no Legend League attacks; nothing published.");
  const metaV2 = summarizeHistoryV2(history, catalog, at);
  const state = gzipSync(JSON.stringify(encodeHistory(history)));
  await writeFileIn(statePath, state);
  const json = `${JSON.stringify(meta)}
`;
  const jsonV2 = `${JSON.stringify(metaV2)}
`;
  await writeFileIn(outPath, json);
  await writeFileIn(outV2Path, jsonV2);
  console.log(
    `Kept ${history.battles.size} battles (${Math.round(state.length / 1024)} KB). Published ${meta.battles} battles by and against ${meta.players} players in ${meta.archetypes.length} kinds of army (meta.json ${Math.round(json.length / 1024)} KB, meta-v2.json ${Math.round(jsonV2.length / 1024)} KB, ${seconds(started)}).`
  );
}
main().catch((error) => {
  console.error(error instanceof Fatal ? error.message : error);
  process.exitCode = 1;
});

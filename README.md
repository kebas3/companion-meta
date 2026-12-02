# companion-meta

The meta armies for the Companion app: which armies Legend League I players, and players of each Town Hall from 12 to 19, attack with, summed up from their battle logs and published as [`meta-v2.json`](meta-v2.json) (Legend League I) and `meta-v2-th12.json` … `meta-v2-th19.json` (one per Town Hall), which the app and its website download, and [`meta.json`](meta.json), Legend League I's summary in the old format for app versions not yet updated. Nothing else is served from here.

## What it does

A GitHub Actions workflow ([`.github/workflows/meta.yml`](.github/workflows/meta.yml)) runs twice a day (at 00:17 and 12:17 UTC, or by hand from the Actions tab):

1. Lists Legend League I players once a day: the global top 200 (the most the API lists) and the Legend League I players on every country's leaderboard (each country lists up to 200), each player once. That is every Legend League I player the API shows, about 7,500. The run in between uses the same list.
2. Keeps a panel of about 2,000 players of each Town Hall from 12 to 19, from run to run. Players with no new battle for 7 days leave it, and players whose Town Hall goes up move with it. Only a Town Hall short of players is topped up: first from the member lists of clans read a week or more before, longest ago first, then from new clans: it searches every country's clans with at least 20 members (10 a page, up to 3 pages each) and reads their member lists in turns by country (every country's first clan, then every second, …), at most 600 clans a run.
3. Learns each player's Town Hall: from the member lists, and else from their profile. A Town Hall only goes up, so it is trusted for 20 to 30 days (spread by player, so the lookups spread over the days), and a member list or profile showing a higher one updates it.
4. Reads each player's battle log when it is due: their last 40 attacks and defences, with the army each attacker brought. The API keeps no more than that, so each log is read again when the player's pace (new battles since the read before) should bring about 27 new ones, between 12 and 72 hours later; a new player's at once and again 12 hours later. A read finding 35 or more new battles may have missed some: the next comes after half the time, and the run logs how many such reads it made.
5. Adds the battles to those kept from earlier runs (`state/battles.json.gz`, kept in the Actions cache, never committed), with the attacker's and the defender's Town Hall when the job knows them. A battle is counted once however many logs or runs see it, and counts for 7 days after a run first saw it. If the cache is lost, collecting simply starts over.
6. Learns the defenders' Town Halls for Town Hall attacks: from the Town Halls it already knows, and by looking up to 30,000 unknown defenders' profiles a run: those of Town Halls 12 to 18 first, in turns, newest battles first, then Town Hall 19's.
7. Sums the battles up by kind of army (main troops, super troops as themselves, plus the siege machine) and commits the summaries when they changed.

Legend League I's summary counts the legend and home village battles in Legend League I players' logs, attacks and defences, whatever the Town Hall. A Town Hall's summary counts only attacks whose attacker's Town Hall the job knows: a read player's own attacks, and their defences by players whose Town Hall it knows, in legend, ranked and home village battles.

A run makes about 36,000 requests, 30,000 of them defenders' profiles: about 2,500 Legend League I battle logs (each read about every 36 hours), about 3,000 of the panel's 16,000 (each every 2 to 3 days), the Legend League I list every other run (257), and a few hundred profiles and member lists. The first two runs read every log (a pace needs two reads) and the first fills the panel: about 55,000 requests each. It stops starting new requests after 50 minutes and publishes what it read.

## meta-v2.json and the Town Halls' files

```jsonc
{
  "version": 2,
  "fetchedAt": 1796041020000, // when the run finished reading (ms since 1970, UTC)
  "from": 1795436220000,      // when the oldest battle counted was first seen
  "windowDays": 7,            // a battle counts for this many days after it was first seen
  "players": 7412,            // players whose battle log a run in the window read; the battles are by and against them
  "battles": 463293,          // battles counted, each once
  "other": 812,               // battles in armies too rare to show
  "kinds": [ ... ],           // the kinds of army, most used first
  "townHalls": [              // the Town Halls with a summary of their own (at least one kind), highest first
    { "townHall": 19, "players": 1000, "battles": 151230 }
  ]
}
```

`meta-v2-th<Town Hall>.json` has the same fields with `"townHall"` (the Town Hall its attacks are by) in place of `townHalls`; its `players` are the players of that Town Hall whose battle log a run in the window read, and its `battles` the attacks by players of that Town Hall. It also has `opponents`, its attacks by the defender's Town Hall less the attacker's: `{ "-2": …, "-1": …, "0": …, "1": …, "2": …, "unknown": … }` ("-2" two or more lower, "2" two or more higher). Apps before Town Halls read `meta-v2.json` as before and ignore `townHalls`; newer ones download `meta-v2.json` and only the Town Hall being looked at, so a view never needs more than two files.

Each kind has:

- `id`: the same from run to run, e.g. `4000065-4000110_4000188` (main troop ids in id order, then `_` and the siege machine's id);
- `main` and `siege` (game ids), `battles`, `share` of all battles, `threeStarRate`, `avgStars` and `avgDestruction`;
- `variations`: its five most used exact armies (own troops, siege machine and spells; the Clan Castle doesn't split them), each with a battle's army link code (one with its usual heroes, pets and equipment and its usual Clan Castle when a battle brought exactly those), the troops and spells, `battles`, `threeStarRate`, `avgStars`, `heroes`: those in at least a quarter of its battles, each with its `share`, most used `pet` and `equipment` pair, and `cc`: its most common Clan Castle (`units` with the siege machine, `spells`) with the `share` of its battles that bring exactly that. When that is empty and some battles brought one, `ccFilled`: the most common of those, with its `share` of them, `filled` (the share of all its battles that brought one) and the `code` of a battle with it (and the usual heroes when one did). Top players' `army` has `cc` and `ccFilled` the same way;
- `parts`: every troop, siege machine and spell in at least 5% of its battles, troops first, with the `share` of its battles that bring it and the `typical` count brought (the median, the lower middle one of an even count); a siege machine from the Clan Castle counts, as it sets the kind;
- `cc`: the same for the Clan Castle (code sections `i`, troops and siege machine, and `d`, spells): what is donated in at least 5% of its battles; `ccEmpty`: the share of its battles with an empty Clan Castle (no troops, siege machine or spells); `ccWhenFilled`, when some are empty and some aren't: as `cc`, over (and as shares of) those that aren't;
- `heroes`: up to four, each with the `share` of its battles that bring it and its two most used `pets` and `equipment` pairs, their shares of the battles that bring that hero;
- `research`: what to research for it;
- in a Town Hall's summary, `vsSameOrHigher` (on each variation too, without `avgDestruction`): `battles` against that Town Hall or higher, and their `threeStarRate`, `avgStars` and `avgDestruction`, null with fewer than 20 such attacks. Attacks against lower Town Halls and unknown ones are left out there: stars against lower bases come cheap.

Shares and rates are rounded to 0.01%. Legend League I's stars are against Legend League bases; a Town Hall's `threeStarRate`, `avgStars` and `avgDestruction` are over all its attacks, which can be against other Town Halls, and its `vsSameOrHigher` only against the same Town Hall or higher. Town Hall 19 exists, so Legend League I's summary is mostly Town Hall 19 armies.

## meta.json

Version 1, for app versions that read it: the same top-level fields with `"version": 1` and `archetypes` in place of `kinds`. Each archetype has its main troops and siege machine, its share of all battles, three-star rate, average stars and destruction, the most used exact army with a battle's army link code, its spells, its heroes with their most used pet and equipment, and what to research for it.

## Data and credits

- Battle logs, leaderboards, clans and players: Supercell's official [Clash of Clans API](https://developer.clashofclans.com), read through [RoyaleAPI](https://royaleapi.com)'s proxy (`cocproxy.royaleapi.dev`).
- Game data (troop sizes, names, ids): [ClashKing](https://assets.clashk.ing) (`static_data.json`).

## Setup

- The API key is the repository secret `COC_API_KEY`, created at developer.clashofclans.com for the proxy's IP, `45.79.218.79`. It is never in this repo or the job's output.
- `dist/job.mjs` is built from the Companion app's source (`sh meta-job/build.sh` there); don't edit it here.
- GitHub turns off scheduled workflows in a repo with no activity for 60 days; the job's own commits normally keep it active, otherwise turn it back on in the Actions tab.

This material is unofficial and is not endorsed by Supercell. For more information see Supercell's Fan Content Policy: www.supercell.com/fan-content-policy.

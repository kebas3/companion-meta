# companion-meta

The meta armies for the Companion app: which armies Legend League I players attack with, summed up from their battle logs and published as [`meta.json`](meta.json). The app and its website download that file; nothing else is served from here.

## What it does

A GitHub Actions workflow ([`.github/workflows/meta.yml`](.github/workflows/meta.yml)) runs twice a day (at 00:17 and 12:17 UTC, or by hand from the Actions tab):

1. Lists Legend League I players: the global top 200 (the most the API lists) and the Legend League I players on every country's leaderboard (each country lists up to 200), each player once. That is every Legend League I player the API shows, about 7,500.
2. Reads each player's battle log: their last 40 attacks and defences, about 2–3 days, with the army each attacker brought. The API keeps no more than that, which is why the job collects battles over time.
3. Adds the battles to those kept from earlier runs (`state/battles.json.gz`, kept in the Actions cache, never committed). A battle is counted once however many logs or runs see it, and counts for 7 days after a run first saw it. If the cache is lost, collecting simply starts over.
4. Sums the battles up by kind of army (main troops, super troops as themselves, plus the siege machine) and commits `meta.json` when it changed.

A run makes about 7,800 requests and takes a few minutes; it stops starting new requests after 40 minutes and publishes what it read.

## meta.json

```jsonc
{
  "version": 1,
  "fetchedAt": 1796041020000, // when the run finished reading (ms since 1970, UTC)
  "from": 1795436220000,      // when the oldest battle counted was first seen
  "windowDays": 7,            // a battle counts for this many days after it was first seen
  "players": 7412,            // players whose battle log a run in the window read; the battles are by and against them
  "battles": 463293,          // battles counted, each once
  "other": 812,               // battles in armies too rare to show
  "archetypes": [ ... ]       // the kinds of army, most used first
}
```

Each archetype has its main troops and siege machine (game ids), its share of all battles, three-star rate, average stars and destruction, the most used exact army with a battle's army link code, its spells, its heroes with their most used pet and equipment, and what to research for it. Stars are against Legend League bases. The API gives no Town Hall level; Legend League I players are nearly all at the highest one.

## Data and credits

- Battle logs and leaderboards: Supercell's official [Clash of Clans API](https://developer.clashofclans.com), read through [RoyaleAPI](https://royaleapi.com)'s proxy (`cocproxy.royaleapi.dev`).
- Game data (troop sizes, names, ids): [ClashKing](https://assets.clashk.ing) (`static_data.json`).

## Setup

- The API key is the repository secret `COC_API_KEY`, created at developer.clashofclans.com for the proxy's IP, `45.79.218.79`. It is never in this repo or the job's output.
- `dist/job.mjs` is built from the Companion app's source (`npm run meta-job:build` there); don't edit it here.
- GitHub turns off scheduled workflows in a repo with no activity for 60 days; the job's own commits normally keep it active, otherwise turn it back on in the Actions tab.

This material is unofficial and is not endorsed by Supercell. For more information see Supercell's Fan Content Policy: www.supercell.com/fan-content-policy.

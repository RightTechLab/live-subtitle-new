# BTC2026 Names & terms lists

One list per stage per day for Bitcoin Thailand 2026 (Nov 28–29): Main, Citadel and Workshop, Day 1 and Day 2.

Each list has your Bitcoin terms, the event-wide terms (Lonlaam), and that stage's speakers and project names for that day. Sessions marked (EN/TH) on the schedule go into the English box; sessions marked (TH/EN) go into the Thai box.

## Load a list on a stage laptop

Before you press Start each morning, do one of these:

- Open the `<stage>-day<N>.txt` file. Paste the "English box" lines and the "Thai box" lines into ⚙ → **Names & terms**, then select **Save**.
- Or, with the hub stopped, copy `<stage>-day<N>.json` over `phrases.json` in the folder you start the hub from.

## Rebuild after a schedule change

The speaker lists in `build_lists.py` are picked by hand from `https://bitcointhailand.co/api/schedule`. When the schedule changes, edit `LISTS` in the script, then run:

```bash
python3 docs/btc2026-terms/build_lists.py <base phrases.json> docs/btc2026-terms
```

The base is the operator's general `phrases.json`. The script drops the 2024-only names in `DROP` and adds the terms in `ALWAYS` to every list.

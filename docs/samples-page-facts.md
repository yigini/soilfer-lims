# Samples page facts

Added after 1.28.2 (27 Dec 2026) to keep the Samples page and the background Kobo check fast on large labs.

## What it is

`SampleListFact` holds one small row per sample: a `version`, the sample's `updatedAt`, whether it carries an old-style hold marker (`legacyHeld`), whether it is an Expected sample withheld by its Kobo review status (`withheld`), and `deleted`. Three triggers on `Sample` keep it up to date: each insert, update or delete gives the row a new version from `SampleListFactCounter`.

- The Samples list reads held, withheld and the order of last change from this table plus the open `SampleHold` rows, and keeps that pass until a sample or a hold changes.
- The Kobo check behind the list keeps the parsed Kobo records between checks and reads again only the samples whose version moved.
- When the table is not installed, both use the older full reads.

## Installing

`scripts/install_sample_list_facts.js` runs from `docker-entrypoint.sh` while the lab is stopped. In one transaction it creates the tables and triggers, fills a row for every existing sample, checks that every sample has its row and that no other table changed, and writes the receipt `sample_list_facts` in `_schema_migrations`. Any failure rolls the whole step back. Later starts find it complete and change nothing.

To try it on a copy of a lab database first:

```
node scripts/install_sample_list_facts.js --db /path/to/copy.db --dry-run
node scripts/install_sample_list_facts.js --db /path/to/copy.db --apply
```

On a copy of the live backup (41,500 samples) the apply step took about 70 s and 134 MB of memory, so the first start of this release is about a minute longer. A second run finds it complete in about 3 s.

## Going back to an older release

Older releases ignore the two tables; the triggers keep them up to date at a small cost per sample write. Nothing needs to be removed. If this release is installed again later, the installer finds the tables complete and changes nothing.

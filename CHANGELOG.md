# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html) (see [VERSIONING.md](VERSIONING.md)).

---

## [1.29.1] - 2026-12-28

### Fixed
- Samples page: the list opens in about 4 seconds on large projects, including the first open after the server has been idle. It reads a small summary table that the database keeps up to date, instead of every sample's field data (#643).
  - The first start after this update takes about a minute longer while the summary table is filled, once.

## [1.29.0] - 2026-12-28

### Changed
- Samples page: reads the large `metadata` columns once per change instead of nine times per list load, cutting warm Expected Arrivals list loads from ~29 s to ~3 s on projects with ~41,000 Kobo records (#641).
- Public assets and bootstrap payloads are compressed (`gzip`), and the sign-in form remains usable while language packs refresh (#647).

### Fixed
- Full UX audit fixes (29 findings across #642, #644–#650):
  - Lab records and workflows: fixed wrong lab records across intake, analysis, and review (UX-001, 002, 003, 009, 018) (#642).
  - Equipment and inventory: Save and Cancel actions stay reachable above the phone bottom bar, cancelled values stay cleared, and small stock balances (e.g., 0.04 L) display consistently in totals and lots (UX-005, 011, 012) (#644).
  - Setup, practice and print cards: failed Strict duplicates stop the practice certificate, staffing guidance follows the auditor setting, each card prints on one A4 sheet, and the QC link returns to the right step (UX-024, 025, 027, 029) (#645).
  - Phone navigation and controls: audit search, pagination, column choices, and export controls fit on a phone, and the More menu matches desktop role/version rules including Policies (UX-021, 022, 026) (#646).
  - Sign-in and first-run help: password recovery works by keyboard and fresh installs serve the recommended Help guide (UX-019, 020, 023) (#647).
  - Reception and drying: fixed reception handover time and drying workflow issues (UX-008, 015, 016, 017, 028) (#648).
  - Report release: fixed report release workflow issues (UX-004, 013, 014) (#649).
  - Certificate PDF, share link and export search: fixed chemical formula formatting (e.g. H₂O / Ca²⁺) in certificate PDFs, share links, and export search (UX-006, 007, 010) (#650).

## [1.28.2] - 2026-12-27

### Fixed
- Samples page: the list opens quickly again on projects with many Kobo records. The check for swapped site IDs no longer compares every record with every other record, and people who open the page at the same time share one check (#639).

## [1.28.1] - 2026-12-25

### Fixed
- Certificate of Analysis: accepted Vis-NIR and MIR acquisitions are stated in a new Spectroscopy section (technique and method, measured quantity, instrument, date recorded, number of spectra), on screen and in the PDF, in the language of the report. Added or replaced spectroscopy is marked in an amended report. Reports already issued do not change (#635, #634).
- Side menu: in the light themes, the text of the current page stays readable under the cursor (#631, #630).

## [1.28.0] - 2026-12-24

### Added
- Data Results can download the approved spectra with the chemistry of their samples (#621, #617). "CSV with spectra" gives one row per spectrum, with one column per wavelength. Excel gets one sheet per kind of spectrum. Spectra with a different axis go to a separate table; nothing is converted. Above 2000 spectra (CSV) or 400 (Excel) the download is refused, and the user is asked to filter.
- Data Results shows "Partly accepted" for samples in analysis that already have accepted results (#621). "Spectral only" lists only samples with a spectrum.
- The manager dashboard and the task list show the spectra waiting for review, and the Spectral Library has a "To review" filter (#619, #615).

### Fixed
- Data Results: the Vis-NIR and MIR columns no longer show the catalogue unit, and the spectra download says what each spectrum measured: "Y axis (measured quantity)" (Absorbance, Reflectance, log(1/R)...) and "X axis" (#633, #632).
- Sample Reception: choosing it again in the menu goes back to the first screen, asking first if there is unsaved work (#629, #628).
- Historical data import saves every row of the file, checks it first ("Check the file" lists the rows that won't be saved and why), and the imported values show in Data Results and its downloads, marked Historical, with a filter by origin. The page is in the side menu (#626, #625).
- Reports page export (WET_CHEM, SPECTRAL) refuses more than 5,000 samples with a message to filter, instead of running the server out of memory; the Samples list and register exports read in pieces (#626).
- Data Results Excel/CSV downloads hold every sample up to 5,000 (more is refused) instead of stopping at 500 without saying so, and the table says when it shows only 500 (#626).
- Spectral upload: a CSV with many samples saves every sample. Before, only the first row was saved. Files up to 50 MB are accepted (#618, #614).
- The spectral upload window, the Spectral Library, the analyses table and the assignment notices follow the chosen language (#618, #620, #613).

### Security
- Updated client and server dependencies (`axios` to `^1.23.0` for GHSA-6746-99mh-37fc and `semver` to `7.8.6` in server lockfile for GHSA-rfgr-cjwv-66j6) (#627).

## [1.27.1] - 2026-12-22

### Fixed
- The server no longer runs out of memory on the scheduled Kobo sync (1.27.0 restarted about a minute after every start). The Validation step of the sync read and parsed the full metadata of every sample in the project (about 41,000 on the live site) on each sync, even with no new submissions. It now reads only the few Kobo keys it needs, straight from the database, and reads the full metadata only of the samples it withholds or releases.

## [1.27.0] - 2026-12-22

### Added
- Order amendments can add analyses to an approved sample (#611, #607). Authorising the amendment reopens the sample for the new analyses only. Accepted results are not touched. The issued report stays valid until the revision replaces it, and the revision can be issued only once the sample is approved again. A request notifies the lab's other managers (or the system administrators), and the home page shows "Amendments to authorise".
- Kobo import follows the Validation column (#598, #599):
  - Only "-" and "Approved" submissions are imported. "On hold" and "Not approved" ones are left out and imported later, once approved.
  - An Expected sample whose record becomes "On hold" or "Not approved" is hidden. It is not deleted, and it can't be received.
  - When the form asks "sampling succeeded", only "yes" records are imported.
  - Records edited in Kobo after import update Expected samples (bag ID, coordinates, collection date). Anything that can't be applied is flagged in Check Kobo records as "Record edited in Kobo".
- Data Results has a status filter, and its downloads follow it (#606, #605).

### Fixed
- Data Results shows one row per sample, and with a profile chosen only that profile's analyses (#606, #605).
- Spectral upload says "Success" only when every file was saved. Otherwise it lists each refused or skipped file with its reason, and lists files saved with a QC failure separately (#609, #608).
- The Samples page CSV export holds exactly the samples the list shows, with the same view and filters (#603, #602).

### Security
- Updated server runtime dependencies (`papaparse` to `^5.7.1` / `5.7.2` for GHSA-2m3w-6mh6-8j3w, and `mysql2` override to `3.27.0` for GHSA-f763-mv98-7rv9) (#616).

## [1.26.1] - 2026-12-18

### Changed
- #600 (#601): A regular Kobo sync now closes "Not in Kobo". When a Kobo record has the ID of a sample received as "Not in Kobo" in the same project and lab, the sync stores the record's field data on the sample (hand-entered values are kept) and closes the flag with an audit entry (`SAMPLE_NOT_IN_KOBO_RESOLVED`). The sync result and the connections tab show how many were linked.
- #600 (#601): An approved sample is never changed by this. The Kobo record is only noted on its flag, which stays open, with an audit entry (`SAMPLE_NOT_IN_KOBO_RECORD_NOT_APPLIED`). The field data can be brought in with an amendment.
- #600 (#601): Box reception checks all the sample IDs in one or two queries instead of one per ID, which makes large boxes faster. Results are the same.

## [1.26.0] - 2026-12-17

### Added
- #596 (#595): Reception can register a bag that is not in Kobo. It asks for a reason and writes an audit entry (`SAMPLE_REGISTERED_NOT_IN_KOBO`), and a blue "Not in Kobo" badge appears in Samples. A new project rule, "Samples not in Kobo need a lab manager", is off by default.
- #596 (#595): Samples -> Expected arrivals: "Receive N samples awaiting arrival" opens box reception with those samples, and replaces "Assign work" on that tab.
- #596 (#595): A flagged expected sample opens Check Kobo records on its record.
- #596 (#595): Data Results: export grouped by analytical profile (analysis, method and unit per column, with a Methods sheet), the field location in the table, and project and profile filters.
- #596 (#595): Sample workspace: Undo intake for accepted samples (lab managers) and Move to project, both with a reason.

### Changed
- #596: Box reception: the columns are in the right order, the file's depths are shown, already-received samples are flagged, a missing lab is highlighted, the project's bundle is the default, and bags with a Kobo record to check block the box.
- #596: Work can't be assigned to samples that have not been received (`SAMPLE_NOT_RECEIVED`).
- #596: Lab names are shown instead of lab IDs. The `/samples` header is translated, and Accepted samples with work started count as Ongoing.

### Fixed
- #596: The false "Order & Analysis Discrepancy" warning no longer appears before acceptance.

## [1.25.0] - 2026-12-12

### Added
- #591 (#588, #590): Check Kobo records gets "Correct the site ID", a "Stickers swapped between two sites" flag with a one-step swap, "Re-read field data from Kobo", an export of the reported errors, a Reception card, and a "Kobo record to check" filter and badge in Samples.
- #591 (#588, #590): Reception now releases a Kobo duplicate hold when it fixes the record.
- #591 (#588, #590): A new project setting, "Kobo corrections need a lab manager", is off by default.

### Changed
- #589 (#479): restarts skip the start-up installers when the installer code, database schema and markers are unchanged and the read-only readiness gate passes (`LIMS_FULL_STARTUP_CHECKS=1` forces a full run).
- #589 (#479): a user who must change their password sees only the form, with nothing loading behind it.
- #591 (#588): the Kobo import creates a sample only for a depth that was collected (D1 topsoil, D2 subsoil), and it recognises the bag photo by its question name or by a per-project setting.

## [1.24.0] - 2026-12-10

### Added
- #586 (#585): one-step fix for a topsoil/subsoil ID swap in Check Kobo records.

### Changed
- #586 (#585): Check Kobo records puts ID errors (same ID twice, wrong -T/-S suffix, ID not matching the site) first; a bag missing only its photo no longer blocks reception by default (a project can turn it back on).

## [1.23.0] - 2026-12-08

### Added
- #581 (#580): check Kobo records before reception. Every Kobo record gets its own row with ID checks (same ID twice, wrong suffix for the depth, ID not matching the site, missing bag ID or bag photo, bad format). There is a new Reception > Check Kobo records page with the bag photo, and the site ID is shown under the sample ID. Each project sets its ID rules in its settings.
- #582 (#580): reception fixes a flagged record from that page: correct the ID, mark the bag as submitted twice, mark the record as not sampled, or confirm that the ID is right. A reason is needed, every fix is written to the audit log, and corrections can be downloaded as a CSV.

### Changed
- On projects using the SoilFER template, bags whose Kobo record still needs checking cannot be received (arrival or acceptance) until the record is fixed or confirmed in Reception > Check Kobo records. This is on from the first day. A project can switch it off in its settings under "Sample IDs from Kobo".

### Fixed
- #581 (#580): the field data card on the sample page is translated (it was English only).

## [1.22.0] - 2026-12-07

### Added
- #576 (#534): one-line install and update scripts for new servers.
- #577 (#574): held samples shown in the Samples list with a badge, a filter and a count.

## [1.21.3] - 2026-12-07

### Fixed
- #569 certificates (closes #562, #549): show submitter surname, phone and crop on certificates, and evaluate EC bands in the result's unit.
- #570 statuses and data (closes #548, #559, #564, #565, #566): validate reversed depths, enforce the auditor gate on report release, include sample names in notifications, and report truthful try and QC states.
- #571 Simple-mode screens (closes #553, #556, #557, #558, #560, #561): Simple-mode screen fixes from Newton's test.
- #572 display fixes (closes #552, #554, #555, #567, #568): display fixes for collection date, field data labels and related views.

## [1.21.2] - 2026-12-07

### Fixed
- #546 (bug part of #541): the Register form, equipment import and bench readiness now share one list of instrument types and criticalities; STANDARD is read as NON_CRITICAL, so unconfigured STANDARD instruments are no longer left out of bench runs; invalid type or criticality now gives a clear error.

## [1.21.1] - 2026-12-06

### Added
- Per-lab "Refuse spectra nobody requested" policy (`spectral.refuseUnrequested`, on by default) and the "Not linked" filter in the Spectral Library (#545).

### Fixed
- Refuse unrequested technician spectra uploads with a manager notice, prompt managers for a reason before keeping unrequested scans, keep unlinked sample scans `PENDING` until linked, and show the real reason when work assignment is refused (#545, closes #542).

## [1.21.0] - 2026-12-05

### Added
- Wizard analyses box, "Assigned to" on Samples, and SoilFER analysis catalogue update (`install_catalogue_527.js`) (#533).
- Simple mode: pH reference check by distance (within 0.3 pH units) and auditor step as a per-lab setting (#536).
- Certificate extras: accreditation, texture class, uncertainty, and client language (#538, closes #478).

### Changed
- Setup wizard: Next on finished steps and "everyone signed in" waits for invites (#539).

### Fixed
- Five reported bug fixes: self-review, false discrepancy, finished rows, instrument list, and sample names (#532).
- Wave 1 audit fixes: certificate unit, PDF access, unassessed results, safe restore, spectral delete, shared workbench, and phone menu (#537).
- Update `dompurify` to 3.5.1 in client lockfile for GHSA-qm7q-q8h9-jg8q and GHSA-hrxw-jjj6-2g2j (#540).

## [1.20.0] - 2026-12-03

### Added
- Simple-mode setup and role-specific navigation (#521).
- Shared workbench: managers can pass work to a pool or assign it directly; analysts can claim and return unstarted work (#529).
- Auditors can approve or decline manager-approved samples before reports are generated in simple mode (#529).

### Changed
- Simple-mode labs skip recording drying and grinding for eligible work and no longer require a separate reception role in setup (#529).

## [1.19.0] - 2026-12-02

### Added
- Setup wizard follow-up: sample code preview, QC numbers, and a guided practice sample (#514).
- Receive a box: per-bag sampling date and land use (#515, closes #498).

### Fixed
- Wizard team refresh, sample delete message, Open worksheet, analysis packages, and spectral quantity help (#516).
- Fresh-install setup, automatic switch-on of new labs, and equipment register fix (#518).
- Update `ws` to 8.23.1 to address GHSA-37g9-w4hg-h9qr.

## [1.18.0] - 2026-11-30

### Added
- Open delivery-box intake from a project reception session. Select samples awaiting arrival or paste sample IDs, and review holds before submission (#507).
- Configure D1 and D2 depth ranges in project settings. Reception uses the configured range when a Kobo sample supplies only a layer code and records when a project default was applied (#507).
- In Lab setup, select the analyses and methods your lab uses and build packages from that list. Readiness uses the selected analyses to identify required instruments and control sample values (#509).

### Changed
- The setup wizard explains unfinished steps, warns about unsaved edits, and records when the lab opens. It includes forms for instruments and staff, and records calibration outcomes only when the manager confirms a pass or fail (#509).

### Fixed
- Reload a stale tab when another tab changes or removes the signed-in identity. Refreshing the same user's session keeps the tab open (#511).

## [1.17.0] - 2026-11-30

### Added
- "Is your lab ready?" page at `/setup`: checks a lab's own setup against what a real sample needs (lab profile, rule set, test groups, instruments, check soils, team, first printed label) and links each open item to the screen that fixes it (#494).
- Full-screen setup wizard at `/setup/wizard` with 11 steps and contextual Help. It opens on sign-in for a lab manager or assigned super administrator when setup blocks the first real sample. Either exit button defers the wizard for the current sign-in session (#494, #495, #497).
- "Finish setting up your lab" card on the lab manager's dashboard until setup is complete (#494).
- Printer and scanner test in the wizard: print a test label and scan it back, without creating a sample (#494).

### Changed
- Kobo Sync Now explains when sample IDs already belong to another project or lab. It shows existing ownership details when the reader has access and gives guidance on copied forms and reused barcodes (#496, #497).
- Help v1.5.1 updates the KoboToolbox guide and adds a setup wizard guide for both setup screens in all five languages. The manual includes the new wizard and Kobo workflows (#497).

### Fixed
- Kobo field data displays layer codes such as D1 without a centimetre suffix and carries mapped centimetre intervals into Reception (#502, #506).
- Scan Sample ID starts the camera directly, explains permission and device errors, and offers photo scanning (#503, #506).
- Delivery-box intake lists the Kobo sample IDs blocked by duplicate source records and explains how to correct them before resyncing (#504, #506).
- The Data connections controls, Sync Now summary, and Kobo fields on Create Project use the selected language, including French and European Portuguese (#497).

## [1.16.5] - 2026-11-27

### Fixed
- Kobo: link a Kobo form to an existing project; the Kobo destination lab is added to new projects; clear reasons instead of 'no longer authorized'; submissions with unrecognised fields are reported and read again instead of being skipped; changing the form restarts reading; Sync Now shows a full summary (#491).

## [1.16.4] - 2026-11-27

### Fixed
- Kobo: Enable badge refreshes; Kobo server URL on New project; Connection settings to change the server, form and token; clear Sync Now errors instead of a bare 500 (#487).

## [1.16.3] - 2026-11-26

Ships together with the 1.16.2 fixes (#464–#467 and the Effect dependency pin) in one combined production release.

### Added
- Add a Locations tab on the Inventory page (Sample storage and Reagent storage trees) with create, edit, deactivate and reactivate controls, plus an optional Default location select on Add/Edit Item and a link from the storage movement dialog when no sample locations exist (all five screen languages, using European Portuguese in `pt`).
- Add Step D catalogue alignment support that safely skips legacy analysis codes currently in use (`retirement_skipped_in_use`) while applying package swaps, unused retirements, SAR/GYPSUM reporting-unit updates and method renames.

### Fixed
- Prevent the Workbench from silently opening an unrelated sample when a technician opens a sample with no assigned work; show a clear localized message with a link back to the sample and disable Workbench shortcuts on sample screens when no work is assigned.
- Enable drag-and-drop file upload on consignment manifest import using the same validation path as Choose File, and replace loose header regexes with exact-alias matching so `top`/`bottom` depths and coordinates map accurately without duplicate assignments.
- Display walk-in reception metadata keys (`submitterOrganization`, `date`, `depthTopCm`, `depthBottomCm`, `purpose`, `location`, `management`), render `0` and `false` as real values, fall back to the stored submitter name for Client / Submitter, and show why Save is disabled on the storage movement dialog.
- Add a visible "Download PDF" label to the public share page PDF button in all five languages, align Manual proficiency-testing wording ("review" instead of "log"), and order queue-tab rows in the generated Manual menu table to match the screen.

## [1.16.2] - 2026-11-26

### Fixed
- Allow repeat measurements to record a value equal to the previously rejected result instead of refusing the attempt.
- Show confirmed preparation evidence in the sample workspace and prevent already-confirmed preparation rows from being selected and confirmed again.
- Limit sample deletion to intake statuses (`DRAFT`, `EXPECTED`, `RECEIVED`, `COLLECTED`), direct staff to Undo intake for later statuses, and display the server message when deletion is refused.
- Require selecting a physical quantity on spectral batch uploads (translated in all five screen languages), display "Not confirmed" instead of guessing from modality in the viewer, apply the same quantity check during batch approval, and allow re-uploading a rejected unverified file with its quantity confirmed.

### Security
- Pin Prisma's transitive `effect` dependency to `3.22.1` to address the security advisory.

## [1.16.1] - 2026-11-18

### Fixed
- Download the selected saved report as its official PDF, show clear download errors and print the complete report without the surrounding application.
- Keep every approval round's recorded name and date in new certificates, with separate nonblocking release warnings for missing approver or issuer names.
- Show recorded method names and versions, retain result qualifiers and use a plain measurements heading in new certificates while preserving older report versions.
- Align Manual menu paths with the screens and add a shared five-language menu table for the first-day guides.
- Explain why the participant's first practice sample receives the third laboratory number when two samples are already prepared.

### Removed
- Remove the unused standalone methods editor; the supported method dialogs keep their existing controls.

## [1.16.0] - 2026-11-15

### Added
- Import inventory locations, items and lots from CSV or Excel with column mapping, row previews and downloadable result reports.
- Import equipment with optional calibration evidence and analysis assignments using the existing laboratory rules.
- Add seven Help guides for messages, failed quality checks, pilot support, instrument events, prepared lots and the import screens in all five languages.

### Changed
- Include Help v1.5.0 with a short manager summary, complete Portuguese guidance and the original article identifiers and search keywords.
- Translate stock, custody, worksheet, review and spectral-import messages consistently across all five screen languages.

### Fixed
- Prevent page crashes in inventory and sample actions and connect reception and report actions to their supported flows.
- Restore status and current readiness in equipment exports, skip malformed eligibility mappings and explain calibration dates that are not in order.

## [1.15.0] - 2026-11-14

### Added
- Let technicians record instrument checks and prepare reagent or standard lots in their own laboratory.
- Add laboratory settings for manager sign-off of technician instrument events and initial quarantine of technician-prepared lots.
- Explain pending instrument sign-off and lot-entry errors in all five screen languages.

### Fixed
- Keep instruments awaiting calibration or verification acceptance out of Ready while retaining their last accepted dates.

## [1.14.1] - 2026-11-14

### Fixed
- Start a new inventory item with a clear form and no previous error after creation or cancellation.
- Show stock receipt and lot action dialogs in the selected language across all five supported languages.

## [1.14.0] - 2026-11-14

### Added
- Add an optional Manual link with a configurable address; an empty setting hides it until the manual is available.
- Keep the default support contact in one shared place while preserving contacts already configured by administrators.
- Add repeatable fictional practice-lab data and French and Portuguese pictures for first-day guides.

### Fixed
- Let new and reset accounts complete the required password update without crashing, and correct the command-line reset instructions.
- Translate the Workbench, normal numeric entry, review handoff and confirmation log across all five screen languages.
- Hide older duplicate Help guides from lists, counts and search while keeping their identifiers and direct links working.

## [1.13.1] - 2026-11-13

### Fixed
- Correct the first-day task order and explain bench PIN setup in the Workbench dialog using 4 to 8 digits.
- Keep policy Edit and Clear forms beside the selected row, with a reason hint, scope explanations and a warning before replacing unsaved changes.

### Changed
- Include Help v1.4.1 with matching guidance across all five languages.

## [1.13.0] - 2026-11-11

### Added
- Assign several work items to a technician in one action.
- Let global administrators choose the receiving laboratory for sample delivery boxes, walk-in intake and staff invitations.
- Load the starter analysis catalogue on new installations while preserving existing catalogues.
- Add practical role guides, workflow diagrams, a glossary, a first-user test kit and a screenshot list to the manual.

### Changed
- Use everyday screen labels and translated status labels across all five languages, including administration pages and scientific review screens.
- Include Help v1.4.0 with the complete five-language rewrite in plain words.
- Clarify personal bench PIN setup and keep the sign-in language selector within the page layout.
- Reserve new-laboratory creation for Super Administrators by default.
- Refresh runtime dependencies and consolidate installation instructions around HTTPS, proxy settings and off-host backups.
- Tidy the repository for a clean snapshot, move root logo assets and use neutral examples and branding defaults.
- Use the configured application signing key when confirming project change previews.

### Fixed
- Show row numbers, sample IDs and clear duplicate-ID messages when checking in a delivery box; sample IDs remain unique across the system.
- Show intake-rule errors from the server and highlight only the current administration menu item.
- Let laboratory technicians load quality-control run options using reference materials from their own laboratory.
- Allow repeat or return after a closed batch only when its final quality decision permits it; failed and rejected work stays refused.
- Allow authorised scientific retests of accepted batched work while retaining previous results, quality records and report versions.

## [1.12.2] - 2026-10-26

### Added
- Include optional procedure LOD, LOQ and measurement uncertainty in exchange observations, with explicit censored-result markers (#333).

### Fixed
- Give signed-in users independent API request budgets and reduce unnecessary background refresh (#352).

### Changed
- Include Help v1.2.0 with the five-language signing-in and passwords article (#350).

## [1.12.1] - 2026-10-25

### Fixed
- Keep transaction-client checks independent of Prisma capabilities while preserving transaction reuse and QC audit collection (#332).

## [1.12.0] - 2026-10-24

### Changed
- Set repository line-ending defaults without rewriting historical fixtures (#335).
- Extend laboratory isolation coverage and enforce scoped access across operational routes (#336).
- Use safer installation, proxy, browser-origin and initial-password defaults (#337).
- Add durable account sign-in backoff, configurable password rules and forced-change enforcement (#338).
- Tighten browser script policy and send WebSocket credentials through the upgrade header (#339).

## [1.11.0] - 2026-10-22

### Changed
- Refine field and intake image access with scoped viewing links while preserving recorded photo paths (#326, #327).
- Refresh production libraries for navigation, spreadsheet import/export and database access (#328).

## [1.10.3] - 2026-10-20

### Fixed
- Keep Samples quick filters in one scrolling row and preserve search width when desktop view tabs and pagination wrap, including Spanish with the sidebar open (#321).

## [1.10.2] - 2026-10-19

### Fixed
- Prevent overlapping Manager Queue tabs and keep Samples quick filters and lifecycle stages within the mobile viewport (#102).

## [1.10.1] - 2026-10-19

### Fixed
- Remove temporary read-only schema review copies after their final reader finishes, preserving original database, WAL and SHM hash evidence.

## [1.10.0] - 2026-10-19

### Added
- Configurable laboratory reception criteria and sample context for project and walk-in intake; physical arrival stays pending until final acceptance requirements are answered (#156).

### Changed
- Sample context is enabled and optional by default in both reception profiles; walk-in sampling depth no longer has a separate client-only requirement (#156).
- Catch-up release metadata for the following changes shipped since 1.9.0:
  - One transactional result write service across entry paths (#182).
  - Sample holds and safe intake rejection/undo (#183).
  - Reference material catalogue for CRM, in-house soil and check standards (#184).
  - Laboratory and method QC policy rules (#185).
  - Real QC run positions and append-only evaluations (#186).
  - QC batch verdict gates for review and publication (#187).
  - QC position entry in the worksheet grid (#188).
  - QC audit history, proficiency scoring and equipment readiness (#189).
  - One retained execution attempt per measurement (#190).
  - Reasoned repeat and transcription correction commands (#191).
  - Explicit reported-value selection across attempts (#192).
  - Linked nonconformity records and repeat-limit assessment (#193).
  - Run-first workbench with recorded run provenance (#194).
  - Scoped barcode-driven workbench entry (#195).
  - Keyboard grid navigation with retained decimal input (#196).
  - Live value validation and reasoned override requests (#197).
  - Replicate and duplicate measurement entry (#198).
  - Raw calculation evidence, templates and calibration revisions (#199).
  - Reviewed instrument-file import with retained source evidence (#200).
  - Cross-parameter plausibility review (#201).
  - Shared bench sessions with idle lock and analyst switching (#202).
  - Bench density controls and printable run worksheets (#203).
  - Reused workbench queue reads within a request (#204).
  - Structured preparation records and moisture-factor evidence (#205).
  - Physical sample containers and immutable aliquot links (#206).
  - Controlled storage, custody events and retention policy (#207).
  - Issued-code labels and audited print/reprint requests (#208).
  - Reasoned order revisions bound to execution evidence (#209).
  - Scientific amendments with a separate authoriser (#210).
  - Report revisions issued through approved amendments (#211).
  - Report content tied to recorded results and approval evidence (#212).
  - Reported-value exports with retained selection provenance (#213).
  - Frozen control-chart limits and QC review evidence (#214).
  - Scoped, reconciled laboratory QA dashboard (#215).
  - Reviewed LOD/LOQ proposals from blank history (#216).
  - Redacted controller errors and updated QC documentation (#217).
  - Partial repeat replacement preserving result and attempt lineage (#261).

### Fixed
- Header Light and Dark choices now update the session appearance override (#317).

## [1.9.0] - 2026-10-05

### Added
- Shared Sample and WorkItem state authorities with transactional scope, concurrency and audit checks (Audit 1.2, #179).
- Recoverable holds, per-laboratory gate verification policy, append-only preparation-reversion evidence and generated client workflow definitions.
- Additive state guards, a reviewed reversible legacy-status migration, and startup checks that refuse incomplete or interrupted upgrades without serving.

### Fixed
- Intake, preparation, analytical work, QC, review, offline and spectral paths now use legal transitions and preserve prior scientific evidence.
- Final samples cannot silently reopen; amendment-only actions return a conflict until the Phase 6 workflow ships.
- Missing prerequisites block execution, submissions share one lifecycle calculation, and dashboard completion uses the actual approval event.

## [1.8.0] - 2026-10-04

### Added
- Shared atomic intake validation and work/order generation for single, batch and final acceptance (Audit 1.1, #178).
- Per-laboratory consignment formats and sequence reset policies, with undeclared delivery counts represented as unknown.
- Read-only duplicate diagnostics and explicit manager resolution that flags retained WorkItems and audits every change.

### Fixed
- Physical arrival records custody without issuing a sample code or creating work; final acceptance requires the complete checklist and current mass, catalogue, admission and provenance checks.
- Failed intake rolls back samples, codes, work, orders and audit rows. Partial batches list failed rows and never retain an empty consignment.
- The partial WorkItem uniqueness constraint excludes marked duplicates from canonical lookup/generation while safety gates continue to include every retained row.

## [1.7.0] - 2026-10-04

### Added
- Atomic per-laboratory sample sequences and unique issued sample codes, with a check character and configurable numbering/reset policies (Audit 1.3, #180).
- Additive storage and a dry-run back-fill preserving issued codes and original WorkItem lab values; unresolved ownership remains unchanged for review.

### Fixed
- Concurrent intake allocates the code inside the sample transaction. WorkItem laboratory ownership is separate from the sample code, and historical identifiers remain resolvable.

## [1.6.1] - 2026-10-04

### Fixed
- New internal work, result, QC and audit identifiers use UUIDs to prevent collisions during bulk writes (Audit 1.4, #181).
- Texture derivation commits with its source results and supersedes only the matching replicate. A storage failure rolls back the complete save.
- Legacy imports atomically retain and supersede previous results for the same replicate. A read-only diagnostic reports existing duplicate-current groups.

## [1.6.0] - 2026-10-04

### Added
- Per-laboratory policy settings with Strict, Basic and Advisory presets, reasoned laboratory/analysis/method overrides and a versioned change history (Audit 1.0, #219).
- Policies page with effective values and sources, structured editors for managers and read access for all laboratory roles.
- Additive policy storage and a dry-run legacy separator migration that preserves original laboratory settings and historical analytical records.

### Changed
- QC limits and tray profiles resolve from laboratory policy. QC evaluations, exported selections and generated reports retain the policy version they used.
- Number formats resolve from a single policy snapshot, with an atomic compatibility copy for image rollback and mandatory reasons for changes.

## [1.5.0] - 2026-10-04

### Added
- **National SIS & GloSIS Exchange Connector (Issue #140, PR #158)**: Machine-to-machine data exchange integration with OpenNSIS (ISO 28258), exposing `profileCode`, depth horizon boundaries (`topCm`/`bottomCm`), and 503 exchange eligibility guards (`exchangePolicyService.js`).
- **Canonical Versioning & Health API**: Added `VERSIONING.md`, unified `client/package.json` and `server/package.json` baselines at `1.5.0`, and added `/api/version` and `/api/health` version metadata responses.
- **Dynamic Frontend Version Badging**: Injected build-time compile constants (`__APP_VERSION__`, `__BUILD_DATE__`) across `About.jsx`, `TechStack.jsx`, and `SampleWorkflowMap.jsx`.

### Fixed
- **Technician Workbench Mobile Card View (Audit Phase 0, Issue #173)**: Corrected prop forwarding (`value`, `onChange`, `values`, `checks`, `onConfirm`) in `SingleSampleEditor.jsx`, restoring mobile and small-tablet result entry without crashes.
- **Instrument Selection Deadlock (Audit Phase 0, Issue #173)**: Unblocked equipment selection in `WorkbenchInspector.jsx` when an analysis method requires an instrument, allowing technicians to assign qualified bench instruments directly.
- **Keyboard Grid Navigation (Audit Phase 0, Issue #173)**: Fixed Enter-to-next-row navigation by aligning input label selectors with sample display identifiers.
- **QC Form Data Integrity (Audit Phase 0, Issue #163)**: Purged pre-filled fabricated passing values (`0.02`, `7.03`, `6.87`) from `BatchModal.jsx`; all batch QC determinations now require explicit empirical entry.
- **Batch Duplicate Near-LOQ Precision Guard (Audit Phase 0, Issue #177)**: Added mathematical guards for zero/negative means and near-LOQ pairs ($< 5\times\text{LOQ}$) using absolute difference thresholds rather than misleading relative percent difference (RPD) inflation.
- **Report PDF Truthfulness & Monotonic Versioning (Audit Phase 0, Issues #170, #171)**: Enforced strictly monotonic report numbering (`RPT-*-vN`), atomic supersession of older report versions, and audit disclaimers on manager overrides.
- **Authentic Intake Arrivals (Audit Phase 0, Issue #174)**: Stopped batch intake from inventing default sample mass and moisture, preserving authentic field arrival conditions.
- **Shared Locale-Aware Decimal Parsing (Audit Phase 0, Issue #176)**: Unified decimal parsing supporting both dot and comma notations across all results entry paths.

---

## [1.4.0] - 2026-09-20

### Added
- **Received Mass & Analytical Sufficiency (RC-01)**: Live mass sufficiency gauge checking ordered tests plus 100g retention buffer with explicit shortfall override tracking (`MASS_DEFICIT_OVERRIDE`).
- **Arrival Conditions & Photographic Evidence (RC-02, RC-03)**: Moisture on arrival states (`DRY`, `MOIST`, `WET`, `SATURATED`), foreign material inclusion chips, and photographic upload pipeline for non-conformance documentation.
- **Duplicate & Re-Submission Detection (RC-04)**: Prior receipt alerts on duplicate field IDs with explicit authorized re-submission confirmation.
- **Universal Geodesy & Offline Boundaries (RC-05, RC-08)**: Parsing Decimal Degrees, DMS, and UTM with Zone/Hemisphere; reverse geocoding proxy with offline boundary fallback.
- **Positional Uncertainty & Spatial Outlier Detection (RC-06, RC-07, RC-10, RC-11)**: Evidence-derived location confidence resisting unevidenced HIGH claims; 40km spatial outlier detection; composite radius and numeric depth cm intervals.
- **Consignments & Batch Intake (RC-12 to RC-15)**: Consignment entity model with waybill tracking; per-sample exception modal (`ACCEPTED` vs `RECEIVED_REJECTED`) with `PARTIAL` rollup; spreadsheet manifest import wizard (CSV/XLSX) with automatic column mapping.
- **Hardware Wedge Mode & Audio Cues (RC-16)**: Sub-millisecond scanner input handling, auto-refocus loop, and client-side synthesized Web Audio API sound feedback.
- **Offline Thermal Label Printing (RC-17)**: 100% offline client-side vector QR thermal label printing for sample bags (101x54mm) and cryovials (50x25mm) with continuous roll printing.
- **Distinct Non-Conformance State & Chain of Custody (RC-19)**: Distinct `RECEIVED_REJECTED` lifecycle state excluding rejected samples from expected backlog; immutable physical handover custody metadata with courier tracking and officer counter-signatures.
- **Automated Regression Suite (RC-20)**: 18-contract automated regression test suite ensuring full contract integrity across all reception criteria.

---

## [1.3.0] - 2026-09-02

### Added
- **Server-Side PDF Report Engine (`pdfGenerator.js`)**: Report certificate generation using PDFKit without headless browser overhead, laboratory branding, electronic approval records, and public verification tokens (`/api/reports/public/:token/pdf`).
- **Controlled Unit Vocabulary & Conversion Engine (`interpretationService.js`)**: Centralized unit vocabulary with automatic conversions (`%` $\leftrightarrow$ `g/kg`, `ppm` $\leftrightarrow$ `mg/kg`, `meq/100g` $\leftrightarrow$ `cmol(+)/kg`, `dS/m` $\leftrightarrow$ `µS/cm`).
- **FAO 5-Tier Agronomic Interpretation**: Automatic evaluation into `VERY_LOW`, `LOW`, `OPTIMAL`, `HIGH`, `VERY_HIGH` ratings with contextual advisory text.
- **Holistic Soil Diagnostics**: Real-time USDA 12-class textural classification with closure validation ($\pm 2.0\%$), C:N stoichiometry, Base Saturation %, Ca:Mg ratio, and SAR/ESP sodicity hazards.
- **Batch Quality Assurance Controls (`qcService.js`)**: Method Blanks, Analytical Duplicates with RPD %, Certified Reference Materials (CRMs) with Recovery %, automated batch pass/fail transitions, and managerial disposition overrides (`PROCEED_WITH_WARNING`).
- **Native Binary Spectral Parsers**: Direct binary parsing for Bruker OPUS, ASD FieldSpec, and Galactic SPC formats with auto-extraction of acquisition parameters.
- **Scheduled Escalation Engine (MAP-19)**: Background service monitoring unassigned work (>48h) and stalled work (>72h), alerting managers automatically.
- **Multi-Episode Analytical Tracking**: Distinct analytical passes for reopened samples, capturing reasons, timestamps, and multi-approval dates on Certificates of Analysis.

---

## [1.2.0] - 2026-08-15

### Added
- **Official Visual Rebrand**: Integrated the official illustrated SoilFER logo across desktop, mobile headers, sidebar, and reports.
- **Official Resource Partner Badges**: Added official vector assets for the US Department of State ($30M grant) and Japan MOFA/ODA ($6M grant) with direct institutional portal links.
- **Ambient Soil Lab Backgrounds**: Implemented 4 authentic soil laboratory scenes (FTIR DRIFTS spectroscopy, Olsen P extraction shaker, standard 2mm sieving, and precision weighing station) with smooth 60fps GPU-accelerated CSS Ken Burns crossfade.
- **About SoilFER Portal**: Created dedicated public institutional portal detailing the global programme, US and Japan donor grants ($36M+), VACS framework, and LIMS role.
- **Automated SSL Pipeline**: Automated renewal system and health monitoring pipeline on production servers.

---

## [1.1.0] - 2026-06-10

### Added
- **Public Certificate Reports Engine**: Complete public report generation with token-based cryptographic verification URLs for farmers and agronomists.
- **Multi-Sample Walk-In Intake**: Enhanced walk-in intake modal and batch QR barcode scanning for incoming field samples.
- **KoboToolbox Multi-Project Sync**: Integrated dynamic project code binding for automated field survey intake.
- **Manager Review Workflows**: Role-based approval and rejection workflows for lab managers with audit justifications.

---

## [1.0.0] - 2026-03-01

### Added
- **3D Cesium Geospatial Workflow Map**: Interactive 3D globe displaying global field sampling coordinates and analytical progress.
- **FTIR & MIRS Spectral Library**: Raw spectral curve viewer, baseline correction, and dry spectroscopy data store.
- **GLOSOLAN Quality Assurance Foundation**: Implemented blind blank validation, duplicate precision checks, and CRM tracking.
- **Multilingual Localization**: Full internationalization support for English, Spanish, Latin American Spanish, French, and Portuguese.
- **Role-Based Access Control**: Granular permissions for Technicians, Lab Managers, Sample Reception, and Super Administrators.
- **Database Engine**: Type-safe relational model with SQLite / Better-SQLite3 and Prisma ORM.

---

## [0.9.0] - 2025-12-15

### Added
- **Beta Pilot Deployments**: Field testing at National Reference Soil Laboratories in Zambia, Honduras, and Guatemala.
- **Soil Wet Chemistry Core Schema**: Data models for routine soil parameters (pH, EC, SOC, Total N, Available P, Exchangeable Bases, CEC, Texture).
- **Spreadsheet Pipelines**: CSV and Excel batch import/export pipelines for legacy laboratory datasets.

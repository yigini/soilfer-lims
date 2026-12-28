import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';
import {
    ArrowLeft, ExternalLink, Code2, Database, Globe, Map, BarChart3, Shield, FileText,
    Palette, Zap, TestTube2, Camera, BookOpen, Package, Server, Layout, Layers,
    CheckCircle, CheckCircle2, Heart, History, Tag, GitCommit, Sparkles, Cpu, Terminal
} from 'lucide-react';

const techStack = [
    {
        category: 'Frontend Architecture',
        icon: Layout,
        color: 'from-blue-500 to-cyan-500',
        items: [
            { name: 'React', version: '18.3', url: 'https://react.dev', icon: '⚛️', desc: 'Core reactive component library for modern user interfaces' },
            { name: 'React Router', version: '7.18.4', url: 'https://reactrouter.com', icon: '🧭', desc: 'Declarative client-side routing and protected view guards' },
            { name: 'Vite', version: '5.x', url: 'https://vitejs.dev', icon: '⚡', desc: 'Next-generation ES module bundler and ultra-fast dev server' },
            { name: 'Tailwind CSS', version: '3.4', url: 'https://tailwindcss.com', icon: '🎨', desc: 'Utility-first styling with custom dark-mode & glassmorphism' },
            { name: 'Lucide React', version: '0.344', url: 'https://lucide.dev', icon: '✨', desc: 'Comprehensive, accessible SVG iconography' },
            { name: 'Recharts', version: '2.12', url: 'https://recharts.org', icon: '📊', desc: 'High-performance SVG chart visualizations for spectral & QA data' },
        ]
    },
    {
        category: 'Geospatial & 3D Mapping',
        icon: Globe,
        color: 'from-emerald-500 to-teal-500',
        items: [
            { name: 'CesiumJS', version: '1.124', url: 'https://cesium.com', icon: '🌍', desc: '3D geospatial globe with real-time terrain, satellite imagery & coordinate projection' },
            { name: 'Cesium Ion', url: 'https://cesium.com/ion', icon: '🛰️', desc: 'Tiled 3D world terrain and global elevation data services' },
            { name: 'Leaflet', version: '1.9', url: 'https://leafletjs.com', icon: '🗺️', desc: 'Lightweight 2D interactive mapping for field sampling sites' },
            { name: 'React Leaflet', version: '4.2', url: 'https://react-leaflet.js.org', icon: '📍', desc: 'React component bindings for layered GIS maps' },
            { name: 'Esri World Imagery', url: 'https://www.esri.com', icon: '🌎', desc: 'High-resolution global satellite basemap tiles' },
            { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org', icon: '🗺️', desc: 'Open crowdsourced vector street and topographic map layers' },
        ]
    },
    {
        category: 'Backend & Services',
        icon: Server,
        color: 'from-violet-500 to-purple-500',
        items: [
            { name: 'Node.js', url: 'https://nodejs.org', icon: '💚', desc: 'JavaScript asynchronous event-driven server runtime' },
            { name: 'Express', version: '5.x', url: 'https://expressjs.com', icon: '🚀', desc: 'RESTful API gateway and middleware routing engine' },
            { name: 'JSON Web Tokens', url: 'https://jwt.io', icon: '🔑', desc: 'Stateless cryptographic token-based authentication (JWT)' },
            { name: 'bcrypt.js', url: 'https://github.com/dcodeIO/bcrypt.js', icon: '🔒', desc: 'Salted cryptographic hashing for credentials' },
            { name: 'Multer', url: 'https://github.com/expressjs/multer', icon: '📁', desc: 'Multipart/form-data middleware for spectral raw files & imports' },
        ]
    },
    {
        category: 'Database & Persistence',
        icon: Database,
        color: 'from-amber-500 to-orange-500',
        items: [
            { name: 'PostgreSQL', url: 'https://www.postgresql.org', icon: '🐘', desc: 'Enterprise ACID-compliant relational SQL database' },
            { name: 'Prisma ORM', version: '7.4.0', url: 'https://www.prisma.io', icon: '💎', desc: 'Type-safe database client, schema migrations & connection pooling' },
            { name: 'SQLite / Better-SQLite3', url: 'https://github.com/WiseLibs/better-sqlite3', icon: '📦', desc: 'High-speed embedded database engine for offline/local field deployments' },
        ]
    },
    {
        category: 'Field Data & Interoperability',
        icon: Camera,
        color: 'from-pink-500 to-rose-500',
        items: [
            { name: 'KoboToolbox API', url: 'https://www.kobotoolbox.org', icon: '📋', desc: 'Open-source field survey sync connector for sample collection intake' },
            { name: 'PapaParse', version: '5.5', url: 'https://www.papaparse.com', icon: '📄', desc: 'High-speed CSV batch parser for soil analytical datasets' },
            { name: 'SheetJS (xlsx)', version: '0.20.3', url: 'https://sheetjs.com', icon: '📊', desc: 'Excel spreadsheet generation, batch export, and matrix parsing' },
            { name: 'jsPDF & AutoTable', version: '4.0', url: 'https://github.com/parallax/jsPDF', icon: '📑', desc: 'Automated ISO-compliant Certificate of Analysis PDF generation' },
            { name: 'html5-qrcode', url: 'https://github.com/mebjas/html5-qrcode', icon: '📷', desc: 'Camera barcode and QR code scanner for sample tube intake' },
        ]
    },
    {
        category: 'DevOps, Security & QA',
        icon: Shield,
        color: 'from-green-500 to-lime-500',
        items: [
            { name: 'Docker Compose', url: 'https://www.docker.com', icon: '🐳', desc: 'Multi-stage containerized architecture and deployment orchestration' },
            { name: 'Let\'s Encrypt / Certbot', url: 'https://letsencrypt.org', icon: '🔐', desc: 'Automated TLS/SSL encryption and renewal pipeline' },
            { name: 'Jest & SuperTest', url: 'https://jestjs.io', icon: '🧪', desc: 'Automated API endpoint integration and unit testing framework' },
            { name: 'ESLint', version: '8.x', url: 'https://eslint.org', icon: '🔍', desc: 'Static code analysis and code consistency enforcement' },
        ]
    },
];

const changelog = [
    {
        version: 'v1.29.1',
        date: 'December 28, 2026',
        tag: 'Samples page summary table for fast first-open performance',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Samples page opens in about 4 seconds on large projects, including the first open after the server has been idle, by reading a small trigger-maintained summary table instead of every sample\'s field data (#643).'
        ]
    },
    {
        version: 'v1.29.0',
        date: 'December 28, 2026',
        tag: 'Samples page speed & 29 UX audit fixes across mobile, reception, certificates and sign-in',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Samples page reads large metadata columns once per change instead of nine times per list load, making Expected Arrivals much faster on large Kobo projects (#641).',
            'Public assets and bootstrap data are gzip-compressed, sign-in stays usable while language packs load, keyboard password recovery works, and fresh installs serve the recommended Help guide (#647).',
            'Fixed all 29 UX audit findings across lab records (#642), mobile equipment/inventory & small stock balances (#644), Strict practice checks / auditor staffing / A4 print cards (#645), phone navigation & controls (#646), reception & drying (#648), report release (#649), and certificate PDF formulas / share links / export search (#650).'
        ]
    },
    {
        version: 'v1.28.2',
        date: 'December 27, 2026',
        tag: 'Samples page performance fix for large Kobo projects',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Samples page opens quickly again on projects with many Kobo records: the swapped site ID check no longer compares every record pairwise, and concurrent page loads share a single check.'
        ]
    },
    {
        version: 'v1.28.1',
        date: 'December 25, 2026',
        tag: 'Certificate of Analysis spectroscopy section & light-theme side menu contrast',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Certificate of Analysis now states accepted Vis-NIR and MIR acquisitions in a dedicated Spectroscopy section (technique and method, measured quantity, instrument, date recorded, and number of spectra) on screen and in the PDF in the report language, marking added or replaced spectroscopy in amended reports while leaving already-issued reports unchanged.',
            'Side menu active-page text now stays readable under the cursor across the light themes.'
        ]
    },
    {
        version: 'v1.28.0',
        date: 'December 24, 2026',
        tag: 'Spectra export with chemistry, historical data import, spectra review queue & export limits',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Data Results can download approved spectra alongside sample chemistry ("CSV with spectra" and per-spectrum-kind Excel sheets with explicit Y-axis measured quantity and X-axis columns), shows "Partly accepted" samples and a "Spectral only" filter, and supports up to 5,000 samples per export.',
            'Historical data import now checks files upfront, saves every row, appears in the side menu, and displays imported values in Data Results marked Historical with an origin filter; Reports page exports refuse selections over 5,000 samples with a filter prompt.',
            'Spectral upload saves all samples from multi-sample CSV files (up to 50 MB); spectra waiting for review appear on the manager dashboard, task list, and Spectral Library "To review" filter; spectral screens, analyses table, and assignment notices follow the chosen language.',
            'Sample Reception returns to its first screen when chosen again in the menu (prompting if there is unsaved work), and client/server dependencies were updated for axios and semver advisories.'
        ]
    },
    {
        version: 'v1.27.1',
        date: 'December 22, 2026',
        tag: 'Kobo sync memory fix',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'The scheduled Kobo sync no longer loads the full metadata of every sample in the project, which made the server run out of memory and restart in 1.27.0.'
        ]
    },
    {
        version: 'v1.27.0',
        date: 'December 22, 2026',
        tag: 'Order amendments adding analyses, Kobo validation sync, Data Results & spectral upload fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Order amendments can now add analyses to an approved sample (reopening only for the new work while keeping accepted results and the issued report intact), with manager notifications and a home-page "Amendments to authorise" queue.',
            'Kobo import now follows the Validation column and "sampling succeeded", hides withheld Expected samples until re-approved, and applies or flags post-import Kobo edits.',
            'Data Results now shows one row per sample with a status filter; Spectral upload reports refused, skipped and QC-failed files truthfully instead of false "Success"; Samples CSV export matches the current list view and filters.',
            'Updated server runtime dependencies (papaparse and mysql2) to resolve high-severity advisories.'
        ]
    },
    {
        version: 'v1.26.1',
        date: 'December 18, 2026',
        tag: 'Auto-close Not in Kobo on regular Kobo sync and faster box checks',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'A regular Kobo sync now stores field data and closes the "Not in Kobo" flag automatically when a matching Kobo record arrives for the same project and lab (keeping hand-entered values and logging SAMPLE_NOT_IN_KOBO_RESOLVED).',
            'Approved samples are never modified by sync; the Kobo record is noted on the open flag (SAMPLE_NOT_IN_KOBO_RECORD_NOT_APPLIED) so a lab manager can apply it via an amendment.',
            'Box reception now checks all sample IDs in one or two queries instead of one per ID, making large boxes faster.'
        ]
    },
    {
        version: 'v1.26.0',
        date: 'December 17, 2026',
        tag: 'Register bags not in Kobo, box reception fixes and profile-grouped results export',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Reception can register a bag not in Kobo with a reason (logged as SAMPLE_REGISTERED_NOT_IN_KOBO) and a blue "Not in Kobo" badge in Samples; projects can optionally require a lab manager.',
            'Samples → Expected arrivals now opens box reception for samples awaiting arrival, blocks work assignment before reception, and opens Check Kobo records directly for flagged expected samples.',
            'Data Results adds exports grouped by analytical profile (method and unit per column plus a Methods sheet), field location in the table, and project/profile filters.',
            'Lab managers can undo intake for accepted samples or move a sample to another project with a reason; includes box reception layout/validation fixes, lab names instead of IDs, and removal of the false pre-acceptance discrepancy warning.'
        ]
    },
    {
        version: 'v1.25.0',
        date: 'December 12, 2026',
        tag: 'Faster restarts, plain first-login password screen and Kobo import fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Restarts skip already-completed start-up installers when code, schema and markers are unchanged (readiness gate still runs; LIMS_FULL_STARTUP_CHECKS=1 forces a full run).',
            'Users who must change their password now see only the password form, with nothing loading behind it.',
            'Kobo import creates samples only for collected depths (D1 topsoil, D2 subsoil) and recognises bag photos by question name or project setting.',
            'Check Kobo records adds "Correct the site ID", one-step cross-site sticker swap, "Re-read field data from Kobo", error export, a Reception card, a Samples filter/badge, automatic duplicate hold release, and an optional lab-manager approval setting.'
        ]
    },
    {
        version: 'v1.24.0',
        date: 'December 10, 2026',
        tag: 'Check Kobo records: ID errors first and one-step topsoil/subsoil swap',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Check Kobo records now puts ID errors (same ID twice, wrong -T/-S suffix, ID not matching the site) first.',
            'Added a one-step fix when a topsoil and subsoil bag have their IDs swapped.',
            'A bag missing only its photo no longer blocks reception by default (a project can turn that back on under "Sample IDs from Kobo").'
        ]
    },
    {
        version: 'v1.23.0',
        date: 'December 8, 2026',
        tag: 'Check Kobo records before reception',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'New Reception > Check Kobo records page: one row per Kobo record with ID checks, the bag photo, and the site ID under the sample ID.',
            'Reception can correct an ID, mark a bag submitted twice or not sampled, or confirm it, with a reason and an audit entry; corrections export as CSV.',
            'On SoilFER projects, bags with a Kobo record to check cannot be received until it is fixed or confirmed (can be switched off per project).',
            'The field data card on the sample page is now translated.'
        ]
    },
    {
        version: 'v1.22.0',
        date: 'December 7, 2026',
        tag: 'One-line server install/update scripts and held samples in Samples list',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Added one-line install and update scripts (install.sh, update.sh and lims-backup.sh) for new servers.',
            'Held samples are now highlighted in the Samples list with a badge, a quick filter chip and a count.'
        ]
    },
    {
        version: 'v1.21.3',
        date: 'December 7, 2026',
        tag: 'Simple-mode, certificate, status and display bug fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Certificates now include submitter surname, phone and crop, and evaluate EC interpretation bands in the result\'s unit.',
            'Added reversed-depth validation, enforced the auditor gate on report release, added sample names to notifications, and made try and QC states truthful.',
            'Fixed Simple-mode screens and display issues across collection dates, field data labels and related views.'
        ]
    },
    {
        version: 'v1.21.2',
        date: 'December 7, 2026',
        tag: 'Unified instrument type and criticality list',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'The Register form, equipment import and bench readiness now share one list of instrument types and criticalities.',
            'Existing STANDARD instruments are read as NON_CRITICAL so unconfigured instruments are no longer left out of bench runs.',
            'Invalid instrument types or criticalities now return a clear error naming the accepted values.'
        ]
    },
    {
        version: 'v1.21.1',
        date: 'December 6, 2026',
        tag: 'Unrequested spectra policy, Spectral Library filter and assignment reasons',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Added a per-lab "Refuse spectra nobody requested" policy (on by default) and a "Not linked" filter with one-click task linking in the Spectral Library.',
            'Technician uploads of unrequested spectra are refused with a manager notification, while managers can keep unrequested scans with a recorded reason and automatic analysis order update.',
            'Work assignment refusals now explain the exact sample state reason and no longer show a false success message.'
        ]
    },
    {
        version: 'v1.21.0',
        date: 'December 5, 2026',
        tag: 'Certificate extras, SoilFER catalogue and audit fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Certificates now support accreditation details, soil texture class, measurement uncertainty, and client language.',
            'Updated the SoilFER analysis catalogue, added "Assigned to" on Samples, and improved the setup wizard analyses box, finished-step navigation, and invite checks.',
            'Simple mode checks pH references by distance (0.3 pH units) and makes the auditor step a lab setting; includes five reported bug fixes and wave 1 audit fixes.'
        ]
    },
    {
        version: 'v1.20.0',
        date: 'December 3, 2026',
        tag: 'Simple mode workbench and auditor approval',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Simple labs get role-specific navigation and can assign work directly or share it on a workbench for analysts to claim.',
            'Simple labs skip recording drying and grinding for eligible work and do not need a separate reception role in setup.',
            'An auditor must approve manager-approved samples before reports are generated in simple labs.'
        ]
    },
    {
        version: 'v1.19.0',
        date: 'December 2, 2026',
        tag: 'Setup wizard, box reception and lab fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Setup wizard adds a sample code preview, QC numbers, a guided practice sample, and smoother fresh-install setup with automatic switch-on for new labs.',
            'Receive a box now supports per-bag sampling date and land use.',
            'Fixes wizard team refresh, sample delete messages, Open worksheet, analysis packages, spectral quantity help, and equipment registration, plus a ws security update.'
        ]
    },
    {
        version: 'v1.18.0',
        date: 'November 30, 2026',
        tag: 'Project reception and lab setup',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Start delivery-box intake from a project, choose samples awaiting arrival, and apply per-project Kobo layer depths where needed.',
            'Choose the lab’s analyses and methods, configure its reception packages, and finish setup in the wizard.',
            'Reload older tabs when another tab changes the signed-in account.'
        ]
    },
    {
        version: 'v1.17.0',
        date: 'November 30, 2026',
        tag: 'Lab setup and Kobo reception',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'A full-screen setup wizard opens for managers when a lab has work left before the first real sample.',
            'Kobo sync explains sample ID ownership conflicts, and Reception preserves mapped depths and explains duplicate-ID holds.',
            'The QR scanner starts the camera directly and offers photo scanning. Updated Help covers setup and Kobo in five languages.'
        ]
    },
    {
        version: 'v1.16.5',
        date: 'November 27, 2026',
        tag: 'Kobo end-to-end fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Link a Kobo form directly to an existing project and automatically add the Kobo destination lab to new projects.',
            'Show clear reasons instead of a generic authorization error, and report submissions with unrecognised fields so they are read again instead of silently skipped.',
            'Restart submission reading when changing the linked Kobo form and show a full summary after Sync Now.'
        ]
    },
    {
        version: 'v1.16.4',
        date: 'November 27, 2026',
        tag: 'Kobo connection fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Refresh the Kobo status badge when a connection is enabled or disabled.',
            'Set the Kobo server URL on New project and update the server, form or token in Connection settings.',
            'Show a clear reason when Sync Now fails.'
        ]
    },
    {
        version: 'v1.16.3',
        date: 'November 26, 2026',
        tag: 'Workbench Guard, Manifest Import, Storage Locations and Catalogue Alignment',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Stop the Workbench from opening an unrelated sample when a technician has no assigned work on the requested sample, and disable unreachable Workbench links with a clear reason.',
            'Support drag-and-drop manifest uploads and exact-alias column matching for coordinates and top/bottom depths.',
            'Display all walk-in sample reception metadata (including 0 depths and No values), add a central Locations tab on Inventory with Default location on items, and clarify required fields in the storage movement dialog.',
            'Label the public report PDF button in all five languages, update Manual wording and menu table order, and ship with the 1.16.2 fixes, Effect dependency update, and catalogue alignment.'
        ]
    },
    {
        version: 'v1.16.2',
        date: 'November 26, 2026',
        tag: 'Workbench, Spectra and Sample Workflow Fixes',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Record repeat measurements even when the repeated value equals the previously rejected reading.',
            'Show confirmed preparation evidence in the sample workspace and stop completed preparation rows from being confirmed twice.',
            'Limit sample deletion to intake statuses with clear guidance to use Undo intake for accepted samples.',
            'Require a physical quantity on spectrum uploads, enforce it in batch approval, show "Not confirmed" instead of guessing in the viewer, and update Prisma\'s Effect dependency.'
        ]
    },
    {
        version: 'v1.16.1',
        date: 'November 18, 2026',
        tag: 'Report Printing and Certificate Details',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Download the selected saved report PDF and print the complete document without the surrounding app.',
            'Keep approval-time names, dates, recorded methods and result qualifiers in new certificates while preserving older reports.',
            'Return clear nonblocking warnings for missing approver or issuer names.',
            'Match Manual menu paths to the screens and explain practice sample numbering; remove an unused methods editor.'
        ]
    },
    {
        version: 'v1.16.0',
        date: 'November 15, 2026',
        tag: 'Inventory Imports and Everyday Help',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Preview and import inventory or equipment spreadsheets with clear row reports and existing laboratory rules.',
            'Read seven new Help guides in five languages, with complete Portuguese wording and a short manager summary.',
            'Use translated stock, custody, worksheet and review messages without the corrected page crashes.',
            'Export equipment status and current readiness and receive clear calibration-date errors.'
        ]
    },
    {
        version: 'v1.15.0',
        date: 'November 14, 2026',
        tag: 'Technician Instrument and Stock Records',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Technicians can record instrument checks and prepare reagent or standard lots for their laboratory.',
            'Laboratory settings choose manager sign-off for technician instrument events and initial quarantine for prepared lots.',
            'Instruments awaiting acceptance stay out of Ready while their last accepted dates remain visible.',
            'New event choices, sign-off messages and prepared-lot guidance cover all five screen languages.',
        ],
    },
    {
        version: 'v1.14.1',
        date: 'November 14, 2026',
        tag: 'Inventory Dialogs',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'New inventory items start with a clear form and no old error after create or cancel.',
            'Add Item, Receive Stock and lot actions use the selected language across all five screen languages.',
        ],
    },
    {
        version: 'v1.14.0',
        date: 'November 14, 2026',
        tag: 'Launch Guides and Workbench Languages',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'New and reset accounts can complete the required password update without crashing; the command-line reset guide matches the current app.',
            'An optional Manual link and a shared default support contact help staff find guidance; an empty Manual setting hides the link.',
            'Older duplicate Help guides stay available by direct link while lists and search show the current guides.',
            'Workbench queues, numeric entry, review handoff and confirmation logs cover all five languages.',
            'Repeatable fictional practice data and French and Portuguese guide pictures support first-day exercises.',
        ],
    },
    {
        version: 'v1.13.1',
        date: 'November 13, 2026',
        tag: 'First-Day Guidance and Policy Editing',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'First-day guides and Help v1.4.1 explain reception, assignment, batch submission and separate review in the right order.',
            'Bench PIN instructions use 4 to 8 digits and the Workbench PIN dialog across all five Help languages.',
            'Policy editors stay beside their setting, with visible reason requirements, scope explanations and unsaved-change warnings.',
        ],
    },
    {
        version: 'v1.13.0',
        date: 'November 11, 2026',
        tag: 'Everyday Laboratory Work',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Bulk work assignment and laboratory pickers make reception and staff setup easier; new installs receive the starter analysis catalogue.',
            'Everyday labels, administration pages and Help v1.4.0 cover all five screen languages, with practical role guides and test materials.',
            'Bench PIN setup, the sign-in language selector and administration navigation are clearer; laboratory creation defaults to Super Administrators.',
            'Delivery box errors identify each affected row and sample; sample IDs remain unique across the system.',
            'Quality-control run options use the laboratory reference catalogue, closed-batch repeats use the final quality decision, and scientific retests retain earlier evidence.',
            'Runtime libraries, HTTPS installation guidance, neutral examples and project preview confirmation are updated.',
        ],
    },
    {
        version: 'v1.12.2',
        date: 'October 25, 2026',
        tag: 'Transaction Handling',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Transaction checks preserve the caller transaction and QC audit identity across supported Prisma client capabilities.',
        ],
    },
    {
        version: 'v1.12.0',
        date: 'October 24, 2026',
        tag: 'Installation and Access Updates',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Laboratory access checks cover operational routes, with safer installation and initial-password defaults.',
            'Account sign-in uses durable backoff and configurable password rules.',
            'Browser scripts use a tighter policy, and WebSocket credentials travel in the upgrade header.',
        ],
    },
    {
        version: 'v1.11.0',
        date: 'October 22, 2026',
        tag: 'Image Access and Library Updates',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Field and intake photographs use scoped viewing links while preserving recorded photo paths.',
            'Production libraries are refreshed for navigation, spreadsheet import/export and database access.',
        ],
    },
    {
        version: 'v1.10.3',
        date: 'October 20, 2026',
        tag: 'Desktop Samples Filter Layout',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Samples quick filters stay in one scrolling row, search keeps a usable width, and desktop controls wrap before they get squeezed, including Spanish with the sidebar open.',
        ],
    },
    {
        version: 'v1.10.2',
        date: 'October 19, 2026',
        tag: 'Mobile Queue and Sample Layouts',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Manager Queue tabs scroll without overlapping; Samples quick filters wrap and lifecycle stages scroll within their card on narrow screens.',
        ],
    },
    {
        version: 'v1.10.1',
        date: 'October 19, 2026',
        tag: 'Temporary Schema Review Copy Cleanup',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Temporary database copies used by read-only schema reviews are removed after the final reader finishes; original file hash evidence stays in the review result.',
        ],
    },
    {
        version: 'v1.10.0',
        date: 'October 19, 2026',
        tag: 'Laboratory Intake Rules and Audit Catch-up',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Laboratories configure reception observations and sample context; arrival stays pending until final acceptance requirements are answered.',
            'Walk-in sampling depth is optional by default, matching the server rules used for project intake.',
            'Catch-up release notes cover the shipped result, QC, workbench, preparation, custody, reporting and QA changes since 1.9.0 (#182–#217, #261).',
        ],
    },
    {
        version: 'v1.9.0',
        date: 'October 5, 2026',
        tag: 'Workflow State Integrity',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Sample and work changes validate legal transitions, laboratory access and concurrent edits, with an audit trail.',
            'Laboratories configure gate verification; preparation reversions preserve results and require manager clearance before release.',
            'Final samples require the forthcoming amendment workflow, and incomplete or interrupted upgrades keep the lab from serving.',
        ],
    },
    {
        version: 'v1.8.0',
        date: 'October 4, 2026',
        tag: 'Atomic Intake',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Arrival records custody; acceptance validates the checklist and commits sample codes, work and orders together.',
            'Laboratories control consignment numbering, and undeclared delivery counts remain unknown.',
            'Duplicate work is retained with manager audit evidence and continues to count in safety checks.',
        ],
    },
    {
        version: 'v1.7.0',
        date: 'October 4, 2026',
        tag: 'Atomic Sample Numbering',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Each laboratory controls sample-code format and yearly or continuous numbering.',
            'Concurrent intake allocates unique codes atomically with the sample write.',
            'Historical codes and previous work-item lab values are retained by an audited dry-run back-fill.',
        ],
    },
    {
        version: 'v1.6.1',
        date: 'October 4, 2026',
        tag: 'UUID and Transaction Integrity',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'New work, result, QC and audit identifiers use UUIDs, including bulk writes.',
            'Texture results commit atomically with their source fractions and supersede only the same replicate.',
            'Legacy imports preserve prior results through atomic supersession; a read-only diagnostic reports duplicate-current groups.',
        ]
    },
    {
        version: 'v1.6.0',
        date: 'October 2026',
        tag: 'Laboratory Policy Settings (Audit 1.0)',
        badgeColor: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
        changes: [
            'Laboratories can choose Strict, Basic or Advisory defaults and record reasoned overrides by analysis and method, with effective sources and change history.',
            'Managers can edit Policies; every laboratory role can read them. QC evaluations, exports and reports retain their policy version.',
            'Number-format changes share one service and an atomic rollback copy. The additive migration preserves original settings and historical analytical records.'
        ]
    },
    {
        version: 'v1.5.0',
        date: 'October 2026',
        tag: 'Data Exchange (OpenNSIS / GloSIS), Audit Phase 0 Hardening & Canonical Policy',
        badgeColor: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
        changes: [
            'National SIS & GloSIS Exchange Connector (Issue #140, PR #158): Machine-to-machine data exchange compatibility with OpenNSIS (ISO 28258), exposing profileCode, depth horizons, and 503 exchange eligibility guards.',
            'Technician Workbench Ergonomics (Audit Phase 0, Issue #173): Fixed mobile card view prop forwarding in SingleSampleEditor, resolved instrument-required deadlock in inspector, enabled keyboard column navigation, and purged fabricated QC form defaults.',
            'Batch QC Hardening & LOQ Guard (Audit Phase 0, Issue #177): Stricter duplicate RPD precision checks guarding against zero/negative means and near-LOQ mathematical distortion with absolute difference thresholds.',
            'Report Truthfulness & Monotonic Versioning (Audit Phase 0, Issues #170, #171): Enforced strict monotonic report numbering (RPT-*-vN), automatic atomic supersession of older report versions, and audit disclaimers on manager overrides.',
            'Intake Integrity (Audit Phase 0, Issue #174): Batch intake stops inventing default sample mass and moisture, preserving authentic field arrival conditions.',
            'Shared Number & Decimal Parsing (Audit Phase 0, Issue #176): Unified locale-aware decimal parsing supporting both dot and comma notations across all results entry paths.',
            'Canonical Semantic Versioning Policy: Established VERSIONING.md, unified client and server versions at v1.5.0, with dynamic build-time injection (__APP_VERSION__) and server /api/version endpoints.'
        ]
    },
    {
        version: 'v1.4.0',
        date: 'September 2026',
        tag: 'Sample Reception Rework & Chain of Custody (RC-01 - RC-20)',
        badgeColor: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
        changes: [
            'Received Mass & Analytical Sufficiency (RC-01): Live mass sufficiency gauge checking ordered tests plus 100g retention buffer with explicit shortfall override tracking (MASS_DEFICIT_OVERRIDE).',
            'Arrival Conditions & Evidence (RC-02, RC-03): Moisture on arrival states (Dry/Moist/Wet/Saturated), foreign material inclusion chips, and photographic upload pipeline for non-conformance documentation.',
            'Duplicate & Re-Submission Detection (RC-04): Prior receipt alerts on duplicate field IDs with explicit authorized re-submission confirmation.',
            'Universal Geodesy & Offline Boundaries (RC-05, RC-08): Parsing Decimal Degrees, DMS, and UTM with Zone/Hemisphere; reverse geocoding proxy with offline boundary fallback.',
            'Positional Uncertainty & Geometry (RC-06, RC-07, RC-10, RC-11): Evidence-derived location confidence resisting unevidenced HIGH claims; 40km spatial outlier detection; composite radius and numeric depth cm intervals.',
            'Consignments & Batch Intake (RC-12 to RC-15): Consignment entity model with waybill tracking; per-sample exception modal (ACCEPTED vs REJECTED) with PARTIAL rollup; spreadsheet manifest import wizard (CSV/XLSX) with automatic column mapping.',
            'Hardware Wedge Mode & Audio Cues (RC-16): Sub-millisecond scanner input handling, auto-refocus loop, and client-side synthesized Web Audio API sound feedback.',
            'Offline Thermal Label Printing (RC-17): 100% offline client-side vector QR thermal label printing for sample bags (101x54mm) and cryovials (50x25mm) with continuous roll printing.',
            'Distinct RECEIVED_REJECTED State & Custody (RC-19): Distinct non-conformance lifecycle state excluding rejected samples from expected backlog; immutable physical handover custody metadata with courier tracking and officer counter-signatures.',
            'Comprehensive Contract Regression Suite (RC-20): 18-contract automated regression test suite ensuring full contract integrity across all reception criteria.'
        ]
    },
    {
        version: 'v1.3.0',
        date: 'September 2026',
        tag: 'Operations Engine, Spectral Rebuild & Workflow Integrity',
        badgeColor: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800',
        changes: [
            'Sample Detail & Operations Reconciliation (Vol. XIII): Implemented 3-way analysis reconciliation (delete unstarted, waive in-progress with mandatory audit reasons, prevent deletion of result-bearing work).',
            'Sample-Bound Lab Isolation: Enforced strict sample-level custody checks blocking cross-laboratory work assignment for all roles (including Super Admin).',
            'Prerequisite Gate Enforcement: Server-side validation (HTTP 412) requiring sample preparation completion before starting work or entering results.',
            'Native Binary Spectral Parsers: Direct binary parsing for Bruker OPUS, ASD FieldSpec, and Galactic SPC formats with auto-extraction of acquisition parameters.',
            'Scheduled Escalation Engine (MAP-19): Background service monitoring unassigned work (>48h) and stalled work (>72h), alerting managers automatically.',
            'Multi-Episode Analytical Tracking: Distinct analytical passes for reopened samples, capturing reasons, timestamps, and multi-approval dates on Certificates of Analysis.',
            'Declarative Deployment Profiles: Multi-lab configuration engine supporting SoilFER 7-lab reference setup and standalone deployments.',
            'GLOSOLAN Metrology & QA Engine: ISO 13528 proficiency testing evaluation, batch QC disposition flagging, and full result provenance tracking (MEASURED, DERIVED, IMPORTED).',
        ]
    },
    {
        version: 'v1.2.0',
        date: 'August 2026',
        tag: 'Visual Identity & Donor Integration',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Visual Rebrand: Integrated the official illustrated SoilFER logo across desktop, mobile headers, sidebar, and reports.',
            'Official Donor Badges: Added official vector assets for the US Department of State and Japan MOFA/ODA with direct portal links.',
            'Ambient Soil Lab Backgrounds: Implemented 4 authentic soil laboratory scenes (FTIR DRIFTS spectroscopy, Olsen P extraction shaker, standard 2mm sieving, and precision weighing station) with smooth 60fps GPU-accelerated CSS Ken Burns crossfade.',
            'About SoilFER Page: Created dedicated public institutional portal detailing the global programme, US and Japan donor grants ($36M+), VACS framework, and LIMS role.',
            'SSL Certificate Renewal: Automated renewal system and health monitoring pipeline on production servers.',
        ]
    },
    {
        version: 'v1.1.0',
        date: 'June 2026',
        tag: 'Results Reporting & Intake Synchronization',
        badgeColor: 'bg-blue-100 dark:bg-blue-950 text-blue-800 dark:text-blue-300 border-blue-300 dark:border-blue-800',
        changes: [
            'Result Reports Engine: Complete public report generation with token-based cryptographic verification URLs for farmers and agronomists.',
            'Multi-Sample Reception: Enhanced walk-in intake modal and batch QR barcode scanning for incoming field samples.',
            'KoboToolbox Multi-Project Sync: Integrated dynamic project code binding for automated field survey intake.',
            'Manager Queue & Workflow Tracking: Role-based approval and rejection workflows for lab managers.',
        ]
    },
    {
        version: 'v1.0.0',
        date: 'March 2026',
        tag: 'Initial Production Release',
        badgeColor: 'bg-purple-100 dark:bg-purple-950 text-purple-800 dark:text-purple-300 border-purple-300 dark:border-purple-800',
        changes: [
            '3D Cesium Geospatial Workflow Map: Interactive 3D globe displaying global field sampling coordinates and analytical progress.',
            'FTIR & MIRS Spectral Library: Raw spectral curve viewer, baseline correction, and dry spectroscopy data store.',
            'GLOSOLAN Quality Assurance: Implemented blind blank validation, duplicate precision checks, and CRM tracking.',
            'Multilingual Support: Full internationalization support for English, Spanish, Latin American Spanish, French, and Portuguese.',
            'Role-Based Access Control: Granular permissions for Technicians, Lab Managers, Sample Reception, and Super Administrators.',
        ]
    },
    {
        version: 'v0.9.0',
        date: 'December 2025',
        tag: 'Beta & Pilot Deployments',
        badgeColor: 'bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-800',
        changes: [
            'Pilot deployments at National Reference Soil Laboratories in Zambia, Honduras, and Guatemala.',
            'Core database schema design for wet chemistry parameters (N, P, K, pH, EC, SOC, CEC, texture).',
            'CSV & Excel batch import/export pipelines for legacy laboratory datasets.',
        ]
    }
];

const TechStack = () => {
    const { t } = useLanguage();
    const [activeTab, setActiveTab] = useState('stack'); // 'stack' | 'changelog'

    return (
        <div className="max-w-6xl mx-auto pb-16 space-y-8 animate-in fade-in duration-500 font-sans">
            {/* Top Navigation */}
            <div className="flex items-center justify-between">
                <Link
                    to="/"
                    className="inline-flex items-center gap-2 text-sm text-sf-muted hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors group"
                >
                    <ArrowLeft size={16} className="group-hover:-translate-x-1 transition-transform" />
                    {t('common.back', 'Back to Dashboard')}
                </Link>
                <div className="flex items-center gap-3">
                    <Link
                        to="/about"
                        className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                        {t('nav.about', 'About SoilFER')} <ExternalLink size={12} />
                    </Link>
                </div>
            </div>

            {/* Header Banner */}
            <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-slate-900 via-gray-900 to-emerald-950 text-white p-8 md:p-12 shadow-xl border border-gray-800">
                <div className="relative z-10 space-y-4">
                    <div className="flex items-center gap-3">
                        <div className="p-2.5 bg-emerald-600 rounded-2xl text-white shadow-lg">
                            <Cpu size={26} />
                        </div>
                        <div>
                            <div className="flex items-center gap-3 flex-wrap">
                                <h1 className="text-3xl font-extrabold text-white tracking-tight">
                                    Technical Architecture & Release Log
                                </h1>
                                <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-bold bg-white/10 text-emerald-300 border border-emerald-400/30 shadow-sm">
                                    v{typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.5.0'}
                                </span>
                            </div>
                            <p className="text-emerald-200/80 text-sm font-medium mt-1">
                                SoilFER LIMS · Enterprise Laboratory Information Management System
                            </p>
                        </div>
                    </div>

                    <p className="text-gray-300 text-sm max-w-3xl leading-relaxed">
                        Built with a modular, cloud-ready stack engineered for high availability, ISO 17025 compliance,
                        3D geospatial visualization, and seamless integration with the FAO Global Soil Information System (GloSIS).
                    </p>

                    {/* Tab Switcher */}
                    <div className="flex items-center gap-2 pt-4 border-t border-gray-800">
                        <button
                            onClick={() => setActiveTab('stack')}
                            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${activeTab === 'stack' ? 'bg-emerald-600 text-white shadow-md' : 'bg-white/10 text-gray-300 hover:bg-white/20'}`}
                        >
                            <Code2 size={14} /> Technology Stack
                        </button>
                        <button
                            onClick={() => setActiveTab('changelog')}
                            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${activeTab === 'changelog' ? 'bg-emerald-600 text-white shadow-md' : 'bg-white/10 text-gray-300 hover:bg-white/20'}`}
                        >
                            <History size={14} /> Release History & Changelog
                        </button>
                    </div>
                </div>
            </div>

            {/* TAB 1: TECH STACK */}
            {activeTab === 'stack' && (
                <div className="space-y-8">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        {techStack.map((group) => (
                            <div
                                key={group.category}
                                className="bg-sf-surface rounded-3xl p-6 border border-gray-200/80 dark:border-gray-700 shadow-sm space-y-4"
                            >
                                <div className="flex items-center gap-3 pb-3 border-b border-sf-divider">
                                    <div className={`p-2 rounded-xl bg-gradient-to-r ${group.color} text-white shadow-sm`}>
                                        <group.icon size={18} />
                                    </div>
                                    <h3 className="font-bold text-base text-sf-text">
                                        {group.category}
                                    </h3>
                                </div>

                                <div className="space-y-3">
                                    {group.items.map((item) => (
                                        <div
                                            key={item.name}
                                            className="p-3 rounded-xl bg-sf-canvas/50 border border-sf-divider hover:border-emerald-300 dark:hover:border-emerald-700 transition-all flex items-start justify-between gap-3 group"
                                        >
                                            <div className="space-y-1 min-w-0">
                                                <div className="flex items-center gap-2">
                                                    <span className="text-base">{item.icon}</span>
                                                    <span className="font-bold text-sm text-sf-text">
                                                        {item.name}
                                                    </span>
                                                    {item.version && (
                                                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-gray-200 dark:bg-gray-700 text-sf-muted font-semibold">
                                                            {item.version}
                                                        </span>
                                                    )}
                                                </div>
                                                <p className="text-xs text-sf-muted leading-relaxed">
                                                    {item.desc}
                                                </p>
                                            </div>
                                            {item.url && (
                                                <a
                                                    href={item.url}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="text-gray-400 hover:text-emerald-600 dark:hover:text-emerald-400 p-1 flex-shrink-0 opacity-60 group-hover:opacity-100 transition-opacity"
                                                    title={`Visit ${item.name}`}
                                                >
                                                    <ExternalLink size={14} />
                                                </a>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* Architecture Overview Card */}
                    <div className="bg-gradient-to-br from-emerald-50 to-teal-50 dark:from-gray-800 dark:to-gray-800/80 rounded-3xl p-8 border border-emerald-200/60 dark:border-gray-700 shadow-sm space-y-4">
                        <div className="flex items-center gap-3">
                            <Layers size={22} className="text-emerald-700 dark:text-emerald-400" />
                            <h3 className="text-lg font-bold text-sf-text">
                                System Architecture & ISO 17025 Principles
                            </h3>
                        </div>
                        <p className="text-sm text-sf-muted leading-relaxed">
                            The SoilFER LIMS architecture adheres to the Global Soil Laboratory Network (GLOSOLAN) governance model. It guarantees strict chain-of-custody tracking from field sampling points (integrated with KoboToolbox mobile surveys) through wet-chemical extraction, automated spectrophotometry/titration, and FTIR diffuse reflectance spectroscopy. Results undergo cryptographic verification before entering National Soil Information Systems (NSIS).
                        </p>
                    </div>
                </div>
            )}

            {/* TAB 2: CHANGELOG & VERSIONING */}
            {activeTab === 'changelog' && (
                <div className="space-y-6">
                    <div className="relative border-l-2 border-emerald-500/30 dark:border-emerald-500/20 ml-4 md:ml-6 pl-6 md:pl-8 space-y-10">
                        {changelog.map((release) => (
                            <div key={release.version} className="relative space-y-3">
                                {/* Timeline Dot */}
                                <div className="absolute -left-[31px] md:-left-[39px] top-1.5 w-4 h-4 rounded-full bg-emerald-600 border-4 border-white dark:border-gray-900 shadow-md"></div>

                                <div className="flex flex-wrap items-center gap-3">
                                    <h3 className="text-xl font-black text-sf-text">
                                        {release.version}
                                    </h3>
                                    <span className={`text-xs font-bold px-3 py-0.5 rounded-full border ${release.badgeColor}`}>
                                        {release.tag}
                                    </span>
                                    <span className="text-xs text-sf-muted font-medium">
                                        {release.date}
                                    </span>
                                </div>

                                <div className="bg-sf-surface rounded-2xl p-5 border border-sf-divider shadow-sm space-y-2">
                                    <ul className="space-y-2">
                                        {release.changes.map((change, i) => (
                                            <li key={i} className="flex items-start gap-2.5 text-xs text-sf-muted leading-relaxed">
                                                <CheckCircle2 size={15} className="text-emerald-600 dark:text-emerald-400 mt-0.5 flex-shrink-0" />
                                                <span>{change}</span>
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

export default TechStack;

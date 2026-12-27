#!/bin/sh
set -e

cd /app/server

# If command arguments are passed (e.g. rehearsal, CLI tasks), execute them directly
if [ "$#" -gt 0 ]; then
    exec "$@"
fi

echo "╔═══════════════════════════════════════╗"
echo "║    SoilFER-LIMS Docker Entrypoint     ║"
echo "╚═══════════════════════════════════════╝"

# Auto-generate or load persistent JWT_SECRET if not provided or still default
if [ -z "$JWT_SECRET" ] || [ "$JWT_SECRET" = "please-change-this-secret" ]; then
    SECRET_FILE="prisma/.jwt_secret"
    if [ ! -d "prisma" ]; then
        SECRET_FILE=".jwt_secret"
    fi

    if [ -s "$SECRET_FILE" ]; then
        export JWT_SECRET=$(cat "$SECRET_FILE")
        echo "🔑 Loaded persisted JWT_SECRET from $SECRET_FILE"
    else
        GENERATED_SECRET=$(node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")
        if [ -z "$GENERATED_SECRET" ]; then
            echo "❌ FATAL: Failed to generate random JWT_SECRET." >&2
            exit 1
        fi
        printf "%s" "$GENERATED_SECRET" > "$SECRET_FILE"
        chmod 600 "$SECRET_FILE" 2>/dev/null || true
        export JWT_SECRET="$GENERATED_SECRET"
        echo "⚠ JWT_SECRET was not set — generated and securely saved persistent secret to $SECRET_FILE."
        echo "  This secret will persist across container restarts."
    fi
fi
if [ -z "$JWT_SECRET" ]; then
    echo "❌ FATAL: JWT_SECRET could not be determined." >&2
    exit 1
fi

# Ensure schema is available (volume mount may overlay prisma dir)
if [ ! -f prisma/schema.prisma ]; then
    echo "⚠ schema.prisma not found — copying from backup..."
    cp /app/server/.schema-backup/schema.prisma prisma/schema.prisma
fi

DB_FILE="prisma/dev.db"
SEED_FLAG="prisma/.seed_complete"
if [ ! -d "prisma" ]; then
    SEED_FLAG=".seed_complete"
fi
CATALOGUE_SEED_PENDING="${SEED_FLAG}.catalogue_pending"

# Guard existing installations: detect database state safely (Fail-Closed)
EXISTING_USERS=0
SCHEMA_READY=0
if [ -s "$DB_FILE" ]; then
    INSPECT_JSON=$(node -e '
        const Database = require("better-sqlite3");
        try {
            const db = new Database(process.argv[1]);
            const tableCheck = db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND name = ?").get("table", "User");
            if (!tableCheck) {
                console.log(JSON.stringify({ ok: true, schemaReady: false, userCount: 0 }));
            } else {
                const row = db.prepare("SELECT count(*) as count FROM User").get();
                console.log(JSON.stringify({ ok: true, schemaReady: true, userCount: row ? row.count : 0 }));
            }
            db.close();
        } catch (err) {
            console.error("FATAL: Database inspection failed:", err.message);
            process.exit(2);
        }
    ' "$DB_FILE")
    INSPECT_STATUS=$?

    if [ $INSPECT_STATUS -ne 0 ] || [ -z "$INSPECT_JSON" ]; then
        echo "❌ FATAL: Database inspection failed for $DB_FILE. Halting startup to prevent data corruption." >&2
        exit 1
    fi

    EXISTING_USERS=$(node -e 'const r = JSON.parse(process.argv[1]); console.log(r.userCount || 0);' "$INSPECT_JSON")
    SCHEMA_READY=$(node -e 'const r = JSON.parse(process.argv[1]); console.log(r.schemaReady ? 1 : 0);' "$INSPECT_JSON")

    if [ "$EXISTING_USERS" -gt 0 ] 2>/dev/null; then
        if [ -f "$CATALOGUE_SEED_PENDING" ] && [ ! -f "$SEED_FLAG" ]; then
            echo "FATAL: First-time catalogue setup did not complete. Review the initial seeding failure before starting the application." >&2
            exit 1
        fi
        touch "$SEED_FLAG" 2>/dev/null || true
    fi
fi

# Step 1: Initialize database schema if file is missing, empty, or schema is not ready
if [ ! -f "$DB_FILE" ] || [ ! -s "$DB_FILE" ] || [ "$SCHEMA_READY" -eq 0 ]; then
    echo "🌱 Initializing database schema with Prisma..."
    npx prisma db push
fi

# Step 2: Resumable initial seed (runs if not yet seeded and no users exist)
if [ ! -f "$SEED_FLAG" ] && [ "$EXISTING_USERS" -eq 0 ]; then
    echo "🌱 Seeding initial administrator and laboratory (${DEPLOYMENT_MODE:-local} mode)..."
    touch "$CATALOGUE_SEED_PENDING"
    node seed.js
    echo "Loading the standard analysis catalogue for this new installation..."
    if ! node seeds/units.js || ! node seeds/references.js || ! node seeds/catalogue.js --confirm; then
        echo "FATAL: First-time catalogue seeding failed. Startup stopped." >&2
        exit 1
    fi
    # Interface languages, so Branding's default-language list works at first sign-in (#534).
    if ! node seed_languages.js; then
        echo "FATAL: First-time language seeding failed. Startup stopped." >&2
        exit 1
    fi
    touch "$SEED_FLAG"
    rm -f "$CATALOGUE_SEED_PENDING"
fi

# Guarded: Only run prisma db push on existing databases if explicitly requested
if [ "$ALLOW_PRISMA_DB_PUSH" = "true" ] && [ "$EXISTING_USERS" -gt 0 ]; then
    echo "⚠ ALLOW_PRISMA_DB_PUSH=true detected: pushing database schema..."
    npx prisma db push 2>&1 || echo "⚠ Schema push had warnings (may be OK for existing databases)"
fi

# Guarded: Only run seed on existing databases if explicitly requested
if [ "$ALLOW_AUTO_SEED" = "true" ] && [ "$EXISTING_USERS" -gt 0 ]; then
    echo "🌱 ALLOW_AUTO_SEED=true detected: running seed..."
    node seed.js 2>&1 || echo "⚠ Seeding had warnings (may be OK)"
fi

# Start-up installers (Additive, Fail-Closed, Idempotent).
run_startup_installers() {
    # Versioned Lab Operations v3 Migration (Fail-Closed, Idempotent)
    echo "📦 Applying versioned lab operations v3 migration..."
    node scripts/migrate_lab_operations_v3.js --apply

    # User Appearance Preference Additive Migration (Fail-Closed, Idempotent)
    echo "📦 Applying appearance preference migration..."
    node scripts/migrate_appearance_preference.js

    # Project Templates and Policy Additive Migration (Fail-Closed, Idempotent)
    echo "📦 Applying project templates and policy migration..."
    node scripts/migrate_project_templates_and_policy.js

    # Sitewide Theme Library Additive Migration (Fail-Closed, Idempotent)
    echo "📦 Applying sitewide theme library migration..."
    node scripts/migrate_sitewide_theme_library.js

    # Mandatory workflow-state schema and guards (Additive, Fail-Closed, Idempotent)
    echo "📦 Installing workflow-state schema and guards..."
    node scripts/install_workflow_state_guards.js --apply

    echo "📦 Installing result attempt links..."
    node scripts/install_result_attempt_links.js --apply
    node scripts/install_sample_holds.js --apply
    echo "📦 Installing reference material catalogue..."
    node scripts/install_reference_materials.js --apply
    echo "📦 Installing versioned QC rules..."
    node scripts/install_qc_rules.js --apply

    # Existing QC evidence needs a reviewed, quiescent dry-run fingerprint. Never
    # approve a backfill automatically from the container's own dry-run output.
    echo "📦 Installing normalized QC runs..."
    if [ -n "${QC_RUN_PLAN_SHA256:-}" ]; then
        node scripts/install_qc_runs.js --apply --plan-sha256 "$QC_RUN_PLAN_SHA256"
    else
        node scripts/install_qc_runs.js --apply
    fi

    # #187 must complete before the independent #189 evidence extensions.
    echo "📦 Installing QC disposition scope guards..."
    node scripts/install_qc_gate_scope.js --db "${DATABASE_PATH:-/app/server/prisma/dev.db}" --apply

    # Install nullable PT evidence only. Legacy sigma/NCR backfill remains a
    # separate reviewed command; startup never approves its own backfill plan.
    echo "📦 Installing retained raw input column..."
    node scripts/install_result_raw_input.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing proficiency evidence..."
    node scripts/bootstrap_pt_nonconformity.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_result_equipment_evidence.js --db "${DATABASE_PATH:-$DB_FILE}" --apply

    echo "📦 Installing duplicate-marker prerequisite..."
    node scripts/install_workitem_uniqueness.js --db "${DATABASE_PATH:-$DB_FILE}" --apply

    echo "📦 Installing WorkAttempt execution evidence..."
    node scripts/install_work_attempt_contract.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing repeat and correction evidence..."
    node scripts/install_work_repeat_contract.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_closed_qc_repeat_membership.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing reported-value selection evidence..."
    node scripts/install_reported_value_selections.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing retained run reagent links..."
    node scripts/install_batch_reagent_lots.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing inactive calculation references and evidence guards..."
    node scripts/install_calculation_templates.js --db "${DATABASE_PATH:-$DB_FILE}" --apply

    echo "📦 Installing immutable result override requests..."
    node scripts/install_result_override_requests.js --db "${DATABASE_PATH:-$DB_FILE}" --apply

    echo "📦 Installing immutable cross-check evidence..."
    node scripts/install_cross_check_evaluations.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing immutable amendment requests, attempt links and report withdrawals..."
    node scripts/install_sample_amendment_authorisation.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_batched_amendment_membership.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing immutable report revision evidence..."
    node scripts/install_report_revisions.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing bench credential storage..."
    node scripts/install_bench_credentials.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing preparation record evidence..."
    node scripts/install_preparation_records.js --db "${DATABASE_PATH:-$DB_FILE}" --apply

    echo "📦 Installing retained instrument import templates and receipts..."
    node scripts/install_instrument_imports.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_sample_code_schema.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_sample_containers.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing canonical lab policy schema prerequisite..."
    node scripts/install_lab_policy_schema.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_control_charts.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_order_revisions.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_label_print_events.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_sample_custody.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    node scripts/install_signin_protection.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Installing the Samples page facts (filled in once for existing samples)..."
    node scripts/install_sample_list_facts.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
    echo "📦 Adding the SoilFER analysis catalogue update (#527)..."
    node scripts/install_catalogue_527.js --db "${DATABASE_PATH:-$DB_FILE}" --apply
}

# Faster start (#479): every installer re-checks the whole database, which takes
# minutes on a large one. Skip them only when (1) this database already finished
# them with this exact installer code, schema and markers
# (scripts/startup_installers_stamp.js) and (2) the server's read-only start-up
# readiness gate passes now, so data-dependent work (for example calculation
# references that a newly loaded catalogue makes installable) is never missed.
# Otherwise every installer runs as before. LIMS_FULL_STARTUP_CHECKS=1 forces a full run.
INSTALLER_DB="${DATABASE_PATH:-$DB_FILE}"
READINESS_LOG="${TMPDIR:-/tmp}/lims-startup-readiness.log"
SKIP_INSTALLERS=0
if [ "$ALLOW_PRISMA_DB_PUSH" != "true" ] && [ "$ALLOW_AUTO_SEED" != "true" ] \
    && node scripts/startup_installers_stamp.js check --db "$INSTALLER_DB"; then
    if LIMS_STARTUP_READINESS_ONLY=1 node index.js > "$READINESS_LOG" 2>&1; then
        SKIP_INSTALLERS=1
    else
        echo "Start-up readiness asked for the installers; running them all:"
        grep '"error"' "$READINESS_LOG" | tail -n 1 || true
    fi
fi
if [ "$SKIP_INSTALLERS" -eq 1 ]; then
    echo "⚡ Start-up installers already complete for this release and database: skipped."
else
    node scripts/startup_installers_stamp.js clear --db "$INSTALLER_DB" || true
    run_startup_installers
    node scripts/startup_installers_stamp.js record --db "$INSTALLER_DB" \
        || echo "⚠ Could not record the finished installers; the next start runs them again."
fi

# Start the server
echo "🚀 Starting SoilFER-LIMS..."
exec node index.js

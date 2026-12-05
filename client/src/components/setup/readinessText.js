// Plain-language words for the lab setup checks. The server sends a stable
// code and its numbers; every sentence a person reads lives in the translations.

const STEP_TITLES = {
    lab: 'Your lab',
    rules: 'Quality control',
    tests: 'Your analyses',
    instruments: 'Your instruments',
    referenceSoils: 'Control samples',
    team: 'Your team',
    connections: 'Field samples',
    tryIt: 'Labels',
    switchOn: 'Switched on'
};

const CHECK_TEXT = {
    LAB_NAME: ['Lab name: {name}', 'Give your lab its real name. It appears on every certificate.'],
    LAB_TIMEZONE: ['Time zone: {timezone}', 'Choose your time zone, so dates and times match the clock on your wall.'],
    SUPPORT_CONTACT: ['Staff know who to ask for help.', 'Add a support email, so staff know who to ask for help.'],
    LAB_LOGO: ['Your logo is on your certificates.', 'Add your logo to your certificates.'],
    RULE_SET_CHOSEN: ['You chose how strict quality control should be.',
        'Choose how strict quality control should be: relaxed while your team is learning, or strict like an ISO 17025 audit.'],
    ANALYSES_CHOSEN: ['Your lab runs {count, plural, one {1 analysis} other {# analyses}}.',
        'Tick the analyses your lab runs, so the system asks only about those.'],
    TEST_GROUP: ['{count, plural, one {1 analysis package is} other {# analysis packages are}} ready for reception.',
        'Make at least one analysis package, so reception can order analyses in one click.'],
    TEST_GROUP_NOT_ORDERABLE: ['The package "{name}" is ready.', 'The package "{name}" cannot be ordered yet. Open it to see what is missing.'],
    INSTRUMENT_LINKED: ['{test} has an instrument.', '{test} needs an instrument, but none is linked to it yet.'],
    INSTRUMENT_READY: ['{test} has a working, calibrated instrument.', 'The instrument for {test} is out of service or its calibration is overdue.'],
    INSTRUMENTS_ADDED: ['{count, plural, one {1 instrument is} other {# instruments are}} in use.',
        'Add your instruments and the date each one was last calibrated.'],
    CHECK_SOIL_VALUE: ['Your control sample has a known value for every analysis.',
        'Your control sample needs a known value for {count, plural, one {1 analysis} other {# analyses}}: {list}.'],
    CERTIFIED_SOIL_VALUE: ['Your certified reference material (CRM) has a value for every analysis.',
        'Your certified reference material (CRM) needs its certificate value for {count, plural, one {1 analysis} other {# analyses}}: {list}.'],
    PERSON_SIGNS: ['{count, plural, one {1 person checks and signs} other {# people check and sign}} results.',
        'Add a lab manager who checks and signs results.'],
    PERSON_RECEIVES: ['{count, plural, one {1 person receives} other {# people receive}} samples.',
        'Add the people who receive samples. For now only the manager can.'],
    PERSON_TESTS: ['{count, plural, one {1 person does} other {# people do}} the analyses.',
        'Add the people who do the analyses. For now only the manager can.'],
    PERSON_AUDITS: ['{count, plural, one {1 auditor gives} other {# auditors give}} the final OK before a report.',
        'Add an auditor. No report can be made until an auditor gives the OK. Or switch the auditor step off in Policies.'],
    EVERYONE_SIGNED_IN: ['Everyone has signed in and set their own password.',
        "{count, plural, one {1 person hasn't} other {# people haven't}} signed in yet. Send them their link again."],
    KOBO_CONNECTED: ['KoboToolbox is connected.', 'Connect your KoboToolbox form. The "Field samples" step of setup makes the project and the connection.'],
    KOBO_NOT_VERIFIED: ['KoboToolbox is connected.', 'KoboToolbox did not accept your connection details, so no field samples arrive yet. Correct them in the "Field samples" step of setup.'],
    LAB_SWITCHED_ON: ['The laboratory is switched on.', 'The laboratory is paused or closed. A network administrator switches it back on; until then reception cannot give a sample its code.'],
    NO_LABEL_PRINTER: ["Your lab doesn't print labels.", "Your lab doesn't print labels."],
    LABEL_PRINTED: ['You printed a label, so your printer works.', 'Print one label and scan it back, to test your printer and scanner.']
};

// #508: a person who was invited but has not opened their link yet. The check is
// waiting on them, not missing, so it gets its own sentence instead of "add people".
const WAITING_TEXT = {
    PERSON_SIGNS: '{invited, plural, one {1 person was invited} other {# people were invited}} to check and sign results. They still need to open their link.',
    PERSON_RECEIVES: '{invited, plural, one {1 person was invited} other {# people were invited}} to receive samples. They still need to open their link.',
    PERSON_TESTS: '{invited, plural, one {1 person was invited} other {# people were invited}} to do the analyses. They still need to open their link.',
    PERSON_AUDITS: '{invited, plural, one {1 auditor was invited} other {# auditors were invited}}. They still need to open their link.'
};

export function isWaitingOnInvite(row) {
    return row?.status !== 'ok' && Boolean(WAITING_TEXT[row?.code]) && Number(row?.params?.invited) > 0;
}

// A line the manager has done their part for: the people they invited, or
// added, still have to open their link and set their own password.
export function isWaitingOnSomeoneElse(row) {
    return isWaitingOnInvite(row) || (row?.code === 'EVERYONE_SIGNED_IN' && row?.status !== 'ok');
}

const LIST_LIMIT = 4;

export function stepTitle(t, key) {
    return t(`setupReadiness.steps.${key}`, STEP_TITLES[key] || key);
}

export function checkText(t, row) {
    const [done, todo] = CHECK_TEXT[row.code] || [row.code, row.code];
    const state = row.status === 'ok' ? 'done' : 'todo';
    const params = { ...row.params };
    if (Array.isArray(params.tests)) {
        const names = params.tests.slice(0, LIST_LIMIT).map(test => test.name);
        const extra = params.tests.length - names.length;
        params.list = extra > 0
            ? `${names.join(', ')} ${t('setupReadiness.andMore', { count: extra }, 'and {count} more')}`
            : names.join(', ');
        delete params.tests;
    }
    if (isWaitingOnInvite(row)) return t(`setupReadiness.checks.${row.code}.waiting`, params, WAITING_TEXT[row.code]);
    return t(`setupReadiness.checks.${row.code}.${state}`, params, state === 'done' ? done : todo);
}

export function fixHref(fix) {
    if (!fix?.path || !fix.path.startsWith('/')) return null;
    const query = fix.query ? new URLSearchParams(fix.query).toString() : '';
    return query ? `${fix.path}?${query}` : fix.path;
}

export const READINESS_CHECK_TEXT = CHECK_TEXT;
export const READINESS_WAITING_TEXT = WAITING_TEXT;
export const READINESS_STEP_TITLES = STEP_TITLES;

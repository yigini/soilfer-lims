// #542: an assignment refusal names its real reason in the user's language.
export const assignmentErrorText = (row, t) => (row?.reason ? t(`assignmentRefused.${row.reason}`, row.error || '') : row?.error || '');

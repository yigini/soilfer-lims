'use strict';

// #519: who a sample's work is with, for the Samples list.
// The state answers the manager's question "is assigning this sample still my job?":
//   NO_WORK       nothing to assign (no work yet, or all of it cancelled or waived)
//   NOT_ASSIGNED  every open piece of work is still waiting for someone
//   PARTIAL       some open work has someone, some is still waiting
//   ASSIGNED      nothing is waiting for someone any more
// people lists everyone who holds or did work on the sample, once each, in the order first seen.
const NOT_COUNTED = new Set(['CANCELLED', 'WAIVED']);
const WAITING = new Set(['NOT_ASSIGNED', 'PENDING']);

function summarizeAssignment(workItems = []) {
    const counted = workItems.filter(item => item && !NOT_COUNTED.has(item.status));
    const people = new Map();
    for (const item of counted) {
        if (item.assignedTo && !people.has(item.assignedTo)) people.set(item.assignedTo, item.assignee?.name || item.assignedTo);
    }
    const waiting = counted.filter(item => WAITING.has(item.status) && !item.assignedTo).length;
    const withSomeone = counted.filter(item => item.assignedTo).length;
    let state;
    if (!counted.length || (!waiting && !withSomeone)) state = 'NO_WORK';
    else if (!waiting) state = 'ASSIGNED';
    else if (waiting === counted.length) state = 'NOT_ASSIGNED';
    else state = 'PARTIAL';
    return {
        state,
        waiting,
        total: counted.length,
        people: [...people.entries()].map(([username, name]) => ({ username, name }))
    };
}

module.exports = { summarizeAssignment };

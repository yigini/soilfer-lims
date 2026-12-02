// A brand-new installation: the installer's administrator is the only account,
// has not chosen a password yet, and no sample exists. The sign-in page uses this
// to explain the first sign-in. The answer names the account, which the manual
// already does; it never says what the password is or where a server keeps it,
// and it stops being "yes" the moment that first password is changed.
const prisma = require('../prisma');

async function firstRunState(db = prisma) {
    const users = await db.user.findMany({ take: 2, select: { username: true, role: true, mustChangePassword: true, isActive: true } });
    const first = users.length === 1 && users[0].isActive && users[0].mustChangePassword ? users[0] : null;
    if (!first || await db.sample.count() > 0) return { firstRun: false };
    return { firstRun: true, username: first.username, network: first.role === 'SUPER_ADMIN' };
}

module.exports = { firstRunState };

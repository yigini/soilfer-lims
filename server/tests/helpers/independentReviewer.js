// #525: a result may not be reviewed by the person who recorded or submitted it
// (separation of duties). Contract fixtures that record and review as one user
// use this second user, with the same role, laboratory and scope, for the
// review step only. It is a real user row and a real signed token; nothing in
// the application is bypassed.
const jwt = require('jsonwebtoken');

async function independentReviewer(db, actorOrToken) {
    const actor = typeof actorOrToken === 'string' ? jwt.decode(actorOrToken) : actorOrToken;
    const base = await db.user.findFirst({ where: { OR: [{ id: String(actor.id || actor.username) }, { username: actor.username }] } });
    if (!base) throw new Error(`independentReviewer: no stored user for ${actor.username}`);
    const username = `${base.username}_reviewer`;
    const existing = await db.user.findUnique({ where: { username } });
    if (existing) return existing;
    const { id, email, ...rest } = base;
    return db.user.create({ data: { ...rest, id: `${id}_reviewer`, username, email: `reviewer.${email}` } });
}

// A token for the reviewer, signed with the secret in use and carrying the
// same claims as the actor's token.
async function independentReviewerToken(db, actorToken, secret = process.env.JWT_SECRET) {
    const claims = jwt.decode(actorToken);
    const reviewer = await independentReviewer(db, claims);
    const { iat: _iat, exp: _exp, ...rest } = claims;
    return { reviewer, token: jwt.sign({ ...rest, id: reviewer.id, username: reviewer.username }, secret, { expiresIn: '1h' }) };
}

module.exports = { independentReviewer, independentReviewerToken };

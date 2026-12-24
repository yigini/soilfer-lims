/** Downloads that hold every chosen sample: one size limit for all of them, read in pieces, one at a time. */
const DOWNLOAD_SAMPLES = 5000;   // a download holds every sample, or is refused
const PIECE = 500;               // samples loaded at once
const letOthersIn = () => new Promise(resolve => setImmediate(resolve));

/** Refuse before anything is loaded. */
function checkSize(count) {
    if (count <= DOWNLOAD_SAMPLES) return;
    throw Object.assign(new Error(`Too many samples for one file: ${count} (at most ${DOWNLOAD_SAMPLES}). Use the filters to choose fewer samples.`),
        { statusCode: 413, code: 'TOO_MANY_SAMPLES', count, limit: DOWNLOAD_SAMPLES });
}

/** The samples, PIECE at a time, in the order asked for: with their work items, or only the fields in `select`. */
async function* samplePieces(prisma, { where, orderBy, select }) {
    const ids = (await prisma.sample.findMany({ where, select: { id: true }, ...(orderBy && { orderBy }) })).map(sample => sample.id);
    for (let start = 0; start < ids.length; start += PIECE) {
        await letOthersIn();
        const piece = ids.slice(start, start + PIECE);
        const found = new Map((await prisma.sample.findMany({ where: { id: { in: piece } },
            ...(select ? { select: { ...select, id: true } } : { include: { workItems: true } }) })).map(sample => [sample.id, sample]));
        yield piece.map(id => found.get(id)).filter(Boolean);
    }
}

// One download at a time: each may use a large part of the memory of the server.
let queue = Promise.resolve();
const oneAtATime = (res, build) => {
    const turn = queue.then(() => (res.destroyed ? null : build()));
    queue = turn.catch(() => {});
    return turn;
};

module.exports = { DOWNLOAD_SAMPLES, checkSize, samplePieces, oneAtATime, letOthersIn };

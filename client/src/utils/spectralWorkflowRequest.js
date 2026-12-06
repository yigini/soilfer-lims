export const promptSpectralReason = (showDialog, t) => new Promise(resolve => {
    showDialog({ type: 'prompt', inputRequired: true,
        title: t('spectralWorkflow.reopenTitle'), message: t('spectralWorkflow.reopenMessage'),
        inputPlaceholder: t('spectralWorkflow.reason'), confirmText: t('spectralWorkflow.retry'), cancelText: t('common.cancel'),
        onConfirm: value => { if (value?.trim()) resolve(value.trim()); }, onCancel: () => resolve(null) });
});

// #542: a manager keeping a scan nobody requested gives one reason for the batch.
export const promptUnrequestedReason = (showDialog, t, affected = []) => new Promise(resolve => {
    const samples = [...new Set(affected.map(row => row.sampleDisplayId || row.sampleId).filter(Boolean))].join(', ');
    showDialog({ type: 'prompt', inputRequired: true,
        title: t('spectralWorkflow.unrequestedTitle'), message: t('spectralWorkflow.unrequestedMessage', { samples }),
        inputPlaceholder: t('spectralWorkflow.reason'), confirmText: t('spectralWorkflow.unrequestedConfirm'), cancelText: t('common.cancel'),
        onConfirm: value => { if (value?.trim()) resolve(value.trim()); }, onCancel: () => resolve(null) });
});

// A refusal has made no changes. Retry with the operator's supplied reason(s);
// cancel leaves the original form/files intact. send(reopenReason, { unrequestedReason }).
export async function requestWithSpectralReopen(send, showDialog, t) {
    let reopenReason;
    let unrequestedReason;
    for (let attempt = 0; attempt < 3; attempt++) {
        // Only the reasons actually supplied travel; a first try sends none.
        const args = unrequestedReason ? [reopenReason, { unrequestedReason }] : reopenReason ? [reopenReason] : [];
        try { return await send(...args); }
        catch (error) {
            const code = error.response?.status === 409 ? error.response?.data?.code : null;
            if (code === 'WORKITEM_REOPEN_REQUIRED' && !reopenReason) {
                reopenReason = await promptSpectralReason(showDialog, t);
                if (!reopenReason) return null;
            } else if (code === 'SPECTRA_UNREQUESTED_REASON_REQUIRED' && !unrequestedReason) {
                unrequestedReason = await promptUnrequestedReason(showDialog, t, error.response.data.details?.affected);
                if (!unrequestedReason) return null;
            } else throw error;
        }
    }
    return null;
}

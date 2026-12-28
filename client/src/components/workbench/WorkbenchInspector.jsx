import { useAnalysisNames } from '../../context/AnalysisCatalogueContext';
import React from 'react';
import {
    CheckCircle2, AlertTriangle, XCircle, Clock, ShieldCheck,
    FlaskConical, Trash2, Wrench
} from 'lucide-react';
import ConflictComparePanel from './ConflictComparePanel';
import { canSelectInstrument } from './entryReadiness';
import RunHeader from './RunHeader';
import { useLanguage } from '../../context/LanguageContext';
import useSimpleLab from '../../context/useSimpleLab';
import { itemMissingFields } from './preparationRequired';

/**
 * WorkbenchInspector
 * Contextual side panel docked at 240px displaying:
 * - Selected determination metadata
 * - Prerequisite trail (Intake, Drying, Preparation)
 * - Instrument qualification & calibration health
 * - Basis and replicate parameters
 * - Concurrency conflict comparison & discard actions
 */
export default function WorkbenchInspector({
    selectedItem,
    runBatch = null,
    methodDefinition,
    eligibleEquipment: groupEquipment = [],
    onUpdateMeta,
    onDiscardDraft,
    onResolveConflict,
    isDiscarding = false
}) {
    const { t } = useLanguage();
    // #558: the simple version closes drying and grinding without a record; say so.
    const simpleVersion = useSimpleLab();
    const getAnalysisDisplayName = useAnalysisNames();
    if (!selectedItem) {
        return (
            <aside className="w-full lg:w-64 p-4 rounded-xl border border-sf-divider bg-sf-surface text-sf-muted text-xs flex items-center justify-center min-h-[300px]">
                <span>{t("workbenchUi.selectARowToInspectSampleContextAndMetadata")}</span>
            </aside>
        );
    }

    const eligibleEquipment = selectedItem.eligibleEquipment || groupEquipment;
    const {
        workItemId,
        sampleId,
        sampleDisplayId,
        labId,
        originalId,
        projectCode,
        analysis,
        status,
        dryingStatus,
        preparationStatus,
        readiness,
        draft
    } = selectedItem;

    const hasConflict = !!draft?.conflictValue;
    const isLocked = !readiness?.isReady || ['COMPLETED', 'SUBMITTED', 'ACCEPTED', 'WAIVED'].includes(status);
    const isOperationalGate = selectedItem.editorKind === 'OPERATIONAL' || ['DRYING', 'PREPARATION'].includes(analysis) || selectedItem.category === 'Operational Gates';

    const basis = draft?.basis || 'AIR_DRY';
    const replicateNo = draft?.replicateNo || 1;
    const selectedEquipId = selectedItem.instrumentSource === 'RUN' ? selectedItem.equipmentId : draft?.instrumentId || selectedItem.equipmentId || '';

    const selectedAsset = eligibleEquipment.find(e => e.id === selectedEquipId);

    return (
        <aside className="w-full lg:w-64 p-4 rounded-xl border border-sf-divider bg-sf-surface flex flex-col gap-4 text-xs shadow-sm">
            {runBatch && <RunHeader batch={runBatch} analysisCode={selectedItem.analysis} />}
            {/* Header / Identity */}
            <div>
                <span className="sf-kicker block mb-1">{t("workbenchUi.selectedSample")}</span>
                <div className="my-1.5">
                    <span className="sf-sample-id text-base px-2.5 py-1">
                        {sampleDisplayId || labId || originalId || t("instrumentImport.statuses.SAMPLE")}
                    </span>
                </div>
                {originalId && (
                    <p className="text-[11px] text-sf-muted font-mono truncate">{t("workbenchUi.fieldID2")} {originalId}</p>
                )}
                <p className="text-[11px] text-sf-muted mt-1 font-medium">
                    {getAnalysisDisplayName(analysis, methodDefinition?.name)}
                </p>
                {projectCode && (
                    <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-sf-inset text-sf-muted border border-sf-divider">
                        {projectCode}
                    </span>
                )}
            </div>

            {/* Conflict Compare Panel */}
            {hasConflict && (
                <ConflictComparePanel
                    localValue={draft.value}
                    serverValue={draft.conflictValue}
                    onUseServer={() => onResolveConflict(workItemId, 'USE_SERVER')}
                    onKeepLocal={(reason) => onResolveConflict(workItemId, 'KEEP_LOCAL', reason)}
                />
            )}

            {/* Readiness Summary */}
            <div className="p-3 rounded-lg border border-sf-divider bg-sf-inset">
                <span className="text-[10px] uppercase font-bold text-sf-muted block mb-1.5 tracking-wider">{t("workbenchUi.executionReadiness")}</span>
                <div className="flex items-center gap-1.5 mb-1">
                    {readiness?.isReady && itemMissingFields(selectedItem).length > 0 ? (
                        <span data-testid="inspector-record-incomplete" className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--sf-warning-bg)] text-[var(--sf-warning)] border border-[var(--sf-warning)]/20">
                            <AlertTriangle size={11} /> {t("workbenchUi.recordIncomplete")}</span>
                    ) : readiness?.isReady ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--sf-success-bg)] text-[var(--sf-success)] border border-[var(--sf-success)]/20">
                            <CheckCircle2 size={11} /> {t("workbenchUi.readyToRecord")}</span>
                    ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[var(--sf-warning-bg)] text-[var(--sf-warning)] border border-[var(--sf-warning)]/20">
                            <AlertTriangle size={11} /> {t("workflow.kpi.blocked")}</span>
                    )}
                </div>
                {readiness?.reasons?.map((reason, i) => (
                    <p key={i} className="text-[11px] text-sf-muted leading-snug mt-1">
                        • {reason}
                    </p>
                ))}
            </div>

            {/* Prerequisite Trail */}
            <div className="border-t border-sf-divider pt-3">
                <span className="text-[10px] uppercase font-bold text-sf-muted block mb-2">{t("workbenchUi.prerequisiteTrail")}</span>
                <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                        <span className="text-sf-muted">{t("workbenchUi.receptionIntake")}</span>
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">{t("workbenchUi.accepted2")}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                        <span className="text-sf-muted">{t('plainLabels.dryingStep')}</span>
                        <span className={`font-medium ${dryingStatus === 'DONE' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
                            {dryingStatus === 'DONE' ? (simpleVersion && selectedItem.gatesNotRecorded?.drying ? t('workbenchUi.notRecordedSimple', 'Not recorded (simple version)') : t("workbenchUi.completed")) : dryingStatus || t("replicateGrid.status.PENDING")}
                        </span>
                    </div>
                    {!isOperationalGate && (
                        <div className="flex items-center justify-between text-[11px]">
                            <span className="text-sf-muted">{t('plainLabels.preparationStep')}</span>
                            <span className={`font-medium ${preparationStatus === 'DONE' ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600'}`}>
                                {preparationStatus === 'DONE' ? (simpleVersion && selectedItem.gatesNotRecorded?.preparation ? t('workbenchUi.notRecordedSimple', 'Not recorded (simple version)') : t("workbenchUi.completed")) : preparationStatus || t("replicateGrid.status.PENDING")}
                            </span>
                        </div>
                    )}
                </div>
            </div>

            {/* Methodology Parameters */}
            {!isOperationalGate && (
                <div className="border-t border-sf-divider pt-3 flex flex-col gap-2.5">
                    <span className="text-[10px] uppercase font-bold text-sf-muted block">{t("workbenchUi.determinationIdentity")}</span>

                    {/* Result Basis */}
                    <div>
                        <label className="block text-[11px] font-medium text-sf-muted mb-1">{t("workbenchUi.resultBasis")}</label>
                        <select
                            disabled={isLocked}
                            value={basis}
                            onChange={(e) => onUpdateMeta(workItemId, 'basis', e.target.value)}
                            className="w-full px-2 py-1 text-xs rounded border border-sf-divider bg-sf-canvas text-sf-text focus:outline-none focus:ring-1 focus:ring-sf-primary focus:border-sf-primary"
                        >
                            <option value="AIR_DRY">{t("workbenchUi.airDryStandard")}</option>
                            <option value="OVEN_DRY">{t("workbenchUi.ovenDry105CMoistureCorrected")}</option>
                            <option value="FIELD_MOIST">{t("workbenchUi.fieldMoist")}</option>
                        </select>
                    </div>

                    {/* Replicate Number */}
                    <div>
                        <label className="block text-[11px] font-medium text-sf-muted mb-1">{t("workbenchUi.replicateDetermination")}</label>
                        <select
                            disabled={isLocked}
                            value={replicateNo}
                            onChange={(e) => onUpdateMeta(workItemId, 'replicateNo', Number(e.target.value))}
                            className="w-full px-2 py-1 text-xs rounded border border-sf-divider bg-sf-canvas text-sf-text focus:outline-none focus:ring-1 focus:ring-sf-primary focus:border-sf-primary"
                        >
                            <option value={1}>{t("workbenchUi.replicate1Primary")}</option>
                            <option value={2}>{t("workbenchUi.replicate2QualityDuplicate")}</option>
                            <option value={3}>{t("workbenchUi.replicate3Triplicate")}</option>
                        </select>
                    </div>

                    {/* Instrument Selector */}
                    <div>
                        <label className="block text-[11px] font-medium text-sf-muted mb-1">{t("workbenchUi.instrumentQualification")}</label>
                        <select
                            disabled={Boolean(runBatch) || selectedItem.instrumentSource === 'RUN' || !canSelectInstrument(selectedItem) || eligibleEquipment.length === 0}
                            value={selectedEquipId}
                            onChange={(e) => onUpdateMeta(workItemId, 'instrumentId', e.target.value)}
                            className="w-full px-2 py-1 text-xs rounded border border-sf-divider bg-sf-canvas text-sf-text focus:outline-none focus:ring-1 focus:ring-sf-primary focus:border-sf-primary"
                        >
                            <option value="">{t("workbenchUi.selectInstrument")}</option>
                            {eligibleEquipment.map(eq => (
                                <option key={eq.id} value={eq.id}>
                                    {eq.name} ({eq.readinessState || eq.calibrationStatus})
                                </option>
                            ))}
                        </select>

                        {/* Calibration Indicator */}
                        {selectedAsset && (
                            <div className="flex items-center gap-1 mt-1 text-[11px]">
                                <Wrench size={11} className="text-sf-muted" />
                                <span className="text-sf-muted">{t("workbenchUi.calibration")}</span>
                                <span className={`font-semibold ${
                                    selectedAsset.calibrationStatus === 'OK' ? 'text-emerald-600 dark:text-emerald-400' :
                                    selectedAsset.calibrationStatus === 'DUE_SOON' ? 'text-amber-600 dark:text-amber-400' :
                                    'text-rose-600 dark:text-rose-400'
                                }`}>
                                    {selectedAsset.calibrationStatus}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Discard Draft Action */}
            {draft && !isLocked && (
                <div className="border-t border-sf-divider pt-3">
                    <button
                        type="button"
                        onClick={() => onDiscardDraft(workItemId)}
                        disabled={isDiscarding}
                        className="w-full py-1.5 px-2 rounded text-xs font-semibold text-rose-600 dark:text-rose-400 border border-rose-500/30 hover:bg-rose-500/10 flex items-center justify-center gap-1.5 transition-colors"
                    >
                        <Trash2 size={13} />
                        <span>{t("workbenchUi.discardLocalDraft")}</span>
                    </button>
                    <p className="text-[10px] text-sf-muted text-center mt-1">{t("workbenchUi.purgesDraftAndReturnsItemToAssignedStatus")}</p>
                </div>
            )}
        </aside>
    );
}

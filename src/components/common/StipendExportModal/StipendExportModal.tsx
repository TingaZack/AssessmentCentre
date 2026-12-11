// src/components/common/StipendExportModal/StipendExportModal.tsx

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { DownloadCloud, X, DollarSign, Calendar, Calculator, Loader2 } from 'lucide-react';
import * as XLSX from 'xlsx';
import { collection, query, where, getDocs, doc, getDoc } from 'firebase/firestore';
import { db } from '../../../lib/firebase';
import { useToast } from '../Toast/Toast';
import '../../../components/views/DashboardOverview/DashboardOverview.css';

interface StipendExportModalProps {
    isOpen: boolean;
    onClose: () => void;
    cohortId: string;
    cohortName: string;
    learners: any[];
    attendanceMode: 'qcto' | 'bootcamp';
    initialMonth: string;
}

const toCleanDate = (val: any): string => {
    if (!val) return '';
    if (typeof val === 'string') return val.trim().split('T')[0];
    if (typeof val?.toDate === 'function') {
        const d: Date = val.toDate();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (typeof val?.seconds === 'number') {
        const d = new Date(val.seconds * 1000);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    if (val instanceof Date && !isNaN(val.getTime())) {
        return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, '0')}-${String(val.getDate()).padStart(2, '0')}`;
    }
    return '';
};

const expandDateRange = (startRaw: any, endRaw: any): string[] => {
    const startStr = toCleanDate(startRaw);
    const endStr = toCleanDate(endRaw || startRaw);
    if (!startStr) return [];

    const [sy, sm, sd] = startStr.split('-').map(Number);
    const [ey, em, ed] = (endStr || startStr).split('-').map(Number);
    if (!sy || !sm || !sd) return [startStr];

    const dates: string[] = [];
    const curr = new Date(sy, sm - 1, sd);
    const end = new Date(ey || sy, (em || sm) - 1, ed || sd);

    let guard = 0;
    while (curr <= end && guard < 366) {
        dates.push(
            `${curr.getFullYear()}-${String(curr.getMonth() + 1).padStart(2, '0')}-${String(curr.getDate()).padStart(2, '0')}`
        );
        curr.setDate(curr.getDate() + 1);
        guard++;
    }
    return dates;
};

const isInactiveStatus = (statusVal: any): boolean => {
    const s = String(statusVal || '').toLowerCase().trim();
    return (
        s.includes('drop') ||
        s.includes('withdrawn') ||
        s.includes('archiv') ||
        s === 'transferred' ||
        s === 'exit'
    );
};

export const StipendExportModal: React.FC<StipendExportModalProps> = ({
    isOpen, onClose, cohortId, cohortName, learners, initialMonth
}) => {
    const [selectedMonth, setSelectedMonth] = useState<string>(initialMonth);
    const [stipendAmount, setStipendAmount] = useState<number>(3500);
    const [isGenerating, setIsGenerating] = useState(false);
    const toast = useToast();

    useEffect(() => {
        if (isOpen && initialMonth) {
            setSelectedMonth(initialMonth);
        }
    }, [initialMonth, isOpen]);

    if (!isOpen) return null;

    const handleExport = async () => {
        if (!cohortId || !selectedMonth) return;
        setIsGenerating(true);

        try {
            // 1. Fetch active enrollments, cohort doc, attendance sources, and approved leaves in parallel
            const [
                cohortSnap,
                enrollmentsSnap,
                logsSnap,
                recsSnap,
                attSnap,
                leavesSnap
            ] = await Promise.all([
                getDoc(doc(db, 'cohorts', cohortId)),
                getDocs(query(collection(db, 'enrollments'), where('cohortId', '==', cohortId))),
                getDocs(query(collection(db, 'attendance_logs'), where('cohortId', '==', cohortId))),
                getDocs(query(collection(db, 'attendance_records'), where('cohortId', '==', cohortId))),
                getDocs(query(collection(db, 'attendance'), where('cohortId', '==', cohortId))),
                getDocs(query(collection(db, 'leave_requests'), where('status', '==', 'Approved')))
            ]);

            // 2. Build clean, deduplicated active roster (excludes transferred/dropped bloat)
            const activeEnrolByKey = new Map<string, any>();
            const inactiveIdSet = new Set<string>();

            enrollmentsSnap.docs.forEach(d => {
                const e = { id: d.id, ...d.data() } as any;
                const derivedId = String(
                    e.learnerId || e.idNumber || (d.id.includes('_') ? d.id.split('_').slice(1).join('_') : d.id)
                ).trim();

                if (isInactiveStatus(e.status)) {
                    if (derivedId) inactiveIdSet.add(derivedId);
                    if (e.idNumber) inactiveIdSet.add(String(e.idNumber).trim());
                    return;
                }

                if (derivedId) activeEnrolByKey.set(derivedId, e);
                if (e.idNumber) activeEnrolByKey.set(String(e.idNumber).trim(), e);
                if (e.authUid) activeEnrolByKey.set(String(e.authUid).trim(), e);
            });

            const propLearnerByKey = new Map<string, any>();
            (learners || []).forEach(l => {
                if (l.id) propLearnerByKey.set(String(l.id).trim(), l);
                if (l.idNumber) propLearnerByKey.set(String(l.idNumber).trim(), l);
                if (l.learnerId) propLearnerByKey.set(String(l.learnerId).trim(), l);
                if (l.authUid) propLearnerByKey.set(String(l.authUid).trim(), l);
            });

            const seenRosterKeys = new Set<string>();
            const activeRoster: any[] = [];

            const registerRosterMember = (rawProfile: any | null, rawEnrol: any | null, fallbackId: string) => {
                const merged = { ...(rawEnrol || {}), ...(rawProfile || {}) };
                if (merged.isArchived || isInactiveStatus(rawProfile?.status) || isInactiveStatus(rawEnrol?.status)) return;

                const resolvedId = String(rawProfile?.id || rawEnrol?.learnerId || fallbackId).trim();
                const resolvedIdNum = String(
                    rawProfile?.idNumber ||
                    rawEnrol?.idNumber ||
                    (/^\d{10,13}$/.test(resolvedId) ? resolvedId : '')
                ).trim();
                const dedupKey = resolvedIdNum || resolvedId;
                if (!dedupKey || seenRosterKeys.has(dedupKey) || inactiveIdSet.has(dedupKey)) return;

                seenRosterKeys.add(dedupKey);
                const fullName = String(
                    rawProfile?.fullName ||
                    `${rawProfile?.firstName || ''} ${rawProfile?.lastName || ''}`.trim() ||
                    rawEnrol?.fullName ||
                    rawEnrol?.learnerName ||
                    rawEnrol?.userName ||
                    'Unnamed Learner'
                ).trim();

                const keys = Array.from(new Set([
                    resolvedId,
                    resolvedIdNum,
                    rawProfile?.learnerId,
                    rawProfile?.authUid,
                    rawEnrol?.authUid,
                    rawProfile?.email ? String(rawProfile.email).toLowerCase().trim() : '',
                    rawEnrol?.email ? String(rawEnrol.email).toLowerCase().trim() : ''
                ].filter(Boolean).map(k => String(k).trim())));

                activeRoster.push({
                    ...merged,
                    _dedupKey: dedupKey,
                    _keys: keys,
                    id: resolvedId,
                    idNumber: resolvedIdNum || 'N/A',
                    fullName
                });
            };

            if (activeEnrolByKey.size > 0) {
                enrollmentsSnap.docs.forEach(d => {
                    const e = { id: d.id, ...d.data() } as any;
                    if (isInactiveStatus(e.status)) return;
                    const derivedId = String(
                        e.learnerId || e.idNumber || (d.id.includes('_') ? d.id.split('_').slice(1).join('_') : d.id)
                    ).trim();
                    const matchedProp =
                        propLearnerByKey.get(derivedId) ||
                        (e.idNumber ? propLearnerByKey.get(String(e.idNumber).trim()) : null) ||
                        (e.authUid ? propLearnerByKey.get(String(e.authUid).trim()) : null);
                    registerRosterMember(matchedProp || null, e, derivedId);
                });
            } else if (learners.length > 0) {
                learners.forEach(l => registerRosterMember(l, null, l.id));
            } else if (cohortSnap.exists()) {
                (cohortSnap.data()?.learnerIds || []).forEach((id: string) => {
                    registerRosterMember(propLearnerByKey.get(String(id).trim()) || null, null, String(id).trim());
                });
            }

            if (activeRoster.length === 0) {
                toast.error('No active learners found in this cohort to export.');
                setIsGenerating(false);
                return;
            }

            // Map any identifier (idNumber, authUid, learnerId, email) -> activeRoster index
            const keyToMemberIdx = new Map<string, number>();
            activeRoster.forEach((m, idx) => {
                m._keys.forEach((k: string) => {
                    keyToMemberIdx.set(k, idx);
                    keyToMemberIdx.set(k.toLowerCase(), idx);
                });
            });

            const resolveMemberIndex = (rawId: any): number | undefined => {
                if (!rawId) return undefined;
                const clean = String(rawId).trim();
                return keyToMemberIdx.get(clean) ?? keyToMemberIdx.get(clean.toLowerCase());
            };

            // 3. Index Approved Paid Leave Dates per Learner
            const paidLeaveDatesByMember = new Map<number, Set<string>>();
            leavesSnap.docs.forEach(d => {
                const lv = d.data();
                const idx = resolveMemberIndex(lv.learnerId) ?? resolveMemberIndex(lv.idNumber) ?? resolveMemberIndex(lv.authUid);
                if (idx === undefined) return;

                if (!paidLeaveDatesByMember.has(idx)) paidLeaveDatesByMember.set(idx, new Set());
                const set = paidLeaveDatesByMember.get(idx)!;
                expandDateRange(lv.startDate || lv.dateAffected, lv.endDate || lv.dateAffected).forEach(dt => {
                    if (dt.startsWith(selectedMonth)) set.add(dt);
                });
            });

            // 4. Collect ALL unique training dates in `selectedMonth` across attendance, attendance_logs, and attendance_records
            const uniqueTrainingDates = new Set<string>();

            // Per member -> Per date -> { status, weight } (highest weight wins if multiple sessions occur on same day)
            const dailyOutcome = new Map<number, Map<string, { category: 'present' | 'partial' | 'excused' | 'leave' | 'absent'; weight: number }>>();
            activeRoster.forEach((_, idx) => dailyOutcome.set(idx, new Map()));

            const setBestDailyOutcome = (
                memberIdx: number,
                dateStr: string,
                category: 'present' | 'partial' | 'excused' | 'leave' | 'absent',
                weight: number
            ) => {
                const memberMap = dailyOutcome.get(memberIdx);
                if (!memberMap) return;
                const existing = memberMap.get(dateStr);
                if (!existing || weight > existing.weight) {
                    memberMap.set(dateStr, { category, weight });
                }
            };

            // 4A. Process `attendance` collection (QCTO Kiosk / Manual Registers)
            attSnap.docs.forEach(d => {
                const data = d.data();
                const dateStr = toCleanDate(data.date);
                if (!dateStr.startsWith(selectedMonth)) return;
                uniqueTrainingDates.add(dateStr);

                const presents: string[] = data.presentLearners || [];
                const partials: string[] = data.partialLearners || [];
                const excuseds: string[] = data.excusedLearners || [];
                const weightsMap: Record<string, number> = data.stipendWeights || {};

                presents.forEach(id => {
                    const idx = resolveMemberIndex(id);
                    if (idx !== undefined) setBestDailyOutcome(idx, dateStr, 'present', 1.0);
                });

                partials.forEach(id => {
                    const idx = resolveMemberIndex(id);
                    if (idx !== undefined) {
                        const w = typeof weightsMap[id] === 'number' ? weightsMap[id] : 0.5;
                        setBestDailyOutcome(idx, dateStr, w >= 1.0 ? 'present' : 'partial', w);
                    }
                });

                excuseds.forEach(id => {
                    const idx = resolveMemberIndex(id);
                    if (idx !== undefined) {
                        const w = typeof weightsMap[id] === 'number' ? weightsMap[id] : 1.0;
                        setBestDailyOutcome(idx, dateStr, 'excused', w);
                    }
                });
            });

            // 4B. Process `attendance_logs` (Bootcamp Zoom + Kiosk Master Logs)
            logsSnap.docs.forEach(d => {
                const data = d.data();
                const dateStr = toCleanDate(data.sessionDate || data.date);
                if (!dateStr.startsWith(selectedMonth)) return;
                uniqueTrainingDates.add(dateStr);

                // Fallback to rawZoomData if individual attendance_records were not written
                const expectedDuration = Number(data.expectedDuration || 120);
                if (Array.isArray(data.rawZoomData)) {
                    data.rawZoomData.forEach((z: any) => {
                        const idx =
                            resolveMemberIndex(z.email) ??
                            activeRoster.findIndex(m => m.fullName.toLowerCase() === String(z.name || '').toLowerCase().trim());
                        if (idx !== undefined && idx >= 0) {
                            const mins = Number(z.duration || 0);
                            const pct = expectedDuration > 0 ? (mins / expectedDuration) * 100 : 0;
                            if (pct >= 80) setBestDailyOutcome(idx, dateStr, 'present', 1.0);
                            else if (pct > 20) setBestDailyOutcome(idx, dateStr, 'partial', 0.5);
                        }
                    });
                }
            });

            // 4C. Process `attendance_records` (Granular Bootcamp Zoom/Kiosk & HR Overrides — takes precedence)
            recsSnap.docs.forEach(d => {
                const data = d.data();
                const dateStr = toCleanDate(data.sessionDate || data.date);
                if (!dateStr.startsWith(selectedMonth)) return;
                uniqueTrainingDates.add(dateStr);

                const idx = resolveMemberIndex(data.learnerId) ?? resolveMemberIndex(data.idNumber);
                if (idx === undefined) return;

                const st = String(data.status || '').toLowerCase().trim();
                const explicitWeight = typeof data.stipendWeight === 'number' ? data.stipendWeight : undefined;

                if (st === 'present') {
                    setBestDailyOutcome(idx, dateStr, 'present', explicitWeight ?? 1.0);
                } else if (st === 'partial') {
                    const w = explicitWeight ?? 0.5;
                    setBestDailyOutcome(idx, dateStr, w >= 1.0 ? 'present' : 'partial', w);
                } else if (st === 'excused_absent' || st === 'excused') {
                    setBestDailyOutcome(idx, dateStr, 'excused', explicitWeight ?? 1.0);
                } else if (st === 'exempt') {
                    setBestDailyOutcome(idx, dateStr, 'excused', 1.0);
                }
            });

            const totalLoggedDays = uniqueTrainingDates.size;

            if (totalLoggedDays === 0) {
                toast.error(`No attendance registers found for ${selectedMonth}.`);
                setIsGenerating(false);
                return;
            }

            // 5. Reconcile Approved Leave on Unattended Training Days & Compute Totals
            const createTextCell = (val: any) => ({ t: 's', v: String(val ?? ''), z: '@' });
            const headers = [
                'Learner Name',
                'ID Number',
                'Total Training Days',
                'Days Present (1.0)',
                'Days Partial (0.5)',
                'Excused / Approved Leave (1.0)',
                'Unpaid Days Missed',
                'Payable Day Equivalents',
                'Base Stipend (ZAR)',
                'Calculated Payout (ZAR)'
            ];

            const dataRows = [headers.map(createTextCell)];
            let totalCohortPayout = 0;

            activeRoster.sort((a, b) => a.fullName.localeCompare(b.fullName));

            activeRoster.forEach((learner, idx) => {
                const memberDays = dailyOutcome.get(idx) || new Map();
                const approvedLeaves = paidLeaveDatesByMember.get(idx) || new Set<string>();

                let presentDays = 0;
                let partialDays = 0;
                let excusedOrLeaveDays = 0;
                let unpaidDays = 0;
                let payableUnits = 0;

                uniqueTrainingDates.forEach(dateStr => {
                    const entry = memberDays.get(dateStr);
                    if (entry && entry.weight > 0) {
                        if (entry.category === 'present') {
                            presentDays++;
                            payableUnits += entry.weight;
                        } else if (entry.category === 'partial') {
                            partialDays++;
                            payableUnits += entry.weight;
                        } else {
                            excusedOrLeaveDays++;
                            payableUnits += entry.weight;
                        }
                    } else if (approvedLeaves.has(dateStr)) {
                        excusedOrLeaveDays++;
                        payableUnits += 1.0;
                    } else {
                        unpaidDays++;
                    }
                });

                const cappedUnits = Math.min(payableUnits, totalLoggedDays);
                const payout = totalLoggedDays > 0 ? (cappedUnits / totalLoggedDays) * stipendAmount : 0;
                totalCohortPayout += payout;

                dataRows.push([
                    learner.fullName,
                    learner.idNumber,
                    totalLoggedDays,
                    presentDays,
                    partialDays,
                    excusedOrLeaveDays,
                    unpaidDays,
                    cappedUnits.toFixed(1),
                    `R ${stipendAmount.toFixed(2)}`,
                    `R ${payout.toFixed(2)}`
                ].map(createTextCell));
            });

            // 6. Generate Excel Workbook
            const wb = XLSX.utils.book_new();

            const summarySheet = XLSX.utils.aoa_to_sheet([
                ['STIPEND RECONCILIATION REPORT'],
                ['Cohort:', cohortName],
                ['Month:', selectedMonth],
                ['Active Learners Exported:', activeRoster.length],
                ['Base Stipend:', `R ${stipendAmount.toFixed(2)}`],
                ['Total Unique Training Days:', totalLoggedDays],
                ['Total Cohort Payout:', `R ${totalCohortPayout.toFixed(2)}`],
                ['Calculation Policy:', 'Present = 1.0 day | Excused Absence / Approved Leave = 1.0 day | Partial = 0.5 day (or HR override weight) | Unexcused Absent = 0.0 day.'],
                ['Export Date:', new Date().toLocaleDateString('en-ZA')]
            ].map(r => r.map(createTextCell)));

            const dataSheet = XLSX.utils.aoa_to_sheet(dataRows);

            XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');
            XLSX.utils.book_append_sheet(wb, dataSheet, 'Payroll Data');

            const fileName = `Stipends_${cohortName.replace(/[^a-zA-Z0-9]/g, '_')}_${selectedMonth}.xlsx`;
            XLSX.writeFile(wb, fileName);

            toast.success(`Stipend export generated for ${activeRoster.length} active learners!`);
            onClose();
        } catch (error) {
            console.error('Export error:', error);
            toast.error('Failed to generate stipend export.');
        } finally {
            setIsGenerating(false);
        }
    };

    return createPortal(
        <div className="do-page do-modal-overlay" onClick={onClose}>
            <div className="do-modal do-t-ok" onClick={e => e.stopPropagation()} style={{ maxWidth: '460px' }}>
                <div className="do-modal__head">
                    <div className="do-card__icon">
                        <DollarSign size={18} />
                    </div>
                    <div className="do-modal__titles">
                        <h2>Export Monthly Stipends</h2>
                        <p>Calculate pro-rata payouts across verified registers & approved leave.</p>
                    </div>
                    <button type="button" className="do-modal__close" onClick={onClose} aria-label="Close modal">
                        <X size={16} />
                    </button>
                </div>

                <div className="do-modal__body">
                    <div className="do-modal__field">
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Calendar size={13} /> Select Month
                        </label>
                        <input
                            type="month"
                            value={selectedMonth}
                            onChange={e => setSelectedMonth(e.target.value)}
                            style={{
                                width: '100%',
                                padding: '8px 10px',
                                background: 'var(--do-surface)',
                                border: '1px solid var(--do-line)',
                                fontFamily: 'var(--font-body)',
                                fontSize: '0.84rem',
                                color: 'var(--do-ink)'
                            }}
                        />
                    </div>

                    <div className="do-modal__field">
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Calculator size={13} /> Monthly Base Stipend (ZAR)
                        </label>
                        <div style={{ position: 'relative' }}>
                            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--do-muted)', fontWeight: 700, fontSize: '0.84rem' }}>R</span>
                            <input
                                type="number"
                                value={stipendAmount}
                                onChange={e => setStipendAmount(Number(e.target.value))}
                                min="0"
                                step="100"
                                style={{
                                    width: '100%',
                                    padding: '8px 10px 8px 26px',
                                    background: 'var(--do-surface)',
                                    border: '1px solid var(--do-line)',
                                    fontFamily: 'var(--font-body)',
                                    fontSize: '0.84rem',
                                    color: 'var(--do-ink)'
                                }}
                            />
                        </div>

                        <div className="do-modal__subject" style={{ marginTop: 6 }}>
                            <span>Payout Weight Rules</span>
                            <ul style={{ margin: '4px 0 0 16px', padding: 0, fontSize: '0.76rem', color: 'var(--do-muted)', lineHeight: 1.55 }}>
                                <li><strong style={{ color: 'var(--do-ink)' }}>Present:</strong> 1.0 day rate</li>
                                <li><strong style={{ color: 'var(--do-accent-deep)' }}>Excused Absence / Approved Leave:</strong> 1.0 day rate (Paid)</li>
                                <li><strong style={{ color: '#b45309' }}>Partial Attendance:</strong> 0.5 day rate (or HR override weight)</li>
                                <li><strong style={{ color: '#b91c1c' }}>Unexcused Absent:</strong> 0.0 day rate (Unpaid)</li>
                            </ul>
                        </div>
                    </div>
                </div>

                <div className="do-modal__foot">
                    <button type="button" className="do-btn do-btn--outline" onClick={onClose} disabled={isGenerating}>
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="do-btn do-btn--accent"
                        onClick={handleExport}
                        disabled={isGenerating || stipendAmount <= 0 || !selectedMonth}
                    >
                        {isGenerating ? <Loader2 size={14} className="spin" /> : <DownloadCloud size={14} />}
                        Generate Excel
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};
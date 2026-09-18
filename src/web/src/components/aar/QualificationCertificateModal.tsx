import React, { useState } from 'react';
import {
  Award, Download, X, Printer
} from 'lucide-react';
import { jsPDF } from 'jspdf';
import { AARRecord } from '../../types/satellite';
import { showToast } from '../../utils/toast';

interface QualificationCertificateModalProps {
  record: AARRecord;
  operatorName?: string;
  onClose: () => void;
}

// FEAT-4 + ENH-10: canonical, deterministic JSON of the actual record fields — the input that the
// displayed SHA-256 is computed over. Single-sourced from src/shared/aarCanonicalization.ts
// (the server imports the SAME implementation, so the hash contract can never drift).
export { buildCertificateHashInput } from '@shared/aarCanonicalization';
import { buildCertificateHashInput } from '@shared/aarCanonicalization';

// FEAT-4: real SHA-256 via WebCrypto over the canonical input. Returns null when
// crypto.subtle is unavailable (never fabricates a hash).
export async function computeCertificateHash(canonicalInput: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(canonicalInput)
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export const QualificationCertificateModal: React.FC<QualificationCertificateModalProps> = ({
  record,
  operatorName = 'Flight Controller Trainee (DPIIT Pilot Cohort)',
  onClose,
}) => {
  // I12 fix: Date.now in render is impure — move to lazy initializer + memoize formatted date
  const [certNumber] = useState(() => `OD-CERT-${Date.now().toString().slice(-6)}-TN26`);
  // FEAT-4: verification hash is a real SHA-256 over the canonical record JSON. Starts as
  // null (rendered "unavailable") until the async digest resolves — never a fabricated value.
  const [verificationHash, setVerificationHash] = useState<string | null>(null);
  const issueDate = React.useMemo(() => new Date().toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }), []);
  const integrityPct = React.useMemo(() => {
    const values = Object.values(record.subsystemIntegrityPcts);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  }, [record]);

  React.useEffect(() => {
    let cancelled = false;
    computeCertificateHash(buildCertificateHashInput(record, certNumber))
      .then((hash) => { if (!cancelled) setVerificationHash(hash); })
      .catch(() => { if (!cancelled) setVerificationHash(null); });
    return () => { cancelled = true; };
  }, [record, certNumber]);

  const exportCertificate = () => {
    // FEAT-4: real text-based PDF via jsPDF. Previously this downloaded an HTML blob
    // masquerading as a certificate export. All rendered values come from the record.
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const centerX = doc.internal.pageSize.getWidth() / 2;
    let y = 84;
    const centeredLine = (text: string, size: number, style: 'normal' | 'bold', gap: number) => {
      doc.setFont('helvetica', style);
      doc.setFontSize(size);
      doc.text(text, centerX, y, { align: 'center' });
      y += gap;
    };

    centeredLine('ORBITDECK AEROSPACE TECHNOLOGIES PVT. LTD.', 10, 'bold', 14);
    centeredLine('Certificate of FDIR Operational Competency', 20, 'bold', 28);
    centeredLine('This certifies that', 11, 'normal', 22);
    centeredLine(operatorName, 15, 'bold', 22);
    centeredLine('has completed the FDIR rehearsal scenario', 11, 'normal', 22);
    centeredLine(record.scenarioTitle, 13, 'bold', 30);

    const cells: Array<[string, string]> = [
      ['SCORE', `${record.score} / 100`],
      ['REACTION TIME', `${record.reactionTimeSeconds}s`],
      ['RECOVERY TIME', `${record.durationSeconds}s`],
      ['INTEGRITY', `${integrityPct.toFixed(1)}%`],
    ];
    const cellWidth = 120;
    const gridX = centerX - (cellWidth * 4 + 12 * 3) / 2;
    cells.forEach(([label, value], index) => {
      const x = gridX + index * (cellWidth + 12);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(label, x, y);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(14);
      doc.text(value, x, y + 20);
    });
    y += 56;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    const footerLines = [
      `Certificate ID: ${certNumber}`,
      `Issued: ${issueDate}`,
      `Scenario ID: ${record.scenarioId}`,
      `Result: ${record.status}`,
      `Telemetry frames: ${record.telemetryLogCount}`,
      'Evaluator: Automated evaluation (OrbitDeck Aerospace)',
      verificationHash ? `Verification Hash: SHA-256 ${verificationHash}` : 'Verification Hash: unavailable',
    ];
    footerLines.forEach((text) => {
      doc.text(text, centerX, y, { align: 'center' });
      y += 13;
    });

    doc.save(`${certNumber}.pdf`);
    showToast(`Qualification record ${certNumber} downloaded as PDF.`, 'success');
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4">
      <div className="certificate-print-root bg-white border border-slate-300 rounded-2xl max-w-3xl w-full flex flex-col overflow-hidden shadow-2xl font-mono text-xs">
        {/* Top Action Toolbar */}
        <div className="bg-slate-50 px-6 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center space-x-2 text-slate-800">
            <Award className="w-5 h-5 text-emerald-600" />
            <span className="font-bold text-sm">SPACE OPERATIONS QUALIFICATION RECORD</span>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => window.print()}
              aria-label="Print qualification certificate"
              className="print-hidden px-3 py-1 bg-white hover:bg-slate-100 text-slate-700 rounded-lg border border-slate-300 flex items-center space-x-1.5 transition font-bold shadow-sm"
            >
              <Printer className="w-3.5 h-3.5 text-slate-600" />
              <span>Print</span>
            </button>
            <button
              onClick={exportCertificate}
              aria-label="Download qualification certificate"
              className="print-hidden px-3.5 py-1 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-bold flex items-center space-x-1.5 transition shadow"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export PDF</span>
            </button>
            <button
              onClick={onClose}
              className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Printable Official Certificate Body */}
        <div className="certificate-print-body p-8 bg-gradient-to-b from-slate-50 via-white to-slate-50 border-4 border-double border-slate-300 m-4 rounded-xl space-y-6 text-center text-slate-800 relative overflow-hidden shadow-sm">
          {/* Subtle Watermark Stamp */}
          <div className="absolute inset-0 flex items-center justify-center opacity-5 pointer-events-none">
            <Award className="w-96 h-96 text-sky-600" />
          </div>

          {/* Org Header */}
          <div className="space-y-1">
            <div className="text-[10px] text-sky-700 font-extrabold uppercase tracking-widest">
              OrbitDeck Aerospace Technologies Pvt. Ltd. · StartupTN Spacetech Sandbox
            </div>
            <h1 className="text-xl font-serif font-black tracking-wide text-slate-900 uppercase">
              Certificate of FDIR Operational Competency
            </h1>
            <p className="text-[11px] text-slate-500">
              Verified in accordance with NASA NTRS 20100035175 & Space Flight Resource Management (SFRM) Protocol
            </p>
          </div>

          {/* Operator Name Banner */}
          <div className="py-3 border-y border-slate-200 bg-white/70 rounded-lg">
            <p className="text-[11px] text-slate-500">This is to officially certify that</p>
            <h2 className="text-lg font-bold text-emerald-700 font-sans tracking-wide mt-0.5">
              {operatorName}
            </h2>
            <p className="text-[11px] text-slate-500 mt-0.5">
              has demonstrated autonomous anomaly detection, isolation, and recovery mastery on the
            </p>
            <p className="text-xs font-bold text-sky-800 font-mono mt-0.5">
              Scenario: {record.scenarioTitle}
            </p>
          </div>

          {/* Quantitative Performance Score Grid */}
          <div className="grid grid-cols-4 gap-3 text-left">
            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
              <span className="text-[9px] text-slate-500 font-bold block">EVALUATION SCORE</span>
              <span className="text-xl font-black text-emerald-700">{record.score} / 100</span>
            </div>
            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
              <span className="text-[9px] text-slate-500 font-bold block">REACTION TIME</span>
              <span className="text-xl font-black text-sky-700">{record.reactionTimeSeconds}s</span>
            </div>
            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
              <span className="text-[9px] text-slate-500 font-bold block">TOTAL RECOVERY</span>
              <span className="text-xl font-black text-slate-800">{record.durationSeconds}s</span>
            </div>
            <div className="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
              <span className="text-[9px] text-slate-500 font-bold block">SUBSYSTEM INTEGRITY</span>
              <span className="text-xl font-black text-emerald-700">{integrityPct.toFixed(1)}%</span>
            </div>
          </div>

          {/* Verification Signatures & Digital Hashes */}
          <div className="pt-4 border-t border-slate-200 flex items-center justify-between text-left text-[10px] text-slate-600">
            <div className="max-w-[60%]">
              <div>Issued: <strong className="text-slate-900">{issueDate}</strong></div>
              {/* FEAT-4: real SHA-256 over the canonical record JSON (WebCrypto); "unavailable"
                  when crypto.subtle is missing — never a fabricated hash like the old
                  "SHA256-{certNumber}" derived from a Date.now() slice. */}
              <div className="break-all">
                Verification Hash:{' '}
                <strong className="text-slate-900 font-mono">
                  {verificationHash ? `SHA-256 ${verificationHash}` : 'unavailable'}
                </strong>
              </div>
              <div>Validation Benchmark: <strong className="text-sky-800 font-semibold">ESA OPSSAT-AD Ground Truth</strong></div>
            </div>

            {/* FEAT-4: evaluator is automation, not a signed human name. */}
            <div className="text-right space-y-1 shrink-0">
              <div className="w-36 border-b border-slate-400 pb-1 text-center font-serif italic text-slate-800 font-bold">
                Automated evaluation
              </div>
              <div className="text-[9px] text-slate-500 text-center">
                Automated Evaluation System<br />OrbitDeck Aerospace
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

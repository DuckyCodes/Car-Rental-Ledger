import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { api } from "../../api";
import { money, num, today } from "../../model";
import type { Car, VehicleFinancingLedger } from "../../model";
import { contractualLoanPaymentSchedule, principalEstimateFromTransactions } from "../../financialCalculations";
import { normalizeBankHolidayDates } from "../../vehicleFinancingRules";

type Props = { car: Car; onChanged?: () => void };
const emptyLedger: VehicleFinancingLedger = { transactions: [], legacy_expenses: [], reconciliations: [], documents: [], revisions: [] };
const initialTermJson = (car: Car) => JSON.stringify({
  vin: car.vin || "", loan_lender: car.loan_lender || "", loan_agreement_reference: car.loan_agreement_reference || "",
  loan_original_amount: car.loan_original_amount, loan_annual_interest_rate: car.loan_annual_interest_rate,
  loan_term_months: car.loan_term_months, loan_monthly_payment: car.loan_monthly_payment,
  loan_start_date: car.loan_start_date, loan_first_payment_date: car.loan_first_payment_date,
  loan_maturity_date: car.loan_maturity_date, loan_total_interest: car.loan_total_interest,
  loan_contractual_total_interest: car.loan_contractual_total_interest,
  loan_contractual_total_repayments: car.loan_contractual_total_repayments,
}, null, 2);
const fileAsBase64 = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 32_768) binary += String.fromCharCode(...bytes.subarray(start, start + 32_768));
  return btoa(binary);
};

export function VehicleFinancingPanel({ car, onChanged }: Props) {
  const [ledger, setLedger] = useState<VehicleFinancingLedger>(emptyLedger);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [transactionType, setTransactionType] = useState("scheduled_payment");
  const [transactionDate, setTransactionDate] = useState(today());
  const [principal, setPrincipal] = useState("");
  const [interest, setInterest] = useState("");
  const [fees, setFees] = useState("");
  const [fundingSource, setFundingSource] = useState("unknown");
  const [transactionStatus, setTransactionStatus] = useState("pending");
  const [reference, setReference] = useState("");
  const [legacyExpenseId, setLegacyExpenseId] = useState("");
  const [statementDate, setStatementDate] = useState(today());
  const [statementBalance, setStatementBalance] = useState("");
  const [statementReference, setStatementReference] = useState("");
  const [statementNotes, setStatementNotes] = useState("");
  const [agreementFile, setAgreementFile] = useState<File | null>(null);
  const [termJson, setTermJson] = useState(() => initialTermJson(car));
  const [preview, setPreview] = useState<any>(null);

  const load = async () => {
    setLoading(true);
    try { setLedger(await api<VehicleFinancingLedger>(`/cars/${car.identification}/financing-ledger`)); setError(""); }
    catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [car.identification]);
  const transactionRows = ledger.transactions || [];
  const posted = transactionRows.filter((tx) => tx.status === "posted");
  const latestStatement = [...(ledger.reconciliations || [])].filter((row) => row.effective_date <= today()).sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.identification - a.identification)[0];
  const legacyBalance = car.loan_balance_effective_date && car.loan_balance_effective_date <= today() ? { effective_date: car.loan_balance_effective_date, balance_cents: Math.round(num(car.loan_current_balance) * 100) } : null;
  const balanceBasis = latestStatement && (!legacyBalance || latestStatement.effective_date >= legacyBalance.effective_date) ? latestStatement : legacyBalance;
  const principalEstimate = principalEstimateFromTransactions(car, transactionRows.map((tx) => ({
    transaction_date: tx.transaction_date, type: tx.transaction_type, principal_cents: tx.principal_cents,
    interest_cents: tx.interest_cents, fees_cents: tx.fees_cents, status: tx.status,
  })), balanceBasis, today());
  const schedule = contractualLoanPaymentSchedule(car, transactionRows.map((tx) => ({
    transaction_date: tx.transaction_date, type: tx.transaction_type, principal_cents: tx.principal_cents,
    interest_cents: tx.interest_cents, fees_cents: tx.fees_cents, status: tx.status,
  })), today(), 30, balanceBasis);
  const transactionsPrincipal = posted.reduce((sum, tx) => sum + tx.principal_cents, 0) / 100;
  const transactionsInterest = posted.reduce((sum, tx) => sum + tx.interest_cents, 0) / 100;
  const transactionsFees = posted.reduce((sum, tx) => sum + tx.fees_cents, 0) / 100;

  const saveTransaction = async (event: FormEvent) => {
    event.preventDefault(); setError(""); setMessage("");
    try {
      await api(`/cars/${car.identification}/loan-transactions`, { method: "POST", body: JSON.stringify({
        transaction_date: transactionDate, type: transactionType, principal_cents: Math.round(num(principal) * 100),
        interest_cents: Math.round(num(interest) * 100), fees_cents: Math.round(num(fees) * 100), status: transactionStatus,
        funding_source: fundingSource,
        payment_reference: reference, idempotency_key: crypto.randomUUID(),
        expense_identification: legacyExpenseId ? Number(legacyExpenseId) : null,
      }) });
      setPrincipal(""); setInterest(""); setFees(""); setReference(""); setLegacyExpenseId(""); setFundingSource("unknown"); await load(); onChanged?.(); setMessage("Loan transaction saved.");
    } catch (e: any) { setError(e.message); }
  };
  const reconcile = async (event: FormEvent) => {
    event.preventDefault(); setError(""); setMessage("");
    try {
      await api(`/cars/${car.identification}/loan-reconciliations`, { method: "POST", body: JSON.stringify({
        effective_date: statementDate, balance_cents: Math.round(num(statementBalance) * 100),
        source_reference: statementReference, notes: statementNotes,
      }) });
      setStatementBalance(""); setStatementReference(""); setStatementNotes(""); await load(); onChanged?.(); setMessage("Lender statement balance saved and audited.");
    } catch (e: any) { setError(e.message); }
  };
  const previewAgreement = async (event: FormEvent) => {
    event.preventDefault(); setError(""); setMessage(""); setPreview(null);
    if (!agreementFile) { setError("Choose an actual agreement file first."); return; }
    try {
      const terms = JSON.parse(termJson);
      const result = await api<any>(`/cars/${car.identification}/financing-import-preview`, { method: "POST", body: JSON.stringify({ filename: agreementFile.name, content_base64: await fileAsBase64(agreementFile), terms }) });
      setPreview(result);
    } catch (e: any) { setError(e.message); }
  };
  const applyAgreement = async () => {
    if (!preview?.preview_token || preview.duplicate) return;
    setError("");
    try {
      await api(`/cars/${car.identification}/financing-import-apply`, { method: "POST", body: JSON.stringify({ preview_token: preview.preview_token }) });
      setPreview(null); setAgreementFile(null); setMessage("Agreement revision applied with a SHA-256 record and audit history."); await load(); onChanged?.();
    } catch (e: any) { setError(e.message); }
  };
  const postTransaction = async (id: number) => {
    const paymentReference = window.prompt("Enter the statement or payment reference that supports posting this transaction:");
    if (!paymentReference) return;
    setError("");
    try { await api(`/cars/${car.identification}/loan-transactions/${id}/post`, { method: "POST", body: JSON.stringify({ payment_reference: paymentReference }) }); await load(); onChanged?.(); }
    catch (e: any) { setError(e.message); }
  };
  const voidTransaction = async (id: number) => {
    const reason = window.prompt("Reason for voiding this loan transaction (at least 5 characters):");
    if (!reason) return;
    setError("");
    try { await api(`/cars/${car.identification}/loan-transactions/${id}/void`, { method: "POST", body: JSON.stringify({ reason }) }); await load(); onChanged?.(); }
    catch (e: any) { setError(e.message); }
  };
  const holidayStatus = car.loan_lender === "TD Auto Finance" && car.loan_processing_delay_rule !== "next_business_day";
  let configuredHolidayDates: string[] = [];
  try { configuredHolidayDates = normalizeBankHolidayDates(car.loan_bank_holidays_json || "[]"); }
  catch { /* invalid existing configuration remains visible as unresolved below */ }

  return <section className="vehicle-financing-ledger" aria-label={`Financing ledger for ${car.name}`}>
    <h4>Loan payments, statement reconciliations and agreements</h4>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {message && <p className="expense-bulk-status" role="status">{message}</p>}
    {holidayStatus && <p className="hint-box accounting-warning">TD processing dates remain unresolved. Configure a next-business-day rule and only the bank holiday dates confirmed by the lender. Contractual dates are still shown.</p>}
    {car.loan_lender === "TD Auto Finance" && car.loan_processing_delay_rule === "next_business_day" && <p className="hint-box">Using next business day with {configuredHolidayDates.length} explicitly configured lender-applicable holiday dates.</p>}
    {loading ? <p>Loading financing records…</p> : <>
      <div className="vehicle-financing-ledger-summary">
        <span>Principal estimate from {latestStatement && balanceBasis === latestStatement ? "statement reconciliation" : legacyBalance && balanceBasis === legacyBalance ? "unverified legacy balance" : "original principal"}: <strong>{money(principalEstimate)}</strong></span>
        <span>Posted principal: <strong>{money(transactionsPrincipal)}</strong></span>
        <span>Posted interest: <strong>{money(transactionsInterest)}</strong></span>
        <span>Posted fees: <strong>{money(transactionsFees)}</strong></span>
        <span>{latestStatement ? `Latest statement reconciliation: ${money(latestStatement.balance_cents / 100)} · ${latestStatement.effective_date}` : "No formal statement reconciliation history"}</span>
        {legacyBalance && <span>Unverified legacy balance entry: {money(legacyBalance.balance_cents / 100)} · {legacyBalance.effective_date}</span>}
      </div>
      {ledger.legacy_expenses.length > 0 && <div className="hint-box accounting-warning"><strong>Legacy finance expense records awaiting reconciliation</strong><p>These existing expense rows are preserved. They are not treated as posted loan payments or used to reduce the principal estimate until a supported transaction is recorded.</p><ul>{ledger.legacy_expenses.map((entry) => <li key={entry.identification}>Expense #{entry.identification} · {entry.date} · {entry.description || entry.category} · {money(Math.abs(entry.amount))} · treatment: {entry.treatment || "unclassified"}</li>)}</ul></div>}
      <details>
        <summary>Scheduled, paid, overdue and upcoming installments ({schedule.length})</summary>
        <div className="table-wrap" role="region" aria-label="Vehicle loan schedule" tabIndex={0}><table><thead><tr><th>Contractual date</th><th>Processing date</th><th>Status</th><th>Scheduled</th><th>Actual posted</th><th>Principal</th><th>Interest</th><th>Estimated balance</th></tr></thead><tbody>{schedule.map((row) => <tr key={row.month}>
          <td>{row.contractualDate}</td><td>{row.paymentDate}{row.processingStatus === "unresolved" ? " (contractual only)" : ""}</td><td>{row.status}{row.processingStatus === "unresolved" ? " · processing rule unresolved" : ""}</td>
          <td>{money(row.payment)}</td><td>{row.actualPayment ? money(row.actualPayment) : "—"}</td><td>{money(row.principal)}</td><td>{money(row.interest)}</td><td>{money(row.endingBalance)}</td>
        </tr>)}</tbody></table></div>
      </details>
      <form className="form-grid" onSubmit={saveTransaction}>
        <h5 className="field wide">Record an actual lender transaction</h5>
        <label className="field"><span>Type</span><select value={transactionType} onChange={(e) => setTransactionType(e.target.value)}><option value="scheduled_payment">Scheduled payment</option><option value="extra_principal">Extra principal</option><option value="payoff">Early payoff</option><option value="adjustment">Adjustment</option></select></label>
        <label className="field"><span>Transaction date</span><input type="date" required value={transactionDate} onChange={(e) => setTransactionDate(e.target.value)} /></label>
        <label className="field"><span>Principal (CAD)</span><input type="number" min="0" step="0.01" value={principal} onChange={(e) => setPrincipal(e.target.value)} /></label>
        <label className="field"><span>Interest (CAD)</span><input type="number" min="0" step="0.01" value={interest} onChange={(e) => setInterest(e.target.value)} /></label>
        <label className="field"><span>Fees (CAD)</span><input type="number" min="0" step="0.01" value={fees} onChange={(e) => setFees(e.target.value)} /></label>
        <label className="field"><span>Funding source</span><select value={fundingSource} onChange={(e) => setFundingSource(e.target.value)}><option value="unknown">Unknown — exclude from business cash flow</option><option value="business_account">Business account</option><option value="shareholder">Shareholder paid</option></select></label>
        <label className="field"><span>Payment / statement reference</span><input maxLength={120} required={transactionStatus === "posted"} value={reference} onChange={(e) => setReference(e.target.value)} /></label>
        <label className="field"><span>Link a legacy finance expense (optional)</span><select value={legacyExpenseId} onChange={(e) => setLegacyExpenseId(e.target.value)}><option value="">No legacy expense</option>{ledger.legacy_expenses.map((entry) => <option key={entry.identification} value={entry.identification}>#{entry.identification} · {entry.date} · {money(Math.abs(entry.amount))} · {entry.description || entry.category}</option>)}</select></label>
        {legacyExpenseId && <p className="field wide hint-box">The entered principal, interest and fees must add to the selected expense amount. A pending transaction stays out of posted totals until payment evidence is recorded.</p>}
        <label className="field"><span>Record as</span><select value={transactionStatus} onChange={(e) => setTransactionStatus(e.target.value)}><option value="pending">Pending evidence / reconciliation</option><option value="posted">Posted actual payment (reference required)</option></select></label>
        <button className="primary" type="submit">Save transaction</button>
      </form>
      <form className="form-grid" onSubmit={reconcile}>
        <h5 className="field wide">Reconcile to a lender statement</h5>
        <label className="field"><span>Statement effective date</span><input type="date" required value={statementDate} onChange={(e) => setStatementDate(e.target.value)} /></label>
        <label className="field"><span>Outstanding balance (CAD)</span><input type="number" min="0" step="0.01" required value={statementBalance} onChange={(e) => setStatementBalance(e.target.value)} /></label>
        <label className="field"><span>Statement reference</span><input maxLength={120} value={statementReference} onChange={(e) => setStatementReference(e.target.value)} /></label>
        <label className="field"><span>Notes</span><input maxLength={2000} value={statementNotes} onChange={(e) => setStatementNotes(e.target.value)} /></label>
        <button className="secondary" type="submit">Save statement reconciliation</button>
      </form>
      {ledger.reconciliations.length > 0 && <details><summary>Statement reconciliation history</summary><ul>{ledger.reconciliations.map((item) => <li key={item.identification}>{item.effective_date} · {money(item.balance_cents / 100)} · {item.source_reference || "No reference"} {item.notes}</li>)}</ul></details>}
      {transactionRows.length > 0 && <details open><summary>Actual loan transaction history</summary><div className="table-wrap" role="region" aria-label="Actual loan transactions" tabIndex={0}><table><thead><tr><th>Date</th><th>Type</th><th>Status</th><th>Funding source</th><th>Principal</th><th>Interest</th><th>Fees</th><th>Reference</th><th>Actions</th></tr></thead><tbody>{transactionRows.map((tx) => <tr key={tx.identification}><td>{tx.transaction_date}</td><td>{tx.transaction_type}</td><td>{tx.status}</td><td>{tx.funding_source || "Unknown"}</td><td>{money(tx.principal_cents / 100)}</td><td>{money(tx.interest_cents / 100)}</td><td>{money(tx.fees_cents / 100)}</td><td>{tx.payment_reference || "—"}</td><td>{tx.status === "pending" && <button type="button" className="text-button" onClick={() => void postTransaction(tx.identification)}>Mark posted</button>} {tx.status !== "void" && <button type="button" className="text-button negative" onClick={() => void voidTransaction(tx.identification)}>Void</button>}</td></tr>)}</tbody></table></div></details>}
      <details>
        <summary>Import an agreement with before-and-after preview</summary>
        <p className="hint-box">The server hashes the selected file bytes. Only a filename, SHA-256 hash, parsed terms and revision history are stored; file content is not retained. Verify parsed fields against the agreement before applying.</p>
        <form className="form-grid" onSubmit={previewAgreement}>
          <label className="field wide"><span>Actual agreement file</span><input type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg" onChange={(e) => setAgreementFile(e.target.files?.[0] || null)} /></label>
          <label className="field wide"><span>Verified terms as JSON</span><textarea required rows={10} value={termJson} onChange={(e) => setTermJson(e.target.value)} /></label>
          <button className="secondary" type="submit">Preview import</button>
        </form>
        {preview && <div className="hint-box"><p>SHA-256: <code>{preview.document_sha256}</code></p>{preview.duplicate ? <p role="status">This exact VIN, lender, agreement reference and file hash are already registered.</p> : <><p>Before / after preview for {preview.filename || agreementFile?.name}:</p><ul>{preview.changes.length ? preview.changes.map((change: any) => <li key={change.field}><strong>{change.field}</strong>: {String(change.before ?? "—")} → {String(change.after ?? "—")}</li>) : <li>No term changes; document association will still be recorded.</li>}</ul><button type="button" className="primary" onClick={() => void applyAgreement()}>Apply this revision</button></>}</div>}
      </details>
      {ledger.documents.length > 0 && <details><summary>Agreement hash registry ({ledger.documents.length})</summary><ul>{ledger.documents.map((doc) => <li key={doc.identification}>Revision {doc.revision_number} · {doc.lender} · {doc.agreement_reference} · {doc.filename} · <code>{doc.document_sha256}</code></li>)}</ul></details>}
      {ledger.revisions.length > 0 && <details><summary>Financing revision audit ({ledger.revisions.length})</summary><ul>{ledger.revisions.map((revision) => <li key={revision.identification}>#{revision.revision_number} · {revision.action} · {revision.created_at} · {revision.reason}</li>)}</ul></details>}
    </>}
  </section>;
}

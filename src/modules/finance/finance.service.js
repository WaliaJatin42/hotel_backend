import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { nextDocumentNumber, formatDocumentNumber } from '../../common/document-counters.js';
import { assertUuid, mapPgError, round2 } from '../../common/crud-helpers.js';

function sha256(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

// ---------- Domain 20: GL, Fiscal Periods, Journals ----------
export async function listGlAccounts() {
  const { rows } = await query(`SELECT * FROM gl_accounts ORDER BY code`);
  return rows;
}

export async function createGlAccount(data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO gl_accounts (code, name, account_type, parent_id, is_postable)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [data.code, data.name, data.accountType, data.parentId ?? null, data.isPostable ?? true]
    );
    await writeAuditLog({ actorId, action: 'gl_account.create', entity: 'gl_account', entityId: rows[0].id, meta: { code: data.code } });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'GL account');
  }
}

export async function updateGlAccount(id, data, actorId) {
  assertUuid(id, 'GL account id');
  const { rows } = await query(
    `UPDATE gl_accounts
     SET name = COALESCE($1, name),
         parent_id = CASE WHEN $2::boolean THEN $3 ELSE parent_id END,
         is_postable = COALESCE($4, is_postable),
         is_active = COALESCE($5, is_active)
     WHERE id = $6 RETURNING *`,
    [data.name ?? null, data.parentId !== undefined, data.parentId ?? null, data.isPostable ?? null, data.isActive ?? null, id]
  );
  if (!rows[0]) throw new AppError(404, 'GL account not found');
  await writeAuditLog({ actorId, action: 'gl_account.update', entity: 'gl_account', entityId: id, meta: data });
  return rows[0];
}

export async function listFiscalPeriods() {
  const { rows } = await query(`SELECT * FROM fiscal_periods ORDER BY period_start DESC`);
  return rows;
}

export async function createFiscalPeriod(data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO fiscal_periods (legal_entity_id, period_start, period_end, status)
       VALUES ($1, $2::date, $3::date, 'open') RETURNING *`,
      [data.legalEntityId ?? null, data.periodStart, data.periodEnd]
    );
    await writeAuditLog({ actorId, action: 'fiscal_period.create', entity: 'fiscal_period', entityId: rows[0].id, meta: data });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'fiscal period');
  }
}

export async function setFiscalPeriodStatus(id, status, actorId) {
  assertUuid(id, 'fiscal period id');
  const { rows } = await query(`UPDATE fiscal_periods SET status = $1 WHERE id = $2 RETURNING *`, [status, id]);
  if (!rows[0]) throw new AppError(404, 'Fiscal period not found');
  await writeAuditLog({ actorId, action: `fiscal_period.${status === 'closed' ? 'close' : 'reopen'}`, entity: 'fiscal_period', entityId: id });
  return rows[0];
}

async function assertPeriodOpen(client, entryDate, hotelId) {
  const { rows } = await client.query(
    `SELECT fp.id FROM fiscal_periods fp
     LEFT JOIN hotels h ON h.id = $2
     WHERE fp.status = 'closed'
       AND $1::date BETWEEN fp.period_start AND fp.period_end
       AND (fp.legal_entity_id IS NULL OR fp.legal_entity_id = h.legal_entity_id)
     LIMIT 1`,
    [entryDate, hotelId ?? null]
  );
  if (rows.length > 0) throw new AppError(409, 'Cannot post into a closed fiscal period');
}

export async function postJournalInTx(client, data, actorId) {
  const totalDebit = round2(data.lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const totalCredit = round2(data.lines.reduce((s, l) => s + Number(l.credit || 0), 0));
  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new AppError(400, `Journal entry must be balanced (debit=${totalDebit}, credit=${totalCredit})`);
  }
  await assertPeriodOpen(client, data.entryDate, data.hotelId ?? null);

  const period = data.entryDate.slice(0, 7);
  let entryNo;
  if (data.hotelId) {
    const seq = await nextDocumentNumber(client, data.hotelId, 'JE', period);
    entryNo = formatDocumentNumber('JE', period, seq);
  } else {
    entryNo = `JE-${period}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  }

  const { rows } = await client.query(
    `INSERT INTO journal_entries (
       hotel_id, entry_no, entry_date, description, source, source_ref, reverses_id, total_debit, total_credit, posted_by
     ) VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10)
     RETURNING *`,
    [
      data.hotelId ?? null,
      entryNo,
      data.entryDate,
      data.description ?? null,
      data.source ?? 'manual',
      data.sourceRef ?? null,
      data.reversesId ?? null,
      totalDebit,
      totalCredit,
      actorId ?? null,
    ]
  );
  const entry = rows[0];
  const lines = [];
  for (const line of data.lines) {
    const lr = await client.query(
      `INSERT INTO journal_lines (entry_id, account_id, hotel_id, department, debit, credit)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [entry.id, line.accountId, line.hotelId ?? data.hotelId ?? null, line.department ?? null, round2(line.debit), round2(line.credit)]
    );
    lines.push(lr.rows[0]);
  }
  return { ...entry, lines };
}

export async function listJournalEntries(hotelId) {
  const { rows } = hotelId
    ? await query(`SELECT * FROM journal_entries WHERE hotel_id = $1 ORDER BY entry_date DESC, posted_at DESC LIMIT 200`, [hotelId])
    : await query(`SELECT * FROM journal_entries ORDER BY entry_date DESC, posted_at DESC LIMIT 200`);
  return rows;
}

export async function getJournalEntry(id) {
  assertUuid(id, 'journal entry id');
  const { rows } = await query(`SELECT * FROM journal_entries WHERE id = $1`, [id]);
  if (!rows[0]) throw new AppError(404, 'Journal entry not found');
  const { rows: lines } = await query(
    `SELECT jl.*, ga.code AS account_code, ga.name AS account_name
     FROM journal_lines jl JOIN gl_accounts ga ON ga.id = jl.account_id
     WHERE jl.entry_id = $1 ORDER BY jl.id`,
    [id]
  );
  return { ...rows[0], lines };
}

export async function createJournalEntry(data, actorId) {
  try {
    const entry = await tx((client) => postJournalInTx(client, data, actorId));
    await writeAuditLog({ actorId, hotelId: data.hotelId ?? null, action: 'journal.create', entity: 'journal_entry', entityId: entry.id, meta: { entryNo: entry.entry_no, total: entry.total_debit } });
    return entry;
  } catch (err) {
    throw mapPgError(err, 'journal entry');
  }
}

export async function reverseJournalEntry(id, entryDate, actorId) {
  assertUuid(id, 'journal entry id');
  const reversal = await tx(async (client) => {
    const orig = await client.query(`SELECT * FROM journal_entries WHERE id = $1`, [id]);
    if (!orig.rows[0]) throw new AppError(404, 'Journal entry not found');
    const existing = await client.query(`SELECT id FROM journal_entries WHERE reverses_id = $1`, [id]);
    if (existing.rowCount > 0) throw new AppError(409, 'Journal entry already reversed');
    const origLines = await client.query(`SELECT * FROM journal_lines WHERE entry_id = $1`, [id]);
    return postJournalInTx(
      client,
      {
        hotelId: orig.rows[0].hotel_id,
        entryDate: entryDate || orig.rows[0].entry_date,
        description: `Reversal of ${orig.rows[0].entry_no}`,
        source: 'manual',
        reversesId: id,
        lines: origLines.rows.map((l) => ({
          accountId: l.account_id,
          hotelId: l.hotel_id,
          department: l.department,
          debit: Number(l.credit),
          credit: Number(l.debit),
        })),
      },
      actorId
    );
  });
  await writeAuditLog({ actorId, hotelId: reversal.hotel_id, action: 'journal.reverse', entity: 'journal_entry', entityId: reversal.id, meta: { reversesId: id } });
  return reversal;
}

// ---------- AP Bills & Payments ----------
export async function listApBills(hotelId) {
  const { rows } = await query(`SELECT * FROM ap_bills WHERE hotel_id = $1 ORDER BY due_date ASC`, [hotelId]);
  return rows;
}

export async function createApBill(hotelId, data, actorId) {
  try {
    let matchStatus = 'unmatched';
    if (data.poId && data.grnId) {
      const poRes = await query(`SELECT total FROM purchase_orders WHERE id = $1 AND hotel_id = $2`, [data.poId, hotelId]);
      const grnRes = await query(`SELECT id FROM goods_receipts WHERE id = $1 AND hotel_id = $2`, [data.grnId, hotelId]);
      if (poRes.rows[0] && grnRes.rows[0]) {
        const diff = Math.abs(Number(poRes.rows[0].total) - Number(data.total));
        matchStatus = diff <= 1 ? 'matched' : 'variance';
      }
    }
    const { rows } = await query(
      `INSERT INTO ap_bills (
         hotel_id, vendor_id, bill_no, bill_date, due_date, po_id, grn_id, currency_code, subtotal, tax_total, total, match_status
       ) VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [hotelId, data.vendorId, data.billNo, data.billDate, data.dueDate, data.poId ?? null, data.grnId ?? null, data.currencyCode, round2(data.subtotal), round2(data.taxTotal), round2(data.total), matchStatus]
    );
    await writeAuditLog({ actorId, hotelId, action: 'ap_bill.create', entity: 'ap_bill', entityId: rows[0].id, meta: { billNo: data.billNo, total: data.total, matchStatus } });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'AP bill');
  }
}

export async function approveApBill(hotelId, id, actorId) {
  assertUuid(id, 'bill id');
  const { rows } = await query(
    `UPDATE ap_bills SET status = 'approved' WHERE id = $1 AND hotel_id = $2 AND status = 'draft' RETURNING *`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Draft AP bill not found');
  await writeAuditLog({ actorId, hotelId, action: 'ap_bill.approve', entity: 'ap_bill', entityId: id });
  return rows[0];
}

export async function createApPayment(hotelId, data, actorId) {
  const payment = await tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO ap_payments (hotel_id, vendor_id, paid_on, method, amount, bank_account_id, reference, created_by)
       VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8) RETURNING *`,
      [hotelId, data.vendorId, data.paidOn, data.method, round2(data.amount), data.bankAccountId ?? null, data.reference ?? null, actorId]
    );
    const pay = rows[0];
    if (data.allocations?.length) {
      let sum = 0;
      for (const a of data.allocations) {
        sum += Number(a.amount);
        const billRes = await client.query(
          `SELECT * FROM ap_bills WHERE id = $1 AND hotel_id = $2 AND vendor_id = $3 FOR UPDATE`,
          [a.billId, hotelId, data.vendorId]
        );
        const bill = billRes.rows[0];
        if (!bill) throw new AppError(404, `AP bill ${a.billId} not found`);
        if (!['approved', 'part_paid'].includes(bill.status)) throw new AppError(409, 'AP bill must be approved before payment');
        const newPaid = round2(Number(bill.paid_amount) + Number(a.amount));
        if (newPaid > Number(bill.total)) throw new AppError(409, 'Allocation exceeds bill balance');
        await client.query(`INSERT INTO ap_allocations (payment_id, bill_id, amount) VALUES ($1,$2,$3)`, [pay.id, a.billId, round2(a.amount)]);
        await client.query(`UPDATE ap_bills SET paid_amount = $1, status = $2 WHERE id = $3`, [newPaid, newPaid === Number(bill.total) ? 'paid' : 'part_paid', a.billId]);
      }
      if (round2(sum) > round2(data.amount)) throw new AppError(400, 'Total allocations exceed payment amount');
    }
    return pay;
  });
  await writeAuditLog({ actorId, hotelId, action: 'ap_payment.create', entity: 'ap_payment', entityId: payment.id, meta: { amount: data.amount } });
  return payment;
}

export async function approveApPayment(hotelId, id, actorId) {
  assertUuid(id, 'AP payment id');
  const existing = await query(`SELECT * FROM ap_payments WHERE id = $1 AND hotel_id = $2`, [id, hotelId]);
  if (!existing.rows[0]) throw new AppError(404, 'AP payment not found');
  if (existing.rows[0].created_by === actorId) throw new AppError(403, 'Creator cannot approve their own payment run');
  const { rows } = await query(`UPDATE ap_payments SET approved_by = $1 WHERE id = $2 RETURNING *`, [actorId, id]);
  await writeAuditLog({ actorId, hotelId, action: 'ap_payment.approve', entity: 'ap_payment', entityId: id });
  return rows[0];
}

// ---------- AR Receipts & Ageing ----------
export async function listArReceipts(hotelId) {
  const { rows } = await query(`SELECT * FROM ar_receipts WHERE hotel_id = $1 ORDER BY received_on DESC`, [hotelId]);
  return rows;
}

export async function createArReceipt(hotelId, data, actorId) {
  const receipt = await tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO ar_receipts (hotel_id, company_id, received_on, method, amount, reference, bank_account_id)
       VALUES ($1,$2,$3::date,$4,$5,$6,$7) RETURNING *`,
      [hotelId, data.companyId, data.receivedOn, data.method, round2(data.amount), data.reference ?? null, data.bankAccountId ?? null]
    );
    const rec = rows[0];
    if (data.allocations?.length) {
      let sum = 0;
      for (const a of data.allocations) {
        sum += Number(a.amount);
        const inv = await client.query(`SELECT id FROM invoices WHERE id = $1 AND hotel_id = $2`, [a.invoiceId, hotelId]);
        if (!inv.rows[0]) throw new AppError(404, `Invoice ${a.invoiceId} not found`);
        await client.query(`INSERT INTO ar_allocations (receipt_id, invoice_id, amount) VALUES ($1,$2,$3)`, [rec.id, a.invoiceId, round2(a.amount)]);
      }
      if (round2(sum) > round2(data.amount)) throw new AppError(400, 'Total allocations exceed receipt amount');
    }
    return rec;
  });
  await writeAuditLog({ actorId, hotelId, action: 'ar.receipt', entity: 'ar_receipt', entityId: receipt.id, meta: { amount: data.amount } });
  return receipt;
}

export async function getArAgeing(hotelId) {
  const { rows } = await query(
    `SELECT f.company_id, c.name AS company_name,
            COALESCE(SUM(f.balance), 0)::numeric(14,2) AS outstanding
     FROM folios f
     LEFT JOIN companies c ON c.id = f.company_id
     WHERE f.hotel_id = $1 AND f.folio_type = 'city_ledger' AND f.balance > 0
     GROUP BY f.company_id, c.name
     ORDER BY outstanding DESC`,
    [hotelId]
  );
  return rows;
}

// ---------- Bank Accounts & Reconciliation ----------
export async function listBankAccounts(hotelId) {
  const { rows } = await query(`SELECT * FROM bank_accounts WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}

export async function createBankAccount(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO bank_accounts (hotel_id, name, bank_name, account_last4, currency_code, gl_account_id)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [hotelId, data.name, data.bankName ?? null, data.accountLast4 ?? null, data.currencyCode, data.glAccountId ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'bank_account.create', entity: 'bank_account', entityId: rows[0].id });
  return rows[0];
}

export async function importBankStatementLines(hotelId, bankAccountId, lines, actorId) {
  assertUuid(bankAccountId, 'bank account id');
  const acct = await query(`SELECT id FROM bank_accounts WHERE id = $1 AND hotel_id = $2`, [bankAccountId, hotelId]);
  if (!acct.rows[0]) throw new AppError(404, 'Bank account not found');
  let inserted = 0;
  let duplicates = 0;
  for (const line of lines) {
    const hash = line.importHash || sha256(`${line.txnDate}|${line.amount}|${line.reference || ''}|${line.description || ''}`);
    const r = await query(
      `INSERT INTO bank_statement_lines (bank_account_id, txn_date, description, reference, amount, import_hash)
       VALUES ($1,$2::date,$3,$4,$5,$6)
       ON CONFLICT (bank_account_id, import_hash) DO NOTHING`,
      [bankAccountId, line.txnDate, line.description ?? null, line.reference ?? null, round2(line.amount), hash]
    );
    if (r.rowCount > 0) inserted++;
    else duplicates++;
  }
  await writeAuditLog({ actorId, hotelId, action: 'bank.import', entity: 'bank_account', entityId: bankAccountId, meta: { inserted, duplicates } });
  return { inserted, duplicates };
}

export async function matchBankStatementLine(hotelId, lineId, data, actorId) {
  assertUuid(lineId, 'statement line id');
  return tx(async (client) => {
    const lineRes = await client.query(
      `SELECT bsl.* FROM bank_statement_lines bsl
       JOIN bank_accounts ba ON ba.id = bsl.bank_account_id
       WHERE bsl.id = $1 AND ba.hotel_id = $2 FOR UPDATE`,
      [lineId, hotelId]
    );
    if (!lineRes.rows[0]) throw new AppError(404, 'Statement line not found');
    const { rows } = await client.query(
      `INSERT INTO bank_matches (statement_line_id, match_type, match_id, amount, matched_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [lineId, data.matchType, data.matchId, round2(data.amount), actorId]
    );
    await client.query(`UPDATE bank_statement_lines SET status = 'matched' WHERE id = $1`, [lineId]);
    await writeAuditLog({ actorId, hotelId, action: 'bank.reconcile', entity: 'bank_statement_line', entityId: lineId, meta: data });
    return rows[0];
  });
}

// ---------- Budgets & Fixed Assets ----------
export async function listBudgets(hotelId, fiscalYear) {
  const { rows } = fiscalYear
    ? await query(`SELECT b.*, ga.code AS account_code, ga.name AS account_name FROM budgets b JOIN gl_accounts ga ON ga.id = b.account_id WHERE b.hotel_id = $1 AND b.fiscal_year = $2 ORDER BY ga.code, b.month`, [hotelId, Number(fiscalYear)])
    : await query(`SELECT b.*, ga.code AS account_code, ga.name AS account_name FROM budgets b JOIN gl_accounts ga ON ga.id = b.account_id WHERE b.hotel_id = $1 ORDER BY b.fiscal_year DESC, ga.code, b.month`, [hotelId]);
  return rows;
}

export async function upsertBudget(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO budgets (hotel_id, fiscal_year, account_id, month, amount)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (hotel_id, fiscal_year, account_id, month)
     DO UPDATE SET amount = EXCLUDED.amount RETURNING *`,
    [hotelId, data.fiscalYear, data.accountId, data.month, round2(data.amount)]
  );
  await writeAuditLog({ actorId, hotelId, action: 'budget.edit', entity: 'budget', entityId: data.accountId, meta: data });
  return rows[0];
}

export async function listFixedAssets(hotelId) {
  const { rows } = await query(`SELECT * FROM fixed_assets WHERE hotel_id = $1 ORDER BY in_service_date DESC`, [hotelId]);
  return rows;
}

export async function createFixedAsset(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO fixed_assets (hotel_id, asset_id, name, cost, in_service_date, method, useful_life_months, salvage_value)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8) RETURNING *`,
    [hotelId, data.assetId ?? null, data.name, round2(data.cost), data.inServiceDate, data.method, data.usefulLifeMonths, round2(data.salvageValue)]
  );
  await writeAuditLog({ actorId, hotelId, action: 'fixed_asset.create', entity: 'fixed_asset', entityId: rows[0].id });
  return rows[0];
}

export async function runDepreciation(hotelId, periodEnd, actorId) {
  const result = await tx(async (client) => {
    const { rows: assets } = await client.query(
      `SELECT * FROM fixed_assets WHERE hotel_id = $1 AND status = 'active' AND in_service_date <= $2::date FOR UPDATE`,
      [hotelId, periodEnd]
    );
    const entries = [];
    for (const a of assets) {
      const existing = await client.query(`SELECT 1 FROM depreciation_entries WHERE asset_id = $1 AND period_end = $2::date`, [a.id, periodEnd]);
      if (existing.rowCount > 0) continue;
      const depreciable = Number(a.cost) - Number(a.salvage_value);
      const remaining = round2(depreciable - Number(a.accumulated_depreciation));
      if (remaining <= 0) continue;
      const monthly = a.method === 'straight_line'
        ? round2(depreciable / Number(a.useful_life_months))
        : round2((Number(a.cost) - Number(a.accumulated_depreciation)) * (2 / Number(a.useful_life_months)));
      const amount = Math.min(monthly, remaining);
      await client.query(`INSERT INTO depreciation_entries (asset_id, period_end, amount) VALUES ($1,$2::date,$3)`, [a.id, periodEnd, amount]);
      await client.query(`UPDATE fixed_assets SET accumulated_depreciation = accumulated_depreciation + $1 WHERE id = $2`, [amount, a.id]);
      entries.push({ assetId: a.id, amount });
    }
    return entries;
  });
  await writeAuditLog({ actorId, hotelId, action: 'fixed_asset.depreciate', entity: 'fixed_asset', meta: { periodEnd, count: result.length } });
  return { periodEnd, entries: result };
}

// ---------- Domain 21: Legal Entities & Intercompany ----------
export async function listLegalEntities() {
  const { rows } = await query(`SELECT * FROM legal_entities ORDER BY name`);
  return rows;
}

export async function createLegalEntity(data, actorId) {
  const { rows } = await query(
    `INSERT INTO legal_entities (name, tax_registration_no, country_code, base_currency, fiscal_year_start_month, address)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [data.name, data.taxRegistrationNo ?? null, data.countryCode, data.baseCurrency, data.fiscalYearStartMonth, data.address ?? null]
  );
  await writeAuditLog({ actorId, action: 'legal_entity.create', entity: 'legal_entity', entityId: rows[0].id });
  return rows[0];
}

export async function updateLegalEntity(id, data, actorId) {
  assertUuid(id, 'legal entity id');
  const { rows } = await query(
    `UPDATE legal_entities SET
       name = COALESCE($1, name),
       tax_registration_no = COALESCE($2, tax_registration_no),
       country_code = COALESCE($3, country_code),
       base_currency = COALESCE($4, base_currency),
       fiscal_year_start_month = COALESCE($5, fiscal_year_start_month),
       address = COALESCE($6, address),
       is_active = COALESCE($7, is_active)
     WHERE id = $8 RETURNING *`,
    [data.name ?? null, data.taxRegistrationNo ?? null, data.countryCode ?? null, data.baseCurrency ?? null, data.fiscalYearStartMonth ?? null, data.address ?? null, data.isActive ?? null, id]
  );
  if (!rows[0]) throw new AppError(404, 'Legal entity not found');
  await writeAuditLog({ actorId, action: 'legal_entity.update', entity: 'legal_entity', entityId: id });
  return rows[0];
}

export async function linkHotelLegalEntity(hotelId, legalEntityId, actorId) {
  if (legalEntityId) assertUuid(legalEntityId, 'legal entity id');
  const { rows } = await query(`UPDATE hotels SET legal_entity_id = $1 WHERE id = $2 RETURNING id, name, legal_entity_id`, [legalEntityId, hotelId]);
  if (!rows[0]) throw new AppError(404, 'Hotel not found');
  await writeAuditLog({ actorId, hotelId, action: 'hotel.link_legal_entity', entity: 'hotel', entityId: hotelId, meta: { legalEntityId } });
  return rows[0];
}

export async function listIntercompany() {
  const { rows } = await query(`SELECT * FROM intercompany_transactions ORDER BY txn_date DESC`);
  return rows;
}

export async function createIntercompany(data, actorId) {
  const { rows } = await query(
    `INSERT INTO intercompany_transactions (from_entity_id, to_entity_id, description, amount, currency_code, txn_date)
     VALUES ($1,$2,$3,$4,$5,$6::date) RETURNING *`,
    [data.fromEntityId, data.toEntityId, data.description, round2(data.amount), data.currencyCode, data.txnDate]
  );
  await writeAuditLog({ actorId, action: 'intercompany.create', entity: 'intercompany_transaction', entityId: rows[0].id });
  return rows[0];
}

export async function updateIntercompanyStatus(id, status, actorId) {
  assertUuid(id, 'intercompany transaction id');
  const { rows } = await query(`UPDATE intercompany_transactions SET status = $1 WHERE id = $2 RETURNING *`, [status, id]);
  if (!rows[0]) throw new AppError(404, 'Intercompany transaction not found');
  await writeAuditLog({ actorId, action: `intercompany.${status}`, entity: 'intercompany_transaction', entityId: id });
  return rows[0];
}

// ---------- Domain 22: Tax Jurisdictions & Exemptions ----------
export async function listTaxJurisdictions() {
  const { rows } = await query(`SELECT * FROM tax_jurisdictions ORDER BY name`);
  return rows;
}

export async function createTaxJurisdiction(data, actorId) {
  const { rows } = await query(
    `INSERT INTO tax_jurisdictions (name, authority, country_code, region, city)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [data.name, data.authority ?? null, data.countryCode ?? null, data.region ?? null, data.city ?? null]
  );
  await writeAuditLog({ actorId, action: 'tax_jurisdiction.create', entity: 'tax_jurisdiction', entityId: rows[0].id });
  return rows[0];
}

export async function listTaxExemptions(hotelId) {
  const { rows } = await query(`SELECT * FROM tax_exemptions WHERE hotel_id = $1 ORDER BY valid_to DESC NULLS LAST`, [hotelId]);
  return rows;
}

export async function createTaxExemption(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO tax_exemptions (hotel_id, guest_id, company_id, exemption_type, certificate_no, valid_from, valid_to, jurisdiction_id, file_key)
     VALUES ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9) RETURNING *`,
    [hotelId, data.guestId ?? null, data.companyId ?? null, data.exemptionType, data.certificateNo ?? null, data.validFrom ?? null, data.validTo ?? null, data.jurisdictionId ?? null, data.fileKey ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'tax_exemption.create', entity: 'tax_exemption', entityId: rows[0].id });
  return rows[0];
}

export async function verifyTaxExemption(hotelId, id, actorId) {
  assertUuid(id, 'tax exemption id');
  const { rows } = await query(
    `UPDATE tax_exemptions SET verified_by = $1, verified_at = now(), is_active = TRUE WHERE id = $2 AND hotel_id = $3 RETURNING *`,
    [actorId, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Tax exemption not found');
  await writeAuditLog({ actorId, hotelId, action: 'tax_exemption.verify', entity: 'tax_exemption', entityId: id });
  return rows[0];
}

export async function revokeTaxExemption(hotelId, id, actorId) {
  assertUuid(id, 'tax exemption id');
  const { rows } = await query(
    `UPDATE tax_exemptions SET is_active = FALSE WHERE id = $1 AND hotel_id = $2 RETURNING *`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Tax exemption not found');
  await writeAuditLog({ actorId, hotelId, action: 'tax_exemption.revoke', entity: 'tax_exemption', entityId: id });
  return rows[0];
}

// ---------- Domain 23: Owners & Statements ----------
export async function listOwners() {
  const { rows } = await query(`SELECT * FROM owners ORDER BY name`);
  return rows;
}

export async function createOwner(data, actorId) {
  const { rows } = await query(
    `INSERT INTO owners (name, email, tax_registration_no, user_id) VALUES ($1,$2,$3,$4) RETURNING *`,
    [data.name, data.email ?? null, data.taxRegistrationNo ?? null, data.userId ?? null]
  );
  await writeAuditLog({ actorId, action: 'owner.create', entity: 'owner', entityId: rows[0].id });
  return rows[0];
}

export async function linkHotelOwner(hotelId, data, actorId) {
  const totalRes = await query(
    `SELECT COALESCE(SUM(share_percent), 0)::numeric AS total FROM hotel_owners WHERE hotel_id = $1 AND owner_id <> $2`,
    [hotelId, data.ownerId]
  );
  if (Number(totalRes.rows[0].total) + Number(data.sharePercent) > 100) {
    throw new AppError(400, 'Total ownership share cannot exceed 100%');
  }
  const { rows } = await query(
    `INSERT INTO hotel_owners (hotel_id, owner_id, share_percent)
     VALUES ($1,$2,$3)
     ON CONFLICT (hotel_id, owner_id) DO UPDATE SET share_percent = EXCLUDED.share_percent RETURNING *`,
    [hotelId, data.ownerId, data.sharePercent]
  );
  await writeAuditLog({ actorId, hotelId, action: 'owner.link', entity: 'hotel_owner', entityId: data.ownerId, meta: data });
  return rows[0];
}

export async function createManagementContract(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO management_contracts (hotel_id, valid_from, valid_to, fee_rules, reserve_percent)
     VALUES ($1,$2::date,$3::date,$4::jsonb,$5) RETURNING *`,
    [hotelId, data.validFrom, data.validTo ?? null, JSON.stringify(data.feeRules), data.reservePercent]
  );
  await writeAuditLog({ actorId, hotelId, action: 'management_contract.create', entity: 'management_contract', entityId: rows[0].id });
  return rows[0];
}

export async function listOwnerStatements(hotelId) {
  const { rows } = await query(`SELECT * FROM owner_statements WHERE hotel_id = $1 ORDER BY period DESC`, [hotelId]);
  return rows;
}

export async function generateOwnerStatement(hotelId, data, actorId) {
  const start = `${data.period}-01`;
  const revRes = await query(
    `SELECT COALESCE(SUM(room_revenue + fnb_revenue + other_revenue), 0)::numeric(14,2) AS revenue
     FROM daily_hotel_stats
     WHERE hotel_id = $1 AND business_date >= $2::date AND business_date < ($2::date + INTERVAL '1 month')`,
    [hotelId, start]
  );
  const revenue = Number(revRes.rows[0].revenue || 0);
  const expenses = round2(data.expenses);
  const mcRes = await query(
    `SELECT * FROM management_contracts WHERE hotel_id = $1 AND valid_from <= $2::date AND (valid_to IS NULL OR valid_to >= $2::date) ORDER BY valid_from DESC LIMIT 1`,
    [hotelId, start]
  );
  const basePct = Number(mcRes.rows[0]?.fee_rules?.base_percent ?? 0);
  const reservePct = Number(mcRes.rows[0]?.reserve_percent ?? 0);
  const managementFee = round2(revenue * (basePct / 100));
  const reserve = round2(revenue * (reservePct / 100));
  const net = round2(revenue - expenses - managementFee - reserve);

  const { rows } = await query(
    `INSERT INTO owner_statements (hotel_id, period, revenue, expenses, management_fee, reserve, net_distributable, status, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8::jsonb)
     ON CONFLICT (hotel_id, period) DO UPDATE SET
       revenue = EXCLUDED.revenue, expenses = EXCLUDED.expenses, management_fee = EXCLUDED.management_fee,
       reserve = EXCLUDED.reserve, net_distributable = EXCLUDED.net_distributable, detail = EXCLUDED.detail
     WHERE owner_statements.status = 'draft'
     RETURNING *`,
    [hotelId, data.period, revenue, expenses, managementFee, reserve, net, JSON.stringify({ basePct, reservePct })]
  );
  if (!rows[0]) throw new AppError(409, 'Statement for this period is already approved or published');
  await writeAuditLog({ actorId, hotelId, action: 'owner_statement.generate', entity: 'owner_statement', entityId: rows[0].id, meta: { period: data.period } });
  return rows[0];
}

export async function setOwnerStatementStatus(hotelId, id, status, actorId) {
  assertUuid(id, 'owner statement id');
  const { rows } = await query(
    `UPDATE owner_statements
     SET status = $1, approved_by = CASE WHEN $1 = 'approved' THEN $2 ELSE approved_by END
     WHERE id = $3 AND hotel_id = $4 RETURNING *`,
    [status, actorId, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Owner statement not found');
  await writeAuditLog({ actorId, hotelId, action: `owner_statement.${status}`, entity: 'owner_statement', entityId: id });
  return rows[0];
}

// ---------- Domain 24: Cashiering & Shifts ----------
export async function listCashierShifts(hotelId) {
  const { rows } = await query(`SELECT * FROM cashier_shifts WHERE hotel_id = $1 ORDER BY opened_at DESC LIMIT 100`, [hotelId]);
  return rows;
}

export async function openCashierShift(hotelId, data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO cashier_shifts (hotel_id, user_id, station, opening_float, status)
       VALUES ($1,$2,$3,$4,'open') RETURNING *`,
      [hotelId, actorId, data.station, round2(data.openingFloat)]
    );
    await writeAuditLog({ actorId, hotelId, action: 'cashier_shift.open', entity: 'cashier_shift', entityId: rows[0].id, meta: data });
    return rows[0];
  } catch (err) {
    if (err?.code === '23505') throw new AppError(409, 'User already has an open cashier shift');
    throw mapPgError(err, 'cashier shift');
  }
}

export async function closeCashierShift(hotelId, id, data, actorId) {
  assertUuid(id, 'shift id');
  const result = await tx(async (client) => {
    const sRes = await client.query(`SELECT * FROM cashier_shifts WHERE id = $1 AND hotel_id = $2 FOR UPDATE`, [id, hotelId]);
    const shift = sRes.rows[0];
    if (!shift) throw new AppError(404, 'Cashier shift not found');
    if (shift.status !== 'open') throw new AppError(409, 'Shift is not open');

    const payRes = await client.query(
      `SELECT method, COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount ELSE amount END), 0)::numeric(12,2) AS total
       FROM payments WHERE cashier_shift_id = $1 AND status = 'succeeded' GROUP BY method`,
      [id]
    );
    const movRes = await client.query(
      `SELECT movement_type, COALESCE(SUM(amount), 0)::numeric(12,2) AS total
       FROM cash_movements WHERE shift_id = $1 GROUP BY movement_type`,
      [id]
    );
    const byMethod = {};
    for (const r of payRes.rows) byMethod[r.method] = Number(r.total);
    let movDelta = 0;
    for (const m of movRes.rows) {
      if (m.movement_type === 'float_add' || m.movement_type === 'pickup') movDelta += Number(m.total);
      else movDelta -= Number(m.total);
    }
    const expectedCash = round2(Number(shift.opening_float) + Number(byMethod.cash || 0) + movDelta);
    const variance = round2(Number(data.countedCash) - expectedCash);
    const nextStatus = Math.abs(variance) > 0.01 ? 'variance_review' : 'closed';

    const { rows } = await client.query(
      `UPDATE cashier_shifts
       SET closed_at = now(), expected_cash = $1, counted_cash = $2, variance = $3,
           expected_by_method = $4::jsonb, counted_by_method = $5::jsonb, status = $6
       WHERE id = $7 RETURNING *`,
      [expectedCash, round2(data.countedCash), variance, JSON.stringify(byMethod), JSON.stringify(data.countedByMethod ?? {}), nextStatus, id]
    );
    return rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'cashier_shift.close', entity: 'cashier_shift', entityId: id, meta: { variance: result.variance, status: result.status } });
  return result;
}

export async function approveCashierShiftVariance(hotelId, id, actorId) {
  assertUuid(id, 'shift id');
  const { rows } = await query(
    `UPDATE cashier_shifts SET status = 'approved' WHERE id = $1 AND hotel_id = $2 AND status = 'variance_review' RETURNING *`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Shift awaiting variance review not found');
  await writeAuditLog({ actorId, hotelId, action: 'cashier_shift.approve_variance', entity: 'cashier_shift', entityId: id });
  return rows[0];
}

export async function createCashMovement(hotelId, shiftId, data, actorId) {
  assertUuid(shiftId, 'shift id');
  const shiftRes = await query(`SELECT id, status FROM cashier_shifts WHERE id = $1 AND hotel_id = $2`, [shiftId, hotelId]);
  if (!shiftRes.rows[0]) throw new AppError(404, 'Cashier shift not found');
  if (shiftRes.rows[0].status !== 'open') throw new AppError(409, 'Shift is not open');
  const { rows } = await query(
    `INSERT INTO cash_movements (shift_id, movement_type, amount, reason, receipt_file_key)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [shiftId, data.movementType, round2(data.amount), data.reason, data.receiptFileKey ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'cash_movement.create', entity: 'cash_movement', entityId: rows[0].id, meta: data });
  return rows[0];
}

// ---------- Domain 25: Stored Value (Gift Cards / Vouchers / Deposits) ----------
const SAFE_SV_COLS = 'id, hotel_id, kind, code_suffix, currency_code, balance, expires_at, guest_id, reservation_id, status';

export async function listStoredValueAccounts(hotelId) {
  const { rows } = await query(`SELECT ${SAFE_SV_COLS} FROM stored_value_accounts WHERE hotel_id = $1 ORDER BY id DESC LIMIT 100`, [hotelId]);
  return rows;
}

export async function issueStoredValue(hotelId, data, actorId) {
  const rawCode = data.code || `SV-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const codeHash = sha256(rawCode);
  const codeSuffix = rawCode.slice(-4);
  const created = await tx(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO stored_value_accounts (hotel_id, kind, code_hash, code_suffix, currency_code, balance, expires_at, guest_id, reservation_id, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,'active') RETURNING ${SAFE_SV_COLS}`,
      [hotelId, data.kind, codeHash, codeSuffix, data.currencyCode, round2(data.amount), data.expiresAt ?? null, data.guestId ?? null, data.reservationId ?? null]
    );
    await client.query(
      `INSERT INTO stored_value_ledger (account_id, txn_type, amount, balance_after, ref_type, created_by)
       VALUES ($1,'issue',$2,$2,'manual',$3)`,
      [rows[0].id, round2(data.amount), actorId]
    );
    return rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'stored_value.issue', entity: 'stored_value_account', entityId: created.id, meta: { kind: data.kind, amount: data.amount } });
  // Raw code shown only once upon issuance
  return { ...created, code: rawCode };
}

export async function mutateStoredValue(hotelId, id, txnType, data, actorId) {
  assertUuid(id, 'stored value account id');
  const updated = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM stored_value_accounts WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const acct = rows[0];
    if (!acct) throw new AppError(404, 'Stored value account not found');
    if (acct.status === 'void' || acct.status === 'expired') throw new AppError(409, `Account is ${acct.status}`);
    if (txnType === 'redeem' && acct.expires_at && new Date(acct.expires_at) < new Date(new Date().toISOString().slice(0, 10))) {
      throw new AppError(409, 'Stored value account has expired');
    }
    const delta = txnType === 'redeem' ? -round2(data.amount) : round2(data.amount);
    const newBalance = round2(Number(acct.balance) + delta);
    if (newBalance < 0) throw new AppError(409, 'Insufficient stored value balance');
    const newStatus = newBalance === 0 && txnType === 'redeem' ? 'exhausted' : 'active';
    const upd = await client.query(
      `UPDATE stored_value_accounts SET balance = $1, status = $2 WHERE id = $3 RETURNING ${SAFE_SV_COLS}`,
      [newBalance, newStatus, id]
    );
    await client.query(
      `INSERT INTO stored_value_ledger (account_id, txn_type, amount, balance_after, ref_type, ref_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, txnType, delta, newBalance, data.refType ?? null, data.refId ?? null, actorId]
    );
    return upd.rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: `stored_value.${txnType}`, entity: 'stored_value_account', entityId: id, meta: { amount: data.amount } });
  return updated;
}

export async function voidStoredValue(hotelId, id, actorId) {
  assertUuid(id, 'stored value account id');
  const { rows } = await query(
    `UPDATE stored_value_accounts SET status = 'void' WHERE id = $1 AND hotel_id = $2 RETURNING ${SAFE_SV_COLS}`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Stored value account not found');
  await writeAuditLog({ actorId, hotelId, action: 'stored_value.void', entity: 'stored_value_account', entityId: id });
  return rows[0];
}

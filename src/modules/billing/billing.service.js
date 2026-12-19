import { query, tx } from '../../database/db.js';
import { enqueueOutboxEvent } from '../../common/outbox.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { addDays } from '../../common/dates.js';
import { getEffectiveTaxRules } from '../tax-rules/tax-rules.service.js';
import { processNoShows } from '../reservations/reservations.service.js';
import { buildDailyStats } from '../reports/reports.service.js';
import { getPaymentGateway } from './payment-gateway.js';
import {
  calculateTaxesForCharge,
  ensureStarterChargeCodes,
  generateFolioNo,
  getChargeCodeByCode,
  getFiscalYear,
  getOrInitBusinessDate,
  round2,
} from './billing.helpers.js';

function mapUniqueError(err, msg) {
  if (err?.code === '23505') throw new AppError(409, msg);
  throw err;
}

async function ensureHotel(executor, hotelId) {
  const { rows } = await executor.query(
    `SELECT id, code, currency_code, timezone FROM hotels WHERE id = $1 AND deleted_at IS NULL`,
    [hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Hotel not found');
  return rows[0];
}

async function updateFolioBalance(client, folioId, delta) {
  const { rows } = await client.query(
    `UPDATE folios
     SET balance = balance + $2
     WHERE id = $1
     RETURNING balance`,
    [folioId, round2(delta)]
  );
  return Number(rows[0].balance);
}

export async function getRealStayBalance(client, stayId) {
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(balance), 0)::numeric(12,2) AS balance
     FROM folios
     WHERE stay_id = $1 AND status <> 'closed'`,
    [stayId]
  );
  return Number(rows[0]?.balance ?? 0);
}

// ---------- Charge Codes ----------

export async function listChargeCodes(hotelId) {
  await ensureHotel({ query }, hotelId);
  const { rows } = await query(
    `SELECT id, hotel_id, code, name, category, tax_applies_to, department, is_active
     FROM charge_codes
     WHERE hotel_id = $1
     ORDER BY category, code`,
    [hotelId]
  );
  return rows;
}

export async function createChargeCode(hotelId, data, actor) {
  await ensureHotel({ query }, hotelId);
  let cc;
  try {
    const { rows } = await query(
      `INSERT INTO charge_codes (hotel_id, code, name, category, tax_applies_to, department, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, hotel_id, code, name, category, tax_applies_to, department, is_active`,
      [hotelId, data.code, data.name, data.category, data.tax_applies_to ?? null, data.department ?? null, data.is_active]
    );
    cc = rows[0];
  } catch (err) {
    mapUniqueError(err, 'Charge code already exists for this hotel');
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'charge_code.create',
    entity: 'charge_code',
    entityId: cc.id,
    hotelId,
    meta: { code: cc.code, category: cc.category },
  });
  return cc;
}

export async function updateChargeCode(hotelId, id, data, actor) {
  const { rows: existingRows } = await query(
    `SELECT * FROM charge_codes WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  const existing = existingRows[0];
  if (!existing) throw new AppError(404, 'Charge code not found');

  const { rows } = await query(
    `UPDATE charge_codes
     SET name = $3, category = $4, tax_applies_to = $5, department = $6, is_active = $7
     WHERE id = $1 AND hotel_id = $2
     RETURNING id, hotel_id, code, name, category, tax_applies_to, department, is_active`,
    [
      id,
      hotelId,
      data.name ?? existing.name,
      data.category ?? existing.category,
      data.tax_applies_to !== undefined ? data.tax_applies_to : existing.tax_applies_to,
      data.department !== undefined ? data.department : existing.department,
      data.is_active ?? existing.is_active,
    ]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'charge_code.update',
    entity: 'charge_code',
    entityId: id,
    hotelId,
    meta: { updatedFields: Object.keys(data) },
  });
  return rows[0];
}

export async function deleteChargeCode(hotelId, id, actor) {
  const { rowCount: used } = await query(
    `SELECT 1 FROM folio_transactions WHERE charge_code_id = $1 LIMIT 1`,
    [id]
  );
  if (used > 0) {
    throw new AppError(409, 'Cannot delete charge code with existing transactions; deactivate it instead');
  }

  const { rows } = await query(
    `DELETE FROM charge_codes WHERE id = $1 AND hotel_id = $2 RETURNING id, code`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Charge code not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'charge_code.delete',
    entity: 'charge_code',
    entityId: id,
    hotelId,
    meta: { code: rows[0].code },
  });
}

// ---------- Folios & Ledger ----------

export async function openFolioInTx(client, hotelId, data = {}) {
  const hotel = await ensureHotel(client, hotelId);
  await ensureStarterChargeCodes(client, hotelId);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const folioNo = generateFolioNo(hotel.code || 'HTL');
    try {
      const { rows } = await client.query(
        `INSERT INTO folios (hotel_id, folio_no, folio_type, reservation_id, stay_id, guest_id, company_id, currency_code, status, balance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', 0)
         RETURNING *`,
        [
          hotelId,
          folioNo,
          data.folio_type ?? 'guest',
          data.reservation_id ?? null,
          data.stay_id ?? null,
          data.guest_id ?? null,
          data.company_id ?? null,
          hotel.currency_code,
        ]
      );
      return rows[0];
    } catch (err) {
      if (err?.code === '23505') continue;
      throw err;
    }
  }
  throw new AppError(500, 'Could not generate unique folio number');
}

export async function openFolio(hotelId, data, actor) {
  const folio = await tx(async (client) => openFolioInTx(client, hotelId, data));
  await writeAuditLog({
    actorId: actor.id,
    action: 'folio.create',
    entity: 'folio',
    entityId: folio.id,
    hotelId,
    meta: { folio_no: folio.folio_no, folio_type: folio.folio_type },
  });
  return folio;
}

export async function listFolios(hotelId, { stayId, reservationId, status } = {}) {
  const conditions = ['hotel_id = $1'];
  const params = [hotelId];
  if (stayId) {
    params.push(stayId);
    conditions.push(`stay_id = $${params.length}`);
  }
  if (reservationId) {
    params.push(reservationId);
    conditions.push(`reservation_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const { rows } = await query(
    `SELECT * FROM folios WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC LIMIT 200`,
    params
  );
  return rows;
}

export async function getFolioById(hotelId, folioId, executor = { query }) {
  const { rows } = await executor.query(
    `SELECT * FROM folios WHERE id = $1 AND hotel_id = $2`,
    [folioId, hotelId]
  );
  const folio = rows[0];
  if (!folio) throw new AppError(404, 'Folio not found');

  const { rows: entries } = await executor.query(
    `SELECT ft.*, cc.code AS charge_code, cc.name AS charge_code_name,
            ft.business_date::text AS business_date
     FROM folio_transactions ft
     JOIN charge_codes cc ON cc.id = ft.charge_code_id
     WHERE ft.folio_id = $1
     ORDER BY ft.id ASC`,
    [folioId]
  );

  return { ...folio, entries };
}

export async function postChargeInTx(client, hotelId, folioId, data, actorId = null) {
  const { rows: folioRows } = await client.query(
    `SELECT id, status, balance, currency_code FROM folios WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
    [folioId, hotelId]
  );
  const folio = folioRows[0];
  if (!folio) throw new AppError(404, 'Folio not found');
  if (folio.status === 'closed') throw new AppError(409, 'Cannot post to a closed folio');

  const { rows: ccRows } = await client.query(
    `SELECT id, code, name, tax_applies_to, is_active
     FROM charge_codes
     WHERE id = $1 AND hotel_id = $2`,
    [data.charge_code_id, hotelId]
  );
  const cc = ccRows[0];
  if (!cc || !cc.is_active) throw new AppError(400, 'Active charge code not found for this hotel');

  const businessDate = await getOrInitBusinessDate(client, hotelId);
  const quantity = Number(data.quantity ?? 1);
  const unitAmount = round2(data.unit_amount);
  const chargeAmount = round2(quantity * unitAmount);

  const { rows: chargeRows } = await client.query(
    `INSERT INTO folio_transactions (
       folio_id, hotel_id, business_date, charge_code_id, txn_type,
       description, quantity, amount, source, source_ref, created_by
     )
     VALUES ($1,$2,$3::date,$4,'charge',$5,$6,$7,$8,$9,$10)
     RETURNING *, business_date::text AS business_date`,
    [
      folioId,
      hotelId,
      businessDate,
      cc.id,
      data.description ?? cc.name,
      quantity,
      chargeAmount,
      data.source ?? 'manual',
      data.source_ref ?? null,
      actorId,
    ]
  );
  const chargeTxn = chargeRows[0];

  const taxTxns = [];
  let balanceDelta = chargeAmount;

  if (cc.tax_applies_to) {
    const taxRules = await getEffectiveTaxRules(hotelId, businessDate, cc.tax_applies_to);
    const { lines, exclusiveTotal } = calculateTaxesForCharge(chargeAmount, unitAmount, taxRules);

    const taxCode = await getChargeCodeByCode(client, hotelId, 'ROOM_TAX') ?? cc;
    for (const line of lines) {
      const { rows: taxRows } = await client.query(
        `INSERT INTO folio_transactions (
           folio_id, hotel_id, business_date, charge_code_id, txn_type,
           description, quantity, amount, parent_txn_id, tax_rule_snapshot, source, created_by
         )
         VALUES ($1,$2,$3::date,$4,'tax',$5,1,$6,$7,$8::jsonb,$9,$10)
         RETURNING *, business_date::text AS business_date`,
        [
          folioId,
          hotelId,
          businessDate,
          taxCode.id,
          `${line.name} (${line.rate_percent}%)`,
          line.is_inclusive ? 0 : line.amount,
          chargeTxn.id,
          JSON.stringify(line),
          data.source ?? 'manual',
          actorId,
        ]
      );
      taxTxns.push(taxRows[0]);
    }
    balanceDelta = round2(balanceDelta + exclusiveTotal);
  }

  const newBalance = await updateFolioBalance(client, folioId, balanceDelta);
  return { charge: chargeTxn, taxes: taxTxns, balance: newBalance };
}

export async function postCharge(hotelId, folioId, data, actor) {
  const result = await tx(async (client) => postChargeInTx(client, hotelId, folioId, data, actor.id));
  await writeAuditLog({
    actorId: actor.id,
    action: 'folio.charge',
    entity: 'folio',
    entityId: folioId,
    hotelId,
    meta: { txn_id: result.charge.id, amount: result.charge.amount, balance: result.balance },
  });
  return result;
}

export async function postAdjustment(hotelId, folioId, data, actor) {
  const result = await tx(async (client) => {
    const { rows: folioRows } = await client.query(
      `SELECT id, status FROM folios WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [folioId, hotelId]
    );
    const folio = folioRows[0];
    if (!folio) throw new AppError(404, 'Folio not found');
    if (folio.status === 'closed') throw new AppError(409, 'Cannot adjust a closed folio');

    await ensureStarterChargeCodes(client, hotelId);
    const cc = data.charge_code_id
      ? { id: data.charge_code_id }
      : await getChargeCodeByCode(client, hotelId, 'ADJUST');
    if (!cc) throw new AppError(400, 'Adjustment charge code not found');

    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const amount = round2(data.amount);

    const { rows } = await client.query(
      `INSERT INTO folio_transactions (
         folio_id, hotel_id, business_date, charge_code_id, txn_type,
         description, quantity, amount, source, created_by
       )
       VALUES ($1,$2,$3::date,$4,'adjustment',$5,1,$6,'manual',$7)
       RETURNING *, business_date::text AS business_date`,
      [folioId, hotelId, businessDate, cc.id, data.reason, amount, actor.id]
    );

    const balance = await updateFolioBalance(client, folioId, amount);
    return { entry: rows[0], balance };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'folio.adjustment',
    entity: 'folio',
    entityId: folioId,
    hotelId,
    meta: { amount: data.amount, reason: data.reason, balance: result.balance },
  });
  return result;
}

export async function voidFolioEntry(hotelId, entryId, { reason }, actor) {
  const result = await tx(async (client) => {
    const { rows: origRows } = await client.query(
      `SELECT * FROM folio_transactions WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [entryId, hotelId]
    );
    const orig = origRows[0];
    if (!orig) throw new AppError(404, 'Folio entry not found');

    const { rowCount: alreadyReversed } = await client.query(
      `SELECT 1 FROM folio_transactions WHERE reverses_txn_id = $1 LIMIT 1`,
      [entryId]
    );
    if (alreadyReversed > 0) throw new AppError(409, 'Entry has already been voided');

    await client.query(`SELECT id FROM folios WHERE id = $1 FOR UPDATE`, [orig.folio_id]);
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const reverseAmount = round2(-Number(orig.amount));

    const { rows: revRows } = await client.query(
      `INSERT INTO folio_transactions (
         folio_id, hotel_id, business_date, charge_code_id, txn_type,
         description, quantity, amount, reverses_txn_id, source, created_by
       )
       VALUES ($1,$2,$3::date,$4,$5,$6,1,$7,$8,'manual',$9)
       RETURNING *, business_date::text AS business_date`,
      [
        orig.folio_id,
        hotelId,
        businessDate,
        orig.charge_code_id,
        orig.txn_type,
        `VOID: ${reason}`,
        reverseAmount,
        orig.id,
        actor.id,
      ]
    );

    let totalDelta = reverseAmount;

    // Also reverse any child tax lines linked to this charge.
    const { rows: childTaxes } = await client.query(
      `SELECT * FROM folio_transactions WHERE parent_txn_id = $1`,
      [orig.id]
    );
    for (const tax of childTaxes) {
      const taxRev = round2(-Number(tax.amount));
      if (taxRev !== 0) {
        await client.query(
          `INSERT INTO folio_transactions (
             folio_id, hotel_id, business_date, charge_code_id, txn_type,
             description, quantity, amount, reverses_txn_id, source, created_by
           )
           VALUES ($1,$2,$3::date,$4,'tax',$5,1,$6,$7,'manual',$8)`,
          [orig.folio_id, hotelId, businessDate, tax.charge_code_id, `VOID TAX: ${reason}`, taxRev, tax.id, actor.id]
        );
        totalDelta = round2(totalDelta + taxRev);
      }
    }

    const balance = await updateFolioBalance(client, orig.folio_id, totalDelta);
    return { folio_id: orig.folio_id, reversal: revRows[0], balance };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'folio.void',
    entity: 'folio_transaction',
    entityId: entryId,
    hotelId,
    meta: { reason, folio_id: result.folio_id, balance: result.balance },
  });
  return result;
}

export async function transferBetweenFolios(hotelId, fromFolioId, { to_folio_id, amount, description }, actor) {
  if (fromFolioId === to_folio_id) {
    throw new AppError(400, 'Cannot transfer to the same folio');
  }

  const result = await tx(async (client) => {
    // Lock both folios in deterministic ID order to avoid deadlocks.
    const ids = [fromFolioId, to_folio_id].sort();
    const { rows: folios } = await client.query(
      `SELECT id, status, currency_code FROM folios
       WHERE id = ANY($1::uuid[]) AND hotel_id = $2
       ORDER BY id ASC
       FOR UPDATE`,
      [ids, hotelId]
    );
    if (folios.length !== 2) throw new AppError(404, 'One or both folios not found in this hotel');
    if (folios.some((f) => f.status === 'closed')) throw new AppError(409, 'Cannot transfer on a closed folio');
    if (folios[0].currency_code !== folios[1].currency_code) {
      throw new AppError(400, 'Cannot transfer between folios with different currencies');
    }

    await ensureStarterChargeCodes(client, hotelId);
    const cc = await getChargeCodeByCode(client, hotelId, 'ADJUST');
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const amt = round2(amount);

    const { rows: outRows } = await client.query(
      `INSERT INTO folio_transactions (
         folio_id, hotel_id, business_date, charge_code_id, txn_type, description, amount, source, source_ref, created_by
       )
       VALUES ($1,$2,$3::date,$4,'transfer',$5,$6,'transfer',$7,$8)
       RETURNING id`,
      [fromFolioId, hotelId, businessDate, cc.id, `Transfer out: ${description}`, -amt, to_folio_id, actor.id]
    );

    const { rows: inRows } = await client.query(
      `INSERT INTO folio_transactions (
         folio_id, hotel_id, business_date, charge_code_id, txn_type, description, amount, source, source_ref, created_by
       )
       VALUES ($1,$2,$3::date,$4,'transfer',$5,$6,'transfer',$7,$8)
       RETURNING id`,
      [to_folio_id, hotelId, businessDate, cc.id, `Transfer in: ${description}`, amt, fromFolioId, actor.id]
    );

    const fromBalance = await updateFolioBalance(client, fromFolioId, -amt);
    const toBalance = await updateFolioBalance(client, to_folio_id, amt);

    return { from_txn_id: outRows[0].id, to_txn_id: inRows[0].id, from_balance: fromBalance, to_balance: toBalance };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'folio.transfer',
    entity: 'folio',
    entityId: fromFolioId,
    hotelId,
    meta: { to_folio_id, amount, description },
  });
  return result;
}

// ---------- Payments, Webhooks, Refunds ----------

async function postPaymentToFolioInTx(client, payment, actorId = null) {
  if (!payment.folio_id) return null;
  await ensureStarterChargeCodes(client, payment.hotel_id);
  const codeName = payment.method === 'cash' ? 'CASH' : payment.method === 'upi' ? 'UPI' : 'CARD';
  const cc = await getChargeCodeByCode(client, payment.hotel_id, codeName)
    ?? await getChargeCodeByCode(client, payment.hotel_id, 'CASH');
  const businessDate = await getOrInitBusinessDate(client, payment.hotel_id);

  await client.query(`SELECT id FROM folios WHERE id = $1 FOR UPDATE`, [payment.folio_id]);
  const { rows } = await client.query(
    `INSERT INTO folio_transactions (
       folio_id, hotel_id, business_date, charge_code_id, txn_type,
       description, quantity, amount, source, source_ref, created_by
     )
     VALUES ($1,$2,$3::date,$4,'payment',$5,1,$6,'payment',$7,$8)
     RETURNING id`,
    [
      payment.folio_id,
      payment.hotel_id,
      businessDate,
      cc.id,
      `Payment (${payment.method}${payment.card_last4 ? ` ••••${payment.card_last4}` : ''})`,
      round2(-Number(payment.amount)),
      payment.id,
      actorId,
    ]
  );
  await updateFolioBalance(client, payment.folio_id, -Number(payment.amount));
  return rows[0].id;
}

export async function createPayment(hotelId, data, actor, idempotencyKey = null) {
  if (idempotencyKey) {
    const existing = await query(
      `SELECT * FROM payments WHERE hotel_id = $1 AND idempotency_key = $2`,
      [hotelId, idempotencyKey]
    );
    if (existing.rows[0]) return { payment: existing.rows[0], replayed: true };
  }

  const hotel = await ensureHotel({ query }, hotelId);
  const isImmediate = data.method === 'cash' || data.method === 'bank_transfer' || data.method === 'company_account';

  let checkout = null;
  let payment = await tx(async (client) => {
    if (data.folio_id) {
      const { rows: fRows } = await client.query(
        `SELECT id, status, currency_code FROM folios WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
        [data.folio_id, hotelId]
      );
      if (fRows.length === 0) throw new AppError(404, 'Folio not found');
      if (fRows[0].status === 'closed') throw new AppError(409, 'Cannot pay on a closed folio');
    }

    const { rows } = await client.query(
      `INSERT INTO payments (
         hotel_id, folio_id, reservation_id, pos_order_id, method, kind, amount, currency_code,
         status, gateway, card_brand, card_last4, idempotency_key, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        hotelId,
        data.folio_id ?? null,
        data.reservation_id ?? null,
        data.pos_order_id ?? null,
        data.method,
        data.kind,
        round2(data.amount),
        hotel.currency_code,
        isImmediate ? 'captured' : 'pending',
        isImmediate ? null : (data.gateway ?? 'mock'),
        data.card_brand ?? null,
        data.card_last4 ?? null,
        idempotencyKey,
        actor.id,
      ]
    );
    const created = rows[0];

    if (isImmediate && created.folio_id) {
      await postPaymentToFolioInTx(client, created, actor.id);
    }

    return created;
  });

  // External gateway call happens OUTSIDE the database transaction.
  if (!isImmediate) {
    const adapter = getPaymentGateway(data.gateway ?? 'mock');
    checkout = await adapter.createCheckout({
      paymentId: payment.id,
      amount: Number(payment.amount),
      currencyCode: payment.currency_code,
    });
    const { rows } = await query(
      `UPDATE payments SET gateway_ref = $2, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [payment.id, checkout.gatewayRef]
    );
    payment = rows[0];
  }

  await writeAuditLog({
    actorId: actor.id,
    action: 'payment.create',
    entity: 'payment',
    entityId: payment.id,
    hotelId,
    meta: { method: payment.method, amount: payment.amount, status: payment.status },
  });

  return { payment, checkoutUrl: checkout?.checkoutUrl ?? null, replayed: false };
}

export async function getPaymentById(hotelId, paymentId) {
  const { rows } = await query(
    `SELECT * FROM payments WHERE id = $1 AND hotel_id = $2`,
    [paymentId, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Payment not found');

  const { rows: refunds } = await query(
    `SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at DESC`,
    [paymentId]
  );
  return { ...rows[0], refunds };
}

export async function processPaymentWebhook(gatewayName, rawBody, signature, payload) {
  const adapter = getPaymentGateway(gatewayName);
  if (!adapter.verifyWebhook(rawBody, signature)) {
    throw new AppError(401, 'Invalid webhook signature');
  }

  const eventId = payload?.event_id;
  const eventType = payload?.event_type;
  const gatewayRef = payload?.gateway_ref;
  if (!eventId || !eventType) {
    throw new AppError(400, 'Webhook payload missing event_id or event_type');
  }

  const outcome = await tx(async (client) => {
    const inserted = await client.query(
      `INSERT INTO payment_webhook_events (gateway, event_id, event_type, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (gateway, event_id) DO NOTHING
       RETURNING id`,
      [gatewayName, eventId, eventType, JSON.stringify(payload)]
    );
    if (inserted.rowCount === 0) {
      return { duplicate: true };
    }

    if (gatewayRef && (eventType === 'payment.captured' || eventType === 'payment.succeeded')) {
      const { rows: payRows } = await client.query(
        `SELECT * FROM payments WHERE gateway = $1 AND gateway_ref = $2 FOR UPDATE`,
        [gatewayName, gatewayRef]
      );
      const payment = payRows[0];
      if (payment && payment.status !== 'captured') {
        await client.query(
          `UPDATE payments SET status = 'captured', updated_at = NOW() WHERE id = $1`,
          [payment.id]
        );
        await postPaymentToFolioInTx(client, { ...payment, status: 'captured' }, null);
      }
    } else if (gatewayRef && eventType === 'payment.failed') {
      await client.query(
        `UPDATE payments SET status = 'failed', failure_reason = $3, updated_at = NOW()
         WHERE gateway = $1 AND gateway_ref = $2 AND status = 'pending'`,
        [gatewayName, gatewayRef, payload.reason ?? 'Gateway failure']
      );
    }

    await client.query(
      `UPDATE payment_webhook_events SET processed_at = NOW() WHERE gateway = $1 AND event_id = $2`,
      [gatewayName, eventId]
    );

    return { duplicate: false };
  });

  return outcome;
}

export async function createRefund(hotelId, paymentId, { amount, reason }, actor) {
  const result = await tx(async (client) => {
    const { rows: payRows } = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [paymentId, hotelId]
    );
    const payment = payRows[0];
    if (!payment) throw new AppError(404, 'Payment not found');
    if (!['captured', 'partially_refunded'].includes(payment.status)) {
      throw new AppError(409, `Cannot refund payment with status '${payment.status}'`);
    }

    const { rows: sumRows } = await client.query(
      `SELECT COALESCE(SUM(amount), 0)::numeric(12,2) AS refunded
       FROM refunds WHERE payment_id = $1 AND status <> 'failed'`,
      [paymentId]
    );
    const alreadyRefunded = Number(sumRows[0].refunded);
    const reqAmount = round2(amount);
    if (round2(alreadyRefunded + reqAmount) > Number(payment.amount)) {
      throw new AppError(409, 'Total refund amount cannot exceed captured payment amount');
    }

    const { rows: refundRows } = await client.query(
      `INSERT INTO refunds (payment_id, amount, reason, status, created_by)
       VALUES ($1, $2, $3, 'succeeded', $4)
       RETURNING *`,
      [paymentId, reqAmount, reason, actor.id]
    );

    const newStatus =
      round2(alreadyRefunded + reqAmount) === Number(payment.amount)
        ? 'refunded'
        : 'partially_refunded';

    await client.query(
      `UPDATE payments SET status = $2, updated_at = NOW() WHERE id = $1`,
      [paymentId, newStatus]
    );

    if (payment.folio_id) {
      await ensureStarterChargeCodes(client, hotelId);
      const cc = await getChargeCodeByCode(client, hotelId, 'ADJUST');
      const businessDate = await getOrInitBusinessDate(client, hotelId);
      await client.query(`SELECT id FROM folios WHERE id = $1 FOR UPDATE`, [payment.folio_id]);
      await client.query(
        `INSERT INTO folio_transactions (
           folio_id, hotel_id, business_date, charge_code_id, txn_type,
           description, quantity, amount, source, source_ref, created_by
         )
         VALUES ($1,$2,$3::date,$4,'refund',$5,1,$6,'refund',$7,$8)`,
        [payment.folio_id, hotelId, businessDate, cc.id, `Refund: ${reason}`, reqAmount, refundRows[0].id, actor.id]
      );
      await updateFolioBalance(client, payment.folio_id, reqAmount);
    }

    return { refund: refundRows[0], payment_status: newStatus };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'payment.refund',
    entity: 'payment',
    entityId: paymentId,
    hotelId,
    meta: { amount, reason, payment_status: result.payment_status },
  });
  return result;
}

// ---------- Invoices & Credit Notes ----------

async function nextInvoiceNumber(client, hotelId, fiscalYear, prefix) {
  await client.query(
    `INSERT INTO invoice_sequences (hotel_id, fiscal_year, prefix, last_number)
     VALUES ($1, $2, $3, 0)
     ON CONFLICT (hotel_id, fiscal_year, prefix) DO NOTHING`,
    [hotelId, fiscalYear, prefix]
  );

  const { rows } = await client.query(
    `UPDATE invoice_sequences
     SET last_number = last_number + 1
     WHERE hotel_id = $1 AND fiscal_year = $2 AND prefix = $3
     RETURNING last_number`,
    [hotelId, fiscalYear, prefix]
  );
  const seq = String(rows[0].last_number).padStart(5, '0');
  return `${prefix}/${fiscalYear}/${seq}`;
}

export async function issueInvoice(hotelId, folioId, data, actor) {
  const invoice = await tx(async (client) => {
    const { rows: fRows } = await client.query(
      `SELECT * FROM folios WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [folioId, hotelId]
    );
    const folio = fRows[0];
    if (!folio) throw new AppError(404, 'Folio not found');

    const { rows: txns } = await client.query(
      `SELECT id, business_date::text AS business_date, txn_type, description,
              quantity, amount, parent_txn_id, tax_rule_snapshot
       FROM folio_transactions
       WHERE folio_id = $1 AND txn_type IN ('charge', 'adjustment', 'tax')
       ORDER BY id ASC`,
      [folioId]
    );

    const taxByParent = new Map();
    for (const t of txns) {
      if (t.txn_type === 'tax' && t.parent_txn_id) {
        const list = taxByParent.get(t.parent_txn_id) ?? [];
        list.push(t);
        taxByParent.set(t.parent_txn_id, list);
      }
    }

    let subtotal = 0;
    let taxTotal = 0;
    const lines = [];

    for (const t of txns) {
      if (t.txn_type === 'tax') continue;
      const amt = round2(Number(t.amount));
      const childTaxes = taxByParent.get(t.id) ?? [];
      const lineTax = round2(
        childTaxes.reduce((s, ct) => s + Number(ct.tax_rule_snapshot?.amount ?? ct.amount), 0)
      );
      const lineRate = childTaxes[0]?.tax_rule_snapshot?.rate_percent ?? null;
      const exclusiveTax = round2(childTaxes.reduce((s, ct) => s + Number(ct.amount), 0));

      subtotal = round2(subtotal + amt);
      taxTotal = round2(taxTotal + exclusiveTax);

      lines.push({
        business_date: t.business_date,
        description: t.description ?? t.txn_type,
        quantity: t.quantity,
        amount: amt,
        tax_rate: lineRate,
        tax_amount: lineTax,
      });
    }

    const total = round2(subtotal + taxTotal);
    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const fiscalYear = getFiscalYear(businessDate);
    const invoiceNo = await nextInvoiceNumber(client, hotelId, fiscalYear, data.prefix);
    const pdfKey = `invoices/${hotelId}/${invoiceNo.replaceAll('/', '_')}.pdf`;

    const { rows: invRows } = await client.query(
      `INSERT INTO invoices (
         hotel_id, folio_id, invoice_no, doc_type,
         bill_to_name, bill_to_tax_no, bill_to_address,
         subtotal, tax_total, total, currency_code, pdf_key, issued_by
       )
       VALUES ($1,$2,$3,'invoice',$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [
        hotelId, folioId, invoiceNo,
        data.bill_to_name, data.bill_to_tax_no ?? null, data.bill_to_address ?? null,
        subtotal, taxTotal, total, folio.currency_code, pdfKey, actor.id,
      ]
    );
    const inv = invRows[0];

    for (const l of lines) {
      await client.query(
        `INSERT INTO invoice_lines (invoice_id, business_date, description, quantity, amount, tax_rate, tax_amount)
         VALUES ($1,$2::date,$3,$4,$5,$6,$7)`,
        [inv.id, l.business_date, l.description, l.quantity, l.amount, l.tax_rate, l.tax_amount]
      );
    }

    if (Number(folio.balance) === 0) {
      await client.query(
        `UPDATE folios SET status = 'closed', closed_at = NOW() WHERE id = $1`,
        [folioId]
      );
    }

    await enqueueOutboxEvent(client, {
      hotelId,
      eventType: 'invoice.pdf_render',
      payload: { invoice_id: inv.id, pdf_key: pdfKey },
    });

    return { ...inv, lines };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'invoice.issue',
    entity: 'invoice',
    entityId: invoice.id,
    hotelId,
    meta: { invoice_no: invoice.invoice_no, total: invoice.total },
  });
  return invoice;
}

export async function issueCreditNote(hotelId, originalInvoiceId, { reason, prefix = 'CN' }, actor) {
  const cn = await tx(async (client) => {
    const { rows: origRows } = await client.query(
      `SELECT * FROM invoices WHERE id = $1 AND hotel_id = $2 AND doc_type = 'invoice' FOR UPDATE`,
      [originalInvoiceId, hotelId]
    );
    const orig = origRows[0];
    if (!orig) throw new AppError(404, 'Original invoice not found');

    const businessDate = await getOrInitBusinessDate(client, hotelId);
    const fiscalYear = getFiscalYear(businessDate);
    const invoiceNo = await nextInvoiceNumber(client, hotelId, fiscalYear, prefix);
    const pdfKey = `invoices/${hotelId}/${invoiceNo.replaceAll('/', '_')}.pdf`;

    const { rows } = await client.query(
      `INSERT INTO invoices (
         hotel_id, folio_id, invoice_no, doc_type, original_invoice_id,
         bill_to_name, bill_to_tax_no, bill_to_address,
         subtotal, tax_total, total, currency_code, pdf_key, issued_by
       )
       VALUES ($1,$2,$3,'credit_note',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        hotelId, orig.folio_id, invoiceNo, orig.id,
        orig.bill_to_name, orig.bill_to_tax_no, orig.bill_to_address,
        -Number(orig.subtotal), -Number(orig.tax_total), -Number(orig.total),
        orig.currency_code, pdfKey, actor.id,
      ]
    );
    const creditNote = rows[0];

    await client.query(
      `INSERT INTO invoice_lines (invoice_id, business_date, description, quantity, amount, tax_rate, tax_amount)
       VALUES ($1, $2::date, $3, 1, $4, NULL, $5)`,
      [creditNote.id, businessDate, `Credit note for ${orig.invoice_no}: ${reason}`, -Number(orig.subtotal), -Number(orig.tax_total)]
    );

    return creditNote;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'invoice.credit_note',
    entity: 'invoice',
    entityId: cn.id,
    hotelId,
    meta: { invoice_no: cn.invoice_no, original_invoice_id: originalInvoiceId, reason },
  });
  return cn;
}

export async function getInvoiceById(hotelId, id) {
  const { rows } = await query(
    `SELECT * FROM invoices WHERE id = $1 AND hotel_id = $2`,
    [id, hotelId]
  );
  if (rows.length === 0) throw new AppError(404, 'Invoice not found');

  const { rows: lines } = await query(
    `SELECT id, business_date::text AS business_date, description, quantity, amount, tax_rate, tax_amount
     FROM invoice_lines WHERE invoice_id = $1 ORDER BY id ASC`,
    [id]
  );
  return { ...rows[0], lines, pdf_url: `https://storage.local/get/${rows[0].pdf_key}` };
}

// ---------- Night Audit ----------

export async function getNightAuditStatus(hotelId) {
  const businessDate = await getOrInitBusinessDate({ query }, hotelId);
  const { rows: runs } = await query(
    `SELECT id, business_date::text AS business_date, status, summary, error, started_by, started_at, finished_at
     FROM night_audit_runs
     WHERE hotel_id = $1
     ORDER BY business_date DESC
     LIMIT 10`,
    [hotelId]
  );
  return { business_date: businessDate, runs };
}

export async function runNightAudit(hotelId, actor) {
  await ensureHotel({ query }, hotelId);
  const businessDate = await getOrInitBusinessDate({ query }, hotelId);

  let run;
  try {
    run = await tx(async (client) => {
      await ensureStarterChargeCodes(client, hotelId);
      const roomCC = await getChargeCodeByCode(client, hotelId, 'ROOM');

      // Lock for (hotel_id, business_date) — duplicate insert means already ran or running.
      const { rows: runRows } = await client.query(
        `INSERT INTO night_audit_runs (hotel_id, business_date, status, started_by)
         VALUES ($1, $2::date, 'running', $3)
         RETURNING id, business_date::text AS business_date, status`,
        [hotelId, businessDate, actor.id]
      );
      const runRow = runRows[0];

      // Pre-checks: pending arrivals & overdue departures.
      const [pendingArrivals, overdueDepartures] = await Promise.all([
        client.query(
          `SELECT COUNT(*)::int AS count FROM reservation_rooms
           WHERE hotel_id = $1 AND check_in = $2::date AND status = 'confirmed'`,
          [hotelId, businessDate]
        ),
        client.query(
          `SELECT COUNT(*)::int AS count FROM stays
           WHERE hotel_id = $1 AND expected_check_out <= $2::date AND status = 'in_house'`,
          [hotelId, businessDate]
        ),
      ]);

      // Set-based room charge posting for all in-house stays that have a folio & night snapshot.
      const posted = await client.query(
        `INSERT INTO folio_transactions (
           folio_id, hotel_id, business_date, charge_code_id, txn_type,
           description, quantity, amount, source, source_ref, created_by
         )
         SELECT f.id, $1, $2::date, $3, 'charge',
                'Nightly Room Charge ' || $2, 1,
                (rn.base_rate + rn.extras - rn.discount),
                'night_audit', $2 || ':' || s.id::text, $4
         FROM stays s
         JOIN folios f ON f.stay_id = s.id AND f.folio_type = 'guest' AND f.status = 'open'
         JOIN reservation_nights rn ON rn.reservation_room_id = s.reservation_room_id AND rn.stay_date = $2::date
         WHERE s.hotel_id = $1 AND s.status = 'in_house'
         ON CONFLICT (folio_id, source, source_ref) WHERE source = 'night_audit' DO NOTHING
         RETURNING folio_id, amount`,
        [hotelId, businessDate, roomCC.id, actor.id]
      );

      for (const p of posted.rows) {
        await updateFolioBalance(client, p.folio_id, Number(p.amount));
      }

      const [revRes, totalRoomsRes, inHouseRes, payRes] = await Promise.all([
        client.query(
          `SELECT COALESCE(SUM(amount), 0)::numeric(12,2) AS room_revenue
           FROM folio_transactions
           WHERE hotel_id = $1 AND business_date = $2::date AND txn_type = 'charge' AND source = 'night_audit'`,
          [hotelId, businessDate]
        ),
        client.query(
          `SELECT COUNT(*)::int AS count FROM rooms
           WHERE hotel_id = $1 AND deleted_at IS NULL AND status = 'active'`,
          [hotelId]
        ),
        client.query(
          `SELECT COUNT(*)::int AS count FROM stays WHERE hotel_id = $1 AND status = 'in_house'`,
          [hotelId]
        ),
        client.query(
          `SELECT method, COALESCE(SUM(amount), 0)::numeric(12,2) AS total
           FROM payments
           WHERE hotel_id = $1 AND status = 'captured' AND created_at::date = $2::date
           GROUP BY method`,
          [hotelId, businessDate]
        ),
      ]);

      const totalRooms = totalRoomsRes.rows[0].count;
      const roomsSold = inHouseRes.rows[0].count;
      const roomRevenue = Number(revRes.rows[0].room_revenue);
      const occupancyPct = totalRooms > 0 ? round2((roomsSold / totalRooms) * 100) : 0;
      const adr = roomsSold > 0 ? round2(roomRevenue / roomsSold) : 0;

      const summary = {
        rooms_sold: roomsSold,
        total_rooms: totalRooms,
        occupancy_percent: occupancyPct,
        room_revenue: roomRevenue,
        adr,
        charges_posted: posted.rowCount,
        pending_arrivals: pendingArrivals.rows[0].count,
        overdue_departures: overdueDepartures.rows[0].count,
        payments_by_method: payRes.rows,
      };

      const nextBusinessDate = addDays(businessDate, 1);
      await client.query(
        `UPDATE hotel_business_dates SET business_date = $2::date, updated_at = NOW() WHERE hotel_id = $1`,
        [hotelId, nextBusinessDate]
      );

      const { rows: doneRows } = await client.query(
        `UPDATE night_audit_runs
         SET status = 'completed', summary = $2::jsonb, finished_at = NOW()
         WHERE id = $1
         RETURNING id, business_date::text AS business_date, status, summary, started_at, finished_at`,
        [runRow.id, JSON.stringify(summary)]
      );

      return { ...doneRows[0], next_business_date: nextBusinessDate };
    });
  } catch (err) {
    if (err?.code === '23505') {
      throw new AppError(409, `Night audit already ran for business date ${businessDate}`);
    }
    throw err;
  }

  await processNoShows(hotelId).catch(() => {});
  await buildDailyStats(hotelId, businessDate).catch(() => {});
  await writeAuditLog({
    actorId: actor.id,
    action: 'night_audit.run',
    entity: 'night_audit_run',
    entityId: run.id,
    hotelId,
    meta: { business_date: businessDate, next_business_date: run.next_business_date },
  });
  return run;
}

// ---------- Reconciliation & Outbox Consumers ----------

export async function reconcileFolioBalances(hotelId = null) {
  const { rows } = await query(
    `SELECT f.id, f.hotel_id, f.folio_no, f.balance::numeric(12,2) AS cached_balance,
            COALESCE(SUM(ft.amount), 0)::numeric(12,2) AS ledger_sum
     FROM folios f
     LEFT JOIN folio_transactions ft ON ft.folio_id = f.id
     WHERE ($1::uuid IS NULL OR f.hotel_id = $1::uuid)
     GROUP BY f.id
     HAVING f.balance <> COALESCE(SUM(ft.amount), 0)`,
    [hotelId]
  );
  return { mismatches: rows };
}

export async function handleStayCheckedInEvent(event) {
  const { stay_id, reservation_id } = event.payload ?? {};
  const hotelId = event.hotel_id;
  if (!stay_id || !hotelId) return;

  await tx(async (client) => {
    const existing = await client.query(
      `SELECT id FROM folios WHERE stay_id = $1 AND folio_type = 'guest' LIMIT 1`,
      [stay_id]
    );
    if (existing.rowCount > 0) return;

    const { rows: resRows } = await client.query(
      `SELECT guest_id FROM reservations WHERE id = $1`,
      [reservation_id]
    );
    const folio = await openFolioInTx(client, hotelId, {
      folio_type: 'guest',
      reservation_id,
      stay_id,
      guest_id: resRows[0]?.guest_id ?? null,
    });

    // Move any captured reservation deposit onto the newly opened stay folio.
    const { rows: deposits } = await client.query(
      `SELECT * FROM payments
       WHERE reservation_id = $1 AND kind = 'deposit' AND status = 'captured' AND folio_id IS NULL
       FOR UPDATE`,
      [reservation_id]
    );
    for (const dep of deposits) {
      await client.query(`UPDATE payments SET folio_id = $2 WHERE id = $1`, [dep.id, folio.id]);
      await postPaymentToFolioInTx(client, { ...dep, folio_id: folio.id }, null);
    }
  });
}

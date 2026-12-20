import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { encryptSecret } from '../../common/crypto.js';
import { nextDocumentNumber, formatDocumentNumber } from '../../common/document-counters.js';
import { assertUuid, mapPgError, round2 } from '../../common/crud-helpers.js';

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

// ---------- Domain 31: Guest Portal & Conversations ----------
export async function createPortalLink(hotelId, data, actorId) {
  const resCheck = await query(`SELECT id FROM reservations WHERE id = $1 AND hotel_id = $2`, [data.reservationId, hotelId]);
  if (!resCheck.rows[0]) throw new AppError(404, 'Reservation not found');
  const rawToken = crypto.randomBytes(24).toString('base64url');
  const { rows } = await query(
    `INSERT INTO guest_portal_links (reservation_id, token_hash, scopes, expires_at)
     VALUES ($1,$2,$3,$4::timestamptz) RETURNING id, reservation_id, scopes, expires_at`,
    [data.reservationId, sha256(rawToken), data.scopes, data.expiresAt]
  );
  await writeAuditLog({ actorId, hotelId, action: 'guest_portal.create_link', entity: 'guest_portal_link', entityId: rows[0].id });
  return { ...rows[0], token: rawToken };
}
export async function submitPreCheckin(token, data) {
  const link = await query(
    `SELECT * FROM guest_portal_links WHERE token_hash = $1 AND expires_at > now()`,
    [sha256(token)]
  );
  if (!link.rows[0]) throw new AppError(401, 'Invalid or expired portal link');
  if (!link.rows[0].scopes.includes('precheckin')) throw new AppError(403, 'Pre-check-in not permitted for this link');
  const { rows } = await query(
    `INSERT INTO pre_checkin_submissions (reservation_id, data, id_document_ids, signed_at)
     VALUES ($1,$2::jsonb,$3,now())
     ON CONFLICT (reservation_id) DO UPDATE SET data = EXCLUDED.data, id_document_ids = EXCLUDED.id_document_ids, signed_at = now()
     RETURNING *`,
    [link.rows[0].reservation_id, JSON.stringify(data.data), data.idDocumentIds]
  );
  await query(`UPDATE guest_portal_links SET last_used_at = now() WHERE id = $1`, [link.rows[0].id]);
  return rows[0];
}
export async function listConversations(hotelId, status) {
  const { rows } = status
    ? await query(`SELECT * FROM conversations WHERE hotel_id = $1 AND status = $2 ORDER BY last_message_at DESC NULLS LAST`, [hotelId, status])
    : await query(`SELECT * FROM conversations WHERE hotel_id = $1 ORDER BY last_message_at DESC NULLS LAST LIMIT 100`, [hotelId]);
  return rows;
}
export async function createConversation(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO conversations (hotel_id, guest_id, reservation_id, channel, external_ref, status, last_message_at)
     VALUES ($1,$2,$3,$4,$5,'open',now()) RETURNING *`,
    [hotelId, data.guestId ?? null, data.reservationId ?? null, data.channel, data.externalRef ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'conversation.create', entity: 'conversation', entityId: rows[0].id });
  return rows[0];
}
export async function sendConversationMessage(hotelId, conversationId, data, actorId) {
  assertUuid(conversationId, 'conversation id');
  const conv = await query(`SELECT id FROM conversations WHERE id = $1 AND hotel_id = $2`, [conversationId, hotelId]);
  if (!conv.rows[0]) throw new AppError(404, 'Conversation not found');
  const { rows } = await query(
    `INSERT INTO conversation_messages (conversation_id, direction, body, attachments, sent_by)
     VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING *`,
    [conversationId, data.direction, data.body, data.attachments ? JSON.stringify(data.attachments) : null, actorId]
  );
  await query(`UPDATE conversations SET last_message_at = now() WHERE id = $1`, [conversationId]);
  await writeAuditLog({ actorId, hotelId, action: 'conversation.reply', entity: 'conversation_message', entityId: rows[0].id });
  return rows[0];
}
export async function createRoomQr(hotelId, data, actorId) {
  const room = await query(`SELECT id FROM rooms WHERE id = $1 AND hotel_id = $2`, [data.roomId, hotelId]);
  if (!room.rows[0]) throw new AppError(404, 'Room not found');
  const rawToken = crypto.randomBytes(18).toString('base64url');
  const { rows } = await query(
    `INSERT INTO room_qr_codes (room_id, token_hash, purpose) VALUES ($1,$2,$3) RETURNING id, room_id, purpose, is_active`,
    [data.roomId, sha256(rawToken), data.purpose]
  );
  await writeAuditLog({ actorId, hotelId, action: 'kiosk.create_qr', entity: 'room_qr_code', entityId: rows[0].id });
  return { ...rows[0], token: rawToken };
}

// ---------- Domain 32: Reputation ----------
export async function listReviewSources(hotelId) {
  const { rows } = await query(`SELECT id, hotel_id, platform, external_id, is_active, last_synced_at FROM review_sources WHERE hotel_id = $1`, [hotelId]);
  return rows;
}
export async function createReviewSource(hotelId, data, actorId) {
  const enc = data.credentials ? encryptSecret(JSON.stringify(data.credentials)) : null;
  const { rows } = await query(
    `INSERT INTO review_sources (hotel_id, platform, external_id, credentials_encrypted)
     VALUES ($1,$2,$3,$4) RETURNING id, hotel_id, platform, external_id, is_active, last_synced_at`,
    [hotelId, data.platform, data.externalId ?? null, enc]
  );
  await writeAuditLog({ actorId, hotelId, action: 'review_source.create', entity: 'review_source', entityId: rows[0].id });
  return rows[0];
}
export async function listReviews(hotelId) {
  const { rows } = await query(`SELECT * FROM reviews WHERE hotel_id = $1 ORDER BY reviewed_at DESC NULLS LAST LIMIT 200`, [hotelId]);
  return rows;
}
export async function createReview(hotelId, data, actorId) {
  const src = await query(`SELECT id FROM review_sources WHERE id = $1 AND hotel_id = $2`, [data.sourceId, hotelId]);
  if (!src.rows[0]) throw new AppError(404, 'Review source not found');
  try {
    const { rows } = await query(
      `INSERT INTO reviews (hotel_id, source_id, external_review_id, rating, title, body, language, reviewer_name, reviewed_at, sentiment, topics)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11) RETURNING *`,
      [hotelId, data.sourceId, data.externalReviewId, data.rating ?? null, data.title ?? null, data.body ?? null, data.language ?? null, data.reviewerName ?? null, data.reviewedAt ?? null, data.sentiment ?? null, data.topics]
    );
    await writeAuditLog({ actorId, hotelId, action: 'review.ingest', entity: 'review', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'review');
  }
}
export async function createReviewResponse(hotelId, reviewId, data, actorId) {
  assertUuid(reviewId, 'review id');
  const rev = await query(`SELECT id FROM reviews WHERE id = $1 AND hotel_id = $2`, [reviewId, hotelId]);
  if (!rev.rows[0]) throw new AppError(404, 'Review not found');
  const { rows } = await query(
    `INSERT INTO review_responses (review_id, body, status, posted_by, posted_at)
     VALUES ($1,$2,'posted',$3,now()) RETURNING *`,
    [reviewId, data.body, actorId]
  );
  await query(`UPDATE reviews SET status = 'responded' WHERE id = $1`, [reviewId]);
  await writeAuditLog({ actorId, hotelId, action: 'review.respond', entity: 'review_response', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 33: Cases / Complaints ----------
export async function listCases(hotelId) {
  const { rows } = await query(`SELECT * FROM cases WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createCase(hotelId, data, actorId) {
  const created = await tx(async (client) => {
    const year = String(new Date().getUTCFullYear());
    const seq = await nextDocumentNumber(client, hotelId, 'CS', year);
    const caseNo = formatDocumentNumber('CS', year, seq);
    const { rows } = await client.query(
      `INSERT INTO cases (hotel_id, case_no, guest_id, stay_id, room_id, source, category, severity, description, owner_id, sla_due_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz) RETURNING *`,
      [hotelId, caseNo, data.guestId ?? null, data.stayId ?? null, data.roomId ?? null, data.source, data.category, data.severity, data.description, data.ownerId ?? actorId, data.slaDueAt ?? null]
    );
    await client.query(`INSERT INTO case_events (case_id, event_type, note, actor_id) VALUES ($1,'created',$2,$3)`, [rows[0].id, data.description, actorId]);
    return rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'case.create', entity: 'case', entityId: created.id, meta: { caseNo: created.case_no } });
  return created;
}
export async function updateCase(hotelId, id, data, actorId) {
  assertUuid(id, 'case id');
  const updated = await tx(async (client) => {
    const { rows } = await client.query(
      `UPDATE cases SET
         status = COALESCE($1, status),
         owner_id = CASE WHEN $2::boolean THEN $3 ELSE owner_id END,
         root_cause = COALESCE($4, root_cause),
         resolution = COALESCE($5, resolution),
         compensation_type = COALESCE($6, compensation_type),
         compensation_amount = COALESCE($7, compensation_amount),
         closed_at = CASE WHEN $1 = 'closed' THEN now() ELSE closed_at END
       WHERE id = $8 AND hotel_id = $9 RETURNING *`,
      [data.status ?? null, data.ownerId !== undefined, data.ownerId ?? null, data.rootCause ?? null, data.resolution ?? null, data.compensationType ?? null, data.compensationAmount ?? null, id, hotelId]
    );
    if (!rows[0]) throw new AppError(404, 'Case not found');
    await client.query(`INSERT INTO case_events (case_id, event_type, note, actor_id) VALUES ($1,'updated',$2,$3)`, [id, JSON.stringify(data), actorId]);
    return rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'case.update', entity: 'case', entityId: id, meta: data });
  return updated;
}

// ---------- Domain 34: Relocations ----------
export async function listPartnerHotels(hotelId) {
  const { rows } = await query(`SELECT * FROM partner_hotels WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createPartnerHotel(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO partner_hotels (hotel_id, name, phone, email, agreed_rate, distance_km) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [hotelId, data.name, data.phone ?? null, data.email ?? null, data.agreedRate ?? null, data.distanceKm ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'partner_hotel.create', entity: 'partner_hotel', entityId: rows[0].id });
  return rows[0];
}
export async function listRelocations(hotelId) {
  const { rows } = await query(`SELECT * FROM relocations WHERE hotel_id = $1 ORDER BY id DESC`, [hotelId]);
  return rows;
}
export async function createRelocation(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO relocations (hotel_id, reservation_id, partner_hotel_id, reason, nights, partner_cost, transport_cost, compensation, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'proposed') RETURNING *`,
    [hotelId, data.reservationId, data.partnerHotelId ?? null, data.reason, data.nights, data.partnerCost ?? null, data.transportCost ?? null, data.compensation ? JSON.stringify(data.compensation) : null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'relocation.create', entity: 'relocation', entityId: rows[0].id });
  return rows[0];
}
export async function approveRelocation(hotelId, id, actorId) {
  assertUuid(id, 'relocation id');
  const { rows } = await query(
    `UPDATE relocations SET status = 'approved', approved_by = $1 WHERE id = $2 AND hotel_id = $3 AND status = 'proposed' RETURNING *`,
    [actorId, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Proposed relocation not found');
  await writeAuditLog({ actorId, hotelId, action: 'relocation.approve', entity: 'relocation', entityId: id });
  return rows[0];
}

// ---------- Domain 35: Concierge & Parking ----------
export async function listConciergeServices(hotelId) {
  const { rows } = await query(`SELECT * FROM concierge_services WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createConciergeService(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO concierge_services (hotel_id, name, service_type, price, vendor_id, vendor_cost, charge_code_id, lead_hours)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [hotelId, data.name, data.serviceType, round2(data.price), data.vendorId ?? null, data.vendorCost ?? null, data.chargeCodeId ?? null, data.leadHours]
  );
  await writeAuditLog({ actorId, hotelId, action: 'concierge.service_create', entity: 'concierge_service', entityId: rows[0].id });
  return rows[0];
}
export async function listServiceBookings(hotelId) {
  const { rows } = await query(`SELECT * FROM service_bookings WHERE hotel_id = $1 ORDER BY scheduled_at DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createServiceBooking(hotelId, data, actorId) {
  const svcRes = await query(`SELECT price, vendor_cost FROM concierge_services WHERE id = $1 AND hotel_id = $2`, [data.serviceId, hotelId]);
  if (!svcRes.rows[0]) throw new AppError(404, 'Concierge service not found');
  const { rows } = await query(
    `INSERT INTO service_bookings (hotel_id, service_id, stay_id, guest_id, scheduled_at, pickup, dropoff, passengers, price, cost)
     VALUES ($1,$2,$3,$4,$5::timestamptz,$6,$7,$8,$9,$10) RETURNING *`,
    [hotelId, data.serviceId, data.stayId ?? null, data.guestId ?? null, data.scheduledAt, data.pickup ?? null, data.dropoff ?? null, data.passengers, data.price ?? svcRes.rows[0].price, data.cost ?? svcRes.rows[0].vendor_cost]
  );
  await writeAuditLog({ actorId, hotelId, action: 'concierge.book', entity: 'service_booking', entityId: rows[0].id });
  return rows[0];
}
export async function listParkingSlots(hotelId) {
  const { rows } = await query(`SELECT * FROM parking_slots WHERE hotel_id = $1 ORDER BY slot_no`, [hotelId]);
  return rows;
}
export async function createParkingSlot(hotelId, data, actorId) {
  try {
    const { rows } = await query(`INSERT INTO parking_slots (hotel_id, slot_no, slot_type) VALUES ($1,$2,$3) RETURNING *`, [hotelId, data.slotNo, data.slotType ?? null]);
    await writeAuditLog({ actorId, hotelId, action: 'parking.create_slot', entity: 'parking_slot', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'parking slot');
  }
}
export async function assignParking(hotelId, data, actorId) {
  const slot = await query(`SELECT id FROM parking_slots WHERE id = $1 AND hotel_id = $2`, [data.slotId, hotelId]);
  if (!slot.rows[0]) throw new AppError(404, 'Parking slot not found');
  try {
    const { rows } = await query(
      `INSERT INTO parking_assignments (slot_id, stay_id, plate_no, starts_at, ends_at)
       VALUES ($1,$2,$3,$4::timestamptz,$5::timestamptz) RETURNING *`,
      [data.slotId, data.stayId ?? null, data.plateNo, data.startsAt, data.endsAt]
    );
    await writeAuditLog({ actorId, hotelId, action: 'parking.assign', entity: 'parking_assignment', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'parking assignment');
  }
}

// ---------- Domain 36: Laundry ----------
export async function listLaundryItemTypes(hotelId) {
  const { rows } = await query(`SELECT * FROM laundry_item_types WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createLaundryItemType(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO laundry_item_types (hotel_id, name, wash_price, press_price, dry_clean_price, express_multiplier)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [hotelId, data.name, data.washPrice ?? null, data.pressPrice ?? null, data.dryCleanPrice ?? null, data.expressMultiplier]
  );
  await writeAuditLog({ actorId, hotelId, action: 'laundry.item_type_create', entity: 'laundry_item_type', entityId: rows[0].id });
  return rows[0];
}
export async function listLaundryOrders(hotelId) {
  const { rows } = await query(`SELECT * FROM laundry_orders WHERE hotel_id = $1 ORDER BY id DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createLaundryOrder(hotelId, data, actorId) {
  const total = round2(data.items.reduce((s, i) => s + Number(i.quantity) * Number(i.unitPrice), 0));
  const created = await tx(async (client) => {
    const year = String(new Date().getUTCFullYear());
    const seq = await nextDocumentNumber(client, hotelId, 'LD', year);
    const orderNo = formatDocumentNumber('LD', year, seq);
    const { rows } = await client.query(
      `INSERT INTO laundry_orders (hotel_id, order_no, order_kind, stay_id, room_id, service_level, status, due_at, total)
       VALUES ($1,$2,$3,$4,$5,$6,'picked_up',$7::timestamptz,$8) RETURNING *`,
      [hotelId, orderNo, data.orderKind, data.stayId ?? null, data.roomId ?? null, data.serviceLevel, data.dueAt ?? null, total]
    );
    const items = [];
    for (const item of data.items) {
      const ir = await client.query(
        `INSERT INTO laundry_items (order_id, item_type_id, tag_no, service, quantity, unit_price, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [rows[0].id, item.itemTypeId, item.tagNo ?? null, item.service, item.quantity, round2(item.unitPrice), item.notes ?? null]
      );
      items.push(ir.rows[0]);
    }
    return { ...rows[0], items };
  });
  await writeAuditLog({ actorId, hotelId, action: 'laundry.create', entity: 'laundry_order', entityId: created.id, meta: { total } });
  return created;
}
export async function deliverLaundryOrder(hotelId, id, actorId) {
  assertUuid(id, 'laundry order id');
  const { rows } = await query(
    `UPDATE laundry_orders SET status = 'delivered' WHERE id = $1 AND hotel_id = $2 RETURNING *`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Laundry order not found');
  await writeAuditLog({ actorId, hotelId, action: 'laundry.deliver', entity: 'laundry_order', entityId: id });
  return rows[0];
}
export async function createLaundryClaim(hotelId, orderId, data, actorId) {
  assertUuid(orderId, 'order id');
  const ord = await query(`SELECT id FROM laundry_orders WHERE id = $1 AND hotel_id = $2`, [orderId, hotelId]);
  if (!ord.rows[0]) throw new AppError(404, 'Laundry order not found');
  const { rows } = await query(
    `INSERT INTO laundry_claims (order_id, claim_type, description, photo_keys, amount)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [orderId, data.claimType, data.description ?? null, data.photoKeys, data.amount ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'laundry.claim', entity: 'laundry_claim', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 37: Spa, Fitness & Activities ----------
export async function listWellnessServices(hotelId) {
  const { rows } = await query(`SELECT * FROM wellness_services WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createWellnessService(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO wellness_services (hotel_id, name, duration_minutes, buffer_minutes, price, required_skill, capacity, charge_code_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [hotelId, data.name, data.durationMinutes, data.bufferMinutes, round2(data.price), data.requiredSkill ?? null, data.capacity, data.chargeCodeId ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'spa_service.create', entity: 'wellness_service', entityId: rows[0].id });
  return rows[0];
}
export async function listWellnessResources(hotelId) {
  const { rows } = await query(`SELECT * FROM wellness_resources WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createWellnessResource(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO wellness_resources (hotel_id, resource_type, name, skills, employee_id)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [hotelId, data.resourceType, data.name, data.skills, data.employeeId ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'spa_service.resource_create', entity: 'wellness_resource', entityId: rows[0].id });
  return rows[0];
}
export async function listAppointments(hotelId) {
  const { rows } = await query(`SELECT * FROM appointments WHERE hotel_id = $1 ORDER BY starts_at DESC LIMIT 200`, [hotelId]);
  return rows;
}
export async function createAppointment(hotelId, data, actorId) {
  const svc = await query(`SELECT price FROM wellness_services WHERE id = $1 AND hotel_id = $2`, [data.serviceId, hotelId]);
  if (!svc.rows[0]) throw new AppError(404, 'Wellness service not found');
  try {
    const created = await tx(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO appointments (hotel_id, service_id, guest_id, stay_id, starts_at, ends_at, price)
         VALUES ($1,$2,$3,$4,$5::timestamptz,$6::timestamptz,$7) RETURNING *`,
        [hotelId, data.serviceId, data.guestId ?? null, data.stayId ?? null, data.startsAt, data.endsAt, data.price ?? svc.rows[0].price]
      );
      for (const rid of data.resourceIds) {
        await client.query(
          `INSERT INTO appointment_resources (appointment_id, resource_id, during)
           VALUES ($1,$2,tstzrange($3::timestamptz, $4::timestamptz))`,
          [rows[0].id, rid, data.startsAt, data.endsAt]
        );
      }
      return rows[0];
    });
    await writeAuditLog({ actorId, hotelId, action: 'appointment.create', entity: 'appointment', entityId: created.id });
    return created;
  } catch (err) {
    throw mapPgError(err, 'appointment');
  }
}
export async function createMembership(data, actorId) {
  const { rows } = await query(
    `INSERT INTO memberships (guest_id, plan_name, valid_from, valid_to, visits_total)
     VALUES ($1,$2,$3::date,$4::date,$5) RETURNING *`,
    [data.guestId, data.planName, data.validFrom, data.validTo, data.visitsTotal ?? null]
  );
  await writeAuditLog({ actorId, action: 'membership.create', entity: 'membership', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 38: Retail & Shop POS ----------
export async function lookupBarcode(barcode) {
  const { rows } = await query(
    `SELECT pb.*, mi.name AS menu_item_name, mi.price FROM product_barcodes pb JOIN menu_items mi ON mi.id = pb.menu_item_id WHERE pb.barcode = $1`,
    [barcode]
  );
  if (!rows[0]) throw new AppError(404, 'Barcode not found');
  return rows[0];
}
export async function upsertBarcode(data, actorId) {
  const { rows } = await query(
    `INSERT INTO product_barcodes (barcode, menu_item_id, stock_item_id) VALUES ($1,$2,$3)
     ON CONFLICT (barcode) DO UPDATE SET menu_item_id = EXCLUDED.menu_item_id, stock_item_id = EXCLUDED.stock_item_id RETURNING *`,
    [data.barcode, data.menuItemId, data.stockItemId ?? null]
  );
  await writeAuditLog({ actorId, action: 'retail_product.barcode', entity: 'product_barcode', entityId: data.barcode });
  return rows[0];
}
export async function listPosReturns(hotelId) {
  const { rows } = await query(`SELECT * FROM pos_returns WHERE hotel_id = $1 ORDER BY created_at DESC LIMIT 100`, [hotelId]);
  return rows;
}
export async function createPosReturn(hotelId, data, actorId) {
  const ord = await query(`SELECT id FROM pos_orders WHERE id = $1 AND hotel_id = $2`, [data.originalOrderId, hotelId]);
  if (!ord.rows[0]) throw new AppError(404, 'POS order not found');
  const { rows } = await query(
    `INSERT INTO pos_returns (original_order_id, hotel_id, items, refund_amount, reason)
     VALUES ($1,$2,$3::jsonb,$4,$5) RETURNING *`,
    [data.originalOrderId, hotelId, JSON.stringify(data.items), round2(data.refundAmount), data.reason]
  );
  await writeAuditLog({ actorId, hotelId, action: 'pos_return.create', entity: 'pos_return', entityId: rows[0].id });
  return rows[0];
}
export async function approvePosReturn(hotelId, id, actorId) {
  assertUuid(id, 'POS return id');
  const { rows } = await query(
    `UPDATE pos_returns SET approved_by = $1 WHERE id = $2 AND hotel_id = $3 RETURNING *`,
    [actorId, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'POS return not found');
  await writeAuditLog({ actorId, hotelId, action: 'pos_return.approve', entity: 'pos_return', entityId: id });
  return rows[0];
}

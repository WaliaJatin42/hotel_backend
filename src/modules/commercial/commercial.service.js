import { query, tx } from '../../database/db.js';
import { AppError } from '../../common/errors.js';
import { writeAuditLog } from '../../common/audit.js';
import { assertUuid, mapPgError, round2 } from '../../common/crud-helpers.js';

// ---------- Domain 26: Revenue Management ----------
export async function listCompetitors(hotelId) {
  const { rows } = await query(`SELECT * FROM competitors WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createCompetitor(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO competitors (hotel_id, name, star_rating, weight) VALUES ($1,$2,$3,$4) RETURNING *`,
    [hotelId, data.name, data.starRating ?? null, data.weight]
  );
  await writeAuditLog({ actorId, hotelId, action: 'competitor.create', entity: 'competitor', entityId: rows[0].id });
  return rows[0];
}
export async function recordCompetitorRate(hotelId, competitorId, data, actorId) {
  assertUuid(competitorId, 'competitor id');
  const comp = await query(`SELECT id FROM competitors WHERE id = $1 AND hotel_id = $2`, [competitorId, hotelId]);
  if (!comp.rows[0]) throw new AppError(404, 'Competitor not found');
  const { rows } = await query(
    `INSERT INTO competitor_rates (competitor_id, stay_date, observed_on, room_category, rate, currency_code, sold_out)
     VALUES ($1,$2::date,$3::date,$4,$5,$6,$7)
     ON CONFLICT (competitor_id, stay_date, observed_on, room_category)
     DO UPDATE SET rate = EXCLUDED.rate, sold_out = EXCLUDED.sold_out RETURNING *`,
    [competitorId, data.stayDate, data.observedOn, data.roomCategory, data.rate ?? null, data.currencyCode ?? null, data.soldOut]
  );
  await writeAuditLog({ actorId, hotelId, action: 'competitor.record_rate', entity: 'competitor_rate', entityId: competitorId, meta: data });
  return rows[0];
}

export async function listMarketEvents(hotelId) {
  const { rows } = await query(`SELECT * FROM market_events WHERE hotel_id = $1 OR hotel_id IS NULL ORDER BY from_date`, [hotelId]);
  return rows;
}
export async function createMarketEvent(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO market_events (hotel_id, name, from_date, to_date, demand_impact) VALUES ($1,$2,$3::date,$4::date,$5) RETURNING *`,
    [hotelId, data.name, data.fromDate, data.toDate, data.demandImpact]
  );
  await writeAuditLog({ actorId, hotelId, action: 'revenue.create_event', entity: 'market_event', entityId: rows[0].id });
  return rows[0];
}

export async function listPricingRules(hotelId) {
  const { rows } = await query(`SELECT * FROM pricing_rules WHERE hotel_id = $1 ORDER BY priority DESC`, [hotelId]);
  return rows;
}
export async function createPricingRule(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO pricing_rules (hotel_id, name, priority, conditions, action, floor_rate, ceiling_rate, max_change_percent)
     VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8) RETURNING *`,
    [hotelId, data.name, data.priority, JSON.stringify(data.conditions), JSON.stringify(data.action), data.floorRate ?? null, data.ceilingRate ?? null, data.maxChangePercent ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'revenue.create_rule', entity: 'pricing_rule', entityId: rows[0].id });
  return rows[0];
}

export async function listRateRecommendations(hotelId, status) {
  const { rows } = status
    ? await query(`SELECT * FROM rate_recommendations WHERE hotel_id = $1 AND status = $2 ORDER BY stay_date`, [hotelId, status])
    : await query(`SELECT * FROM rate_recommendations WHERE hotel_id = $1 ORDER BY stay_date LIMIT 200`, [hotelId]);
  return rows;
}
export async function createRateRecommendation(hotelId, data, actorId) {
  try {
    const { rows } = await query(
      `INSERT INTO rate_recommendations (hotel_id, room_type_id, rate_plan_id, stay_date, current_rate, suggested_rate, reason, status)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7::jsonb,'pending') RETURNING *`,
      [hotelId, data.roomTypeId, data.ratePlanId, data.stayDate, data.currentRate ?? null, round2(data.suggestedRate), JSON.stringify(data.reason ?? {})]
    );
    await writeAuditLog({ actorId, hotelId, action: 'revenue.recommend', entity: 'rate_recommendation', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'rate recommendation');
  }
}
export async function decideRateRecommendation(hotelId, id, decision, actorId) {
  assertUuid(id, 'recommendation id');
  const result = await tx(async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM rate_recommendations WHERE id = $1 AND hotel_id = $2 FOR UPDATE`,
      [id, hotelId]
    );
    const rec = rows[0];
    if (!rec) throw new AppError(404, 'Rate recommendation not found');
    if (rec.status !== 'pending') throw new AppError(409, `Recommendation is already ${rec.status}`);

    if (decision === 'approve') {
      await client.query(
        `UPDATE daily_rates SET base_rate = $1, is_override = TRUE
         WHERE hotel_id = $2 AND room_type_id = $3 AND rate_plan_id = $4 AND stay_date = $5::date`,
        [rec.suggested_rate, hotelId, rec.room_type_id, rec.rate_plan_id, rec.stay_date]
      );
      const upd = await client.query(
        `UPDATE rate_recommendations SET status = 'applied', decided_by = $1, applied_at = now() WHERE id = $2 RETURNING *`,
        [actorId, id]
      );
      return upd.rows[0];
    }
    const upd = await client.query(
      `UPDATE rate_recommendations SET status = 'rejected', decided_by = $1 WHERE id = $2 RETURNING *`,
      [actorId, id]
    );
    return upd.rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: `revenue.recommendation_${decision}`, entity: 'rate_recommendation', entityId: id });
  return result;
}

// ---------- Domain 27: Sales, Groups & Corporate ----------
export async function listLeads(hotelId) {
  const { rows } = await query(`SELECT * FROM leads WHERE hotel_id = $1 ORDER BY created_at DESC`, [hotelId]);
  return rows;
}
export async function createLead(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO leads (hotel_id, company_id, contact_name, email, phone, source, expected_value, expected_date, owner_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9) RETURNING *`,
    [hotelId, data.companyId ?? null, data.contactName, data.email ?? null, data.phone ?? null, data.source ?? null, data.expectedValue ?? null, data.expectedDate ?? null, data.ownerId ?? actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'lead.create', entity: 'lead', entityId: rows[0].id });
  return rows[0];
}
export async function updateLeadStage(hotelId, id, data, actorId) {
  assertUuid(id, 'lead id');
  const { rows } = await query(
    `UPDATE leads SET stage = $1, lost_reason = COALESCE($2, lost_reason) WHERE id = $3 AND hotel_id = $4 RETURNING *`,
    [data.stage, data.lostReason ?? null, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Lead not found');
  await writeAuditLog({ actorId, hotelId, action: 'lead.stage', entity: 'lead', entityId: id, meta: data });
  return rows[0];
}
export async function createSalesActivity(data, actorId) {
  const { rows } = await query(
    `INSERT INTO sales_activities (lead_id, company_id, activity_type, due_at, notes, user_id)
     VALUES ($1,$2,$3,$4::timestamptz,$5,$6) RETURNING *`,
    [data.leadId ?? null, data.companyId ?? null, data.activityType, data.dueAt ?? null, data.notes ?? null, actorId]
  );
  await writeAuditLog({ actorId, action: 'sales_activity.create', entity: 'sales_activity', entityId: rows[0].id });
  return rows[0];
}

export async function listAgents() {
  const { rows } = await query(`SELECT * FROM agents ORDER BY name`);
  return rows;
}
export async function createAgent(data, actorId) {
  const { rows } = await query(
    `INSERT INTO agents (name, agent_type, tax_registration_no, vendor_id, default_commission_percent)
     VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [data.name, data.agentType, data.taxRegistrationNo ?? null, data.vendorId ?? null, data.defaultCommissionPercent]
  );
  await writeAuditLog({ actorId, action: 'agent.create', entity: 'agent', entityId: rows[0].id });
  return rows[0];
}

export async function listContracts(hotelId) {
  const { rows } = await query(`SELECT * FROM contracts WHERE hotel_id = $1 ORDER BY valid_to DESC`, [hotelId]);
  return rows;
}
export async function createContract(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO contracts (
       hotel_id, company_id, agent_id, valid_from, valid_to, rate_plan_id, discount_percent,
       commission_percent, commission_basis, payment_terms_days, allotment, terms, file_key, status
     ) VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,'draft') RETURNING *`,
    [hotelId, data.companyId ?? null, data.agentId ?? null, data.validFrom, data.validTo, data.ratePlanId ?? null, data.discountPercent ?? null, data.commissionPercent ?? null, data.commissionBasis, data.paymentTermsDays, data.allotment ? JSON.stringify(data.allotment) : null, data.terms ?? null, data.fileKey ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'contract.create', entity: 'contract', entityId: rows[0].id });
  return rows[0];
}
export async function approveContract(hotelId, id, actorId) {
  assertUuid(id, 'contract id');
  const { rows } = await query(
    `UPDATE contracts SET status = 'active', approved_by = $1 WHERE id = $2 AND hotel_id = $3 AND status = 'draft' RETURNING *`,
    [actorId, id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Draft contract not found');
  await writeAuditLog({ actorId, hotelId, action: 'contract.approve', entity: 'contract', entityId: id });
  return rows[0];
}

export async function listCommissions(hotelId) {
  const { rows } = await query(
    `SELECT cl.*, a.name AS agent_name
     FROM commission_lines cl
     JOIN reservations r ON r.id = cl.reservation_id
     JOIN agents a ON a.id = cl.agent_id
     WHERE r.hotel_id = $1 ORDER BY cl.id DESC`,
    [hotelId]
  );
  return rows;
}
export async function approveCommission(hotelId, id, actorId) {
  assertUuid(id, 'commission id');
  const { rows } = await query(
    `UPDATE commission_lines cl SET status = 'approved'
     FROM reservations r
     WHERE cl.id = $1 AND cl.reservation_id = r.id AND r.hotel_id = $2 AND cl.status = 'accrued'
     RETURNING cl.*`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Accrued commission line not found');
  await writeAuditLog({ actorId, hotelId, action: 'commission.approve', entity: 'commission_line', entityId: id });
  return rows[0];
}

export async function listProposals(hotelId) {
  const { rows } = await query(`SELECT * FROM proposals WHERE hotel_id = $1 ORDER BY id DESC`, [hotelId]);
  return rows;
}
export async function createProposal(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO proposals (lead_id, hotel_id, items, total, valid_until, status)
     VALUES ($1,$2,$3::jsonb,$4,$5::date,'draft') RETURNING *`,
    [data.leadId, hotelId, JSON.stringify(data.items), round2(data.total), data.validUntil ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'proposal.create', entity: 'proposal', entityId: rows[0].id });
  return rows[0];
}

// ---------- Domain 28: Marketing & Campaigns ----------
export async function listSegments(hotelId) {
  const { rows } = await query(`SELECT * FROM segments WHERE hotel_id = $1 OR hotel_id IS NULL ORDER BY name`, [hotelId]);
  return rows;
}
export async function evaluateSegmentGuests(hotelId, rules) {
  const conds = [`g.deleted_at IS NULL`, `g.merged_into_id IS NULL`];
  const params = [];
  if (hotelId) {
    params.push(hotelId);
    conds.push(`EXISTS (SELECT 1 FROM guest_hotel_links ghl WHERE ghl.guest_id = g.id AND ghl.hotel_id = $${params.length})`);
  }
  if (rules.vip_level_min !== undefined) {
    params.push(Number(rules.vip_level_min));
    conds.push(`g.vip_level >= $${params.length}`);
  }
  if (rules.nationality) {
    params.push(String(rules.nationality).toUpperCase());
    conds.push(`g.nationality = $${params.length}`);
  }
  if (rules.tag) {
    params.push(String(rules.tag));
    conds.push(`$${params.length} = ANY(g.tags)`);
  }
  const { rows } = await query(`SELECT g.id, g.email, g.phone_e164 FROM guests g WHERE ${conds.join(' AND ')}`, params);
  return rows;
}
export async function createSegment(hotelId, data, actorId) {
  const matched = await evaluateSegmentGuests(hotelId, data.rules);
  const { rows } = await query(
    `INSERT INTO segments (hotel_id, name, rules, estimated_size, last_evaluated_at, created_by)
     VALUES ($1,$2,$3::jsonb,$4,now(),$5) RETURNING *`,
    [hotelId, data.name, JSON.stringify(data.rules), matched.length, actorId]
  );
  await writeAuditLog({ actorId, hotelId, action: 'segment.create', entity: 'segment', entityId: rows[0].id, meta: { estimatedSize: matched.length } });
  return rows[0];
}

export async function listCampaigns(hotelId) {
  const { rows } = await query(`SELECT * FROM campaigns WHERE hotel_id = $1 ORDER BY id DESC`, [hotelId]);
  return rows;
}
export async function createCampaign(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO campaigns (hotel_id, name, channel, template_id, segment_id, promo_code, scheduled_for, campaign_type, trigger_event, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,$8,$9,'draft') RETURNING *`,
    [hotelId, data.name, data.channel, data.templateId ?? null, data.segmentId ?? null, data.promoCode ?? null, data.scheduledFor ?? null, data.campaignType, data.triggerEvent ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'campaign.create', entity: 'campaign', entityId: rows[0].id });
  return rows[0];
}
export async function launchCampaign(hotelId, id, actorId) {
  assertUuid(id, 'campaign id');
  const result = await tx(async (client) => {
    const campRes = await client.query(`SELECT * FROM campaigns WHERE id = $1 AND hotel_id = $2 FOR UPDATE`, [id, hotelId]);
    const camp = campRes.rows[0];
    if (!camp) throw new AppError(404, 'Campaign not found');
    if (!camp.segment_id) throw new AppError(400, 'Campaign requires a segment');
    const segRes = await client.query(`SELECT * FROM segments WHERE id = $1`, [camp.segment_id]);
    const guests = await evaluateSegmentGuests(hotelId, segRes.rows[0]?.rules || {});
    let queued = 0;
    let skippedNoConsent = 0;
    for (const g of guests) {
      // Strictly require current marketing consent before adding a recipient
      const consentRes = await client.query(
        `SELECT granted FROM guest_consents WHERE guest_id = $1 AND consent_type = 'marketing' ORDER BY created_at DESC LIMIT 1`,
        [g.id]
      );
      if (!consentRes.rows[0]?.granted) {
        skippedNoConsent++;
        continue;
      }
      await client.query(
        `INSERT INTO campaign_recipients (campaign_id, guest_id, status) VALUES ($1,$2,'queued') ON CONFLICT DO NOTHING`,
        [id, g.id]
      );
      queued++;
    }
    const upd = await client.query(
      `UPDATE campaigns SET status = 'sent', stats = $1::jsonb WHERE id = $2 RETURNING *`,
      [JSON.stringify({ queued, skippedNoConsent }), id]
    );
    return upd.rows[0];
  });
  await writeAuditLog({ actorId, hotelId, action: 'campaign.send', entity: 'campaign', entityId: id, meta: result.stats });
  return result;
}

// ---------- Domain 29: Upselling ----------
export async function listUpsellOffers(hotelId) {
  const { rows } = await query(`SELECT * FROM upsell_offers WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createUpsellOffer(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO upsell_offers (
       hotel_id, name, offer_type, conditions, price_mode, price, from_room_type_id, to_room_type_id,
       charge_code_id, capacity_per_day, valid_from, valid_to
     ) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11::date,$12::date) RETURNING *`,
    [hotelId, data.name, data.offerType, JSON.stringify(data.conditions), data.priceMode, round2(data.price), data.fromRoomTypeId ?? null, data.toRoomTypeId ?? null, data.chargeCodeId ?? null, data.capacityPerDay ?? null, data.validFrom ?? null, data.validTo ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'upsell_offer.create', entity: 'upsell_offer', entityId: rows[0].id });
  return rows[0];
}
export async function listUpsellOrders(hotelId) {
  const { rows } = await query(
    `SELECT uo.*, off.name AS offer_name FROM upsell_orders uo JOIN upsell_offers off ON off.id = uo.offer_id WHERE off.hotel_id = $1 ORDER BY uo.id DESC`,
    [hotelId]
  );
  return rows;
}
export async function createUpsellOrder(hotelId, data, actorId) {
  const offer = await query(`SELECT id FROM upsell_offers WHERE id = $1 AND hotel_id = $2`, [data.offerId, hotelId]);
  if (!offer.rows[0]) throw new AppError(404, 'Upsell offer not found');
  try {
    const { rows } = await query(
      `INSERT INTO upsell_orders (offer_id, reservation_id, channel, price, status)
       VALUES ($1,$2,$3,$4,'accepted') RETURNING *`,
      [data.offerId, data.reservationId, data.channel, round2(data.price)]
    );
    await writeAuditLog({ actorId, hotelId, action: 'upsell_order.create', entity: 'upsell_order', entityId: rows[0].id });
    return rows[0];
  } catch (err) {
    throw mapPgError(err, 'upsell order');
  }
}
export async function fulfilUpsellOrder(hotelId, id, actorId) {
  assertUuid(id, 'upsell order id');
  const { rows } = await query(
    `UPDATE upsell_orders uo SET status = 'fulfilled', fulfilled_at = now()
     FROM upsell_offers off WHERE uo.id = $1 AND uo.offer_id = off.id AND off.hotel_id = $2 RETURNING uo.*`,
    [id, hotelId]
  );
  if (!rows[0]) throw new AppError(404, 'Upsell order not found');
  await writeAuditLog({ actorId, hotelId, action: 'upsell_order.fulfil', entity: 'upsell_order', entityId: id });
  return rows[0];
}

// ---------- Domain 30: MICE ----------
export async function upsertHallLayout(hotelId, hallId, data, actorId) {
  assertUuid(hallId, 'hall id');
  const hall = await query(`SELECT id FROM banquet_halls WHERE id = $1 AND hotel_id = $2`, [hallId, hotelId]);
  if (!hall.rows[0]) throw new AppError(404, 'Banquet hall not found');
  const { rows } = await query(
    `INSERT INTO hall_layouts (hall_id, layout, capacity) VALUES ($1,$2,$3)
     ON CONFLICT (hall_id, layout) DO UPDATE SET capacity = EXCLUDED.capacity RETURNING *`,
    [hallId, data.layout, data.capacity]
  );
  await writeAuditLog({ actorId, hotelId, action: 'event_order.layout', entity: 'hall_layout', entityId: hallId, meta: data });
  return rows[0];
}
export async function listEventEquipment(hotelId) {
  const { rows } = await query(`SELECT * FROM event_equipment WHERE hotel_id = $1 ORDER BY name`, [hotelId]);
  return rows;
}
export async function createEventEquipment(hotelId, data, actorId) {
  const { rows } = await query(
    `INSERT INTO event_equipment (hotel_id, name, quantity, daily_rate) VALUES ($1,$2,$3,$4) RETURNING *`,
    [hotelId, data.name, data.quantity, round2(data.dailyRate)]
  );
  await writeAuditLog({ actorId, hotelId, action: 'event_equipment.create', entity: 'event_equipment', entityId: rows[0].id });
  return rows[0];
}
export async function bookEventEquipment(hotelId, eventId, data, actorId) {
  assertUuid(eventId, 'event id');
  const ev = await query(`SELECT id FROM banquet_events WHERE id = $1 AND hotel_id = $2`, [eventId, hotelId]);
  if (!ev.rows[0]) throw new AppError(404, 'Banquet event not found');
  const eq = await query(`SELECT quantity FROM event_equipment WHERE id = $1 AND hotel_id = $2`, [data.equipmentId, hotelId]);
  if (!eq.rows[0]) throw new AppError(404, 'Equipment not found');
  if (data.quantity > eq.rows[0].quantity) throw new AppError(409, 'Requested quantity exceeds total stock');
  const { rows } = await query(
    `INSERT INTO event_equipment_bookings (event_id, equipment_id, quantity) VALUES ($1,$2,$3)
     ON CONFLICT (event_id, equipment_id) DO UPDATE SET quantity = EXCLUDED.quantity RETURNING *`,
    [eventId, data.equipmentId, data.quantity]
  );
  await writeAuditLog({ actorId, hotelId, action: 'event_equipment.book', entity: 'event_equipment_booking', entityId: eventId, meta: data });
  return rows[0];
}
export async function listEventAgenda(hotelId, eventId) {
  assertUuid(eventId, 'event id');
  const { rows } = await query(
    `SELECT a.* FROM event_agenda_items a JOIN banquet_events e ON e.id = a.event_id WHERE a.event_id = $1 AND e.hotel_id = $2 ORDER BY a.starts_at`,
    [eventId, hotelId]
  );
  return rows;
}
export async function createEventAgendaItem(hotelId, eventId, data, actorId) {
  assertUuid(eventId, 'event id');
  const ev = await query(`SELECT id FROM banquet_events WHERE id = $1 AND hotel_id = $2`, [eventId, hotelId]);
  if (!ev.rows[0]) throw new AppError(404, 'Banquet event not found');
  const { rows } = await query(
    `INSERT INTO event_agenda_items (event_id, starts_at, ends_at, title, service_type, menu_package, notes)
     VALUES ($1,$2::timestamptz,$3::timestamptz,$4,$5,$6::jsonb,$7) RETURNING *`,
    [eventId, data.startsAt, data.endsAt, data.title, data.serviceType ?? null, data.menuPackage ? JSON.stringify(data.menuPackage) : null, data.notes ?? null]
  );
  await writeAuditLog({ actorId, hotelId, action: 'event_order.agenda_add', entity: 'event_agenda_item', entityId: rows[0].id });
  return rows[0];
}

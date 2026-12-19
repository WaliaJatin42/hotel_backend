import crypto from 'node:crypto';
import { query, tx } from '../../database/db.js';
import { encryptSecret, decryptSecret, getLast4 } from '../../common/crypto.js';
import { normalizeEmail, normalizePhoneE164 } from '../../common/normalize.js';
import { assertGuestVisible, getGuestVisibility } from '../../common/guest-visibility.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { decodeCursor, encodeCursor } from '../../common/validation.js';
import { evaluateTierForLifetimePoints } from '../loyalty/loyalty.service.js';

const PAGE_SIZE = 50;

const GUEST_LIST_COLUMNS = `
  g.id, g.title, g.first_name, g.last_name, g.email, g.phone, g.phone_e164,
  g.nationality, g.language, g.company_id, g.vip_level, g.tags,
  g.is_blacklisted, g.merged_into_id, g.anonymized_at, g.created_at
`;

const GUEST_DETAIL_COLUMNS = `
  id, title, first_name, last_name, email, phone, phone_e164,
  date_of_birth::text AS date_of_birth, gender, nationality, language,
  address_line1, address_line2, city, state, country_code, postal_code,
  company_id, vip_level, tags, preferences, is_blacklisted, blacklist_reason,
  merged_into_id, anonymized_at, deleted_at, created_by, created_at, updated_at
`;

export async function resolveSurvivingGuestId(executor, guestId) {
  let current = guestId;
  for (let i = 0; i < 5; i += 1) {
    const { rows } = await executor.query(
      `SELECT id, merged_into_id FROM guests WHERE id = $1`,
      [current]
    );
    if (rows.length === 0) return null;
    if (!rows[0].merged_into_id) return rows[0].id;
    current = rows[0].merged_into_id;
  }
  return current;
}

export async function findDuplicateCandidates(
  executor,
  { email, phoneE164, firstName, lastName, excludeId = null }
) {
  const fullName = `${firstName} ${lastName ?? ''}`.trim().toLowerCase();
  const conds = [];
  const params = [];

  if (email) {
    params.push(email);
    conds.push(`lower(email) = $${params.length}`);
  }
  if (phoneE164) {
    params.push(phoneE164);
    conds.push(`phone_e164 = $${params.length}`);
  }
  if (fullName.length >= 3) {
    params.push(fullName);
    conds.push(`similarity(lower(first_name || ' ' || coalesce(last_name, '')), $${params.length}) >= 0.45`);
  }

  if (conds.length === 0) return [];

  let excludeClause = '';
  if (excludeId) {
    params.push(excludeId);
    excludeClause = `AND id <> $${params.length}`;
  }

  const { rows } = await executor.query(
    `SELECT id, first_name, last_name, email, phone_e164, vip_level, is_blacklisted
     FROM guests
     WHERE deleted_at IS NULL
       AND merged_into_id IS NULL
       ${excludeClause}
       AND (${conds.join(' OR ')})
     LIMIT 10`,
    params
  );
  return rows;
}

export async function findOrCreateGuestForBooking(
  executor,
  { contactName, contactEmail, contactPhone, hotelId, actorId, defaultCountry = 'IN' }
) {
  const email = normalizeEmail(contactEmail);
  const phoneE164 = normalizePhoneE164(contactPhone, defaultCountry);

  const nameParts = String(contactName || 'Guest').trim().split(/\s+/);
  const firstName = nameParts[0] || 'Guest';
  const lastName = nameParts.length > 1 ? nameParts.slice(1).join(' ') : null;

  if (email) {
    const { rows } = await executor.query(
      `SELECT id, is_blacklisted, blacklist_reason
       FROM guests
       WHERE lower(email) = $1 AND deleted_at IS NULL AND merged_into_id IS NULL`,
      [email]
    );
    if (rows.length === 1) {
      return { guest: rows[0], duplicates: [] };
    }
    if (rows.length > 1) {
      return { guest: null, duplicates: rows };
    }
  }

  if (phoneE164) {
    const { rows } = await executor.query(
      `SELECT id, is_blacklisted, blacklist_reason
       FROM guests
       WHERE phone_e164 = $1 AND deleted_at IS NULL AND merged_into_id IS NULL`,
      [phoneE164]
    );
    if (rows.length === 1) {
      return { guest: rows[0], duplicates: [] };
    }
    if (rows.length > 1) {
      return { guest: null, duplicates: rows };
    }
  }

  const { rows } = await executor.query(
    `INSERT INTO guests (first_name, last_name, email, phone, phone_e164, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, is_blacklisted, blacklist_reason`,
    [firstName, lastName, email, contactPhone ?? null, phoneE164, actorId ?? null]
  );
  const guest = rows[0];

  if (hotelId) {
    await executor.query(
      `INSERT INTO guest_hotel_links (guest_id, hotel_id)
       VALUES ($1, $2)
       ON CONFLICT (guest_id, hotel_id) DO NOTHING`,
      [guest.id, hotelId]
    );
  }

  return { guest, duplicates: [] };
}

export async function searchGuests(actor, { q, email, phone, hotelId, tag, cursor }) {
  const visibility = await getGuestVisibility(actor, 'guest.read');
  if (!visibility.all && visibility.hotelIds.length === 0) {
    throw new AppError(403, 'Forbidden');
  }

  if (hotelId && !visibility.all && !visibility.hotelIds.includes(hotelId)) {
    throw new AppError(403, 'Forbidden');
  }

  const conditions = ['g.deleted_at IS NULL', 'g.merged_into_id IS NULL'];
  const params = [];

  if (!visibility.all) {
    params.push(hotelId ? [hotelId] : visibility.hotelIds);
    conditions.push(
      `EXISTS (SELECT 1 FROM guest_hotel_links ghl WHERE ghl.guest_id = g.id AND ghl.hotel_id = ANY($${params.length}::uuid[]))`
    );
  } else if (hotelId) {
    params.push(hotelId);
    conditions.push(
      `EXISTS (SELECT 1 FROM guest_hotel_links ghl WHERE ghl.guest_id = g.id AND ghl.hotel_id = $${params.length}::uuid)`
    );
  }

  if (email) {
    params.push(normalizeEmail(email));
    conditions.push(`lower(g.email) = $${params.length}`);
  }
  if (phone) {
    const normalized = normalizePhoneE164(phone);
    params.push(normalized ?? phone);
    conditions.push(`g.phone_e164 = $${params.length}`);
  }
  if (tag) {
    params.push(tag);
    conditions.push(`$${params.length} = ANY(g.tags)`);
  }
  if (q) {
    params.push(q.toLowerCase());
    const idx = params.length;
    conditions.push(
      `(lower(g.first_name || ' ' || coalesce(g.last_name, '')) % $${idx}
        OR lower(g.first_name || ' ' || coalesce(g.last_name, '')) LIKE '%' || $${idx} || '%'
        OR lower(coalesce(g.email, '')) = $${idx})`
    );
  }
  if (cursor) {
    const decoded = decodeCursor(cursor);
    if (typeof decoded.v !== 'string' || Number.isNaN(Date.parse(decoded.v))) {
      throw new AppError(400, 'Invalid cursor');
    }
    params.push(decoded.v, decoded.id);
    conditions.push(`(g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }

  params.push(PAGE_SIZE + 1);
  const { rows } = await query(
    `SELECT ${GUEST_LIST_COLUMNS}, g.created_at::text AS _cursor_ts
     FROM guests g
     WHERE ${conditions.join(' AND ')}
     ORDER BY g.created_at DESC, g.id DESC
     LIMIT $${params.length}`,
    params
  );

  const hasMore = rows.length > PAGE_SIZE;
  const pageRows = hasMore ? rows.slice(0, PAGE_SIZE) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    data: pageRows.map(({ _cursor_ts, ...row }) => row),
    nextCursor: hasMore && lastRow ? encodeCursor(lastRow._cursor_ts, lastRow.id) : null,
  };
}

export async function createGuest(data, actor, hotelId = null) {
  const email = normalizeEmail(data.email);
  const phoneE164 = normalizePhoneE164(data.phone, data.default_country);

  const result = await tx(async (client) => {
    const duplicates = await findDuplicateCandidates(client, {
      email,
      phoneE164,
      firstName: data.first_name,
      lastName: data.last_name,
    });

    const { rows } = await client.query(
      `INSERT INTO guests (
         title, first_name, last_name, email, phone, phone_e164,
         date_of_birth, gender, nationality, language,
         address_line1, address_line2, city, state, country_code, postal_code,
         company_id, vip_level, tags, preferences, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::text[],$20::jsonb,$21)
       RETURNING ${GUEST_DETAIL_COLUMNS}`,
      [
        data.title ?? null,
        data.first_name,
        data.last_name ?? null,
        email,
        data.phone ?? null,
        phoneE164,
        data.date_of_birth ?? null,
        data.gender ?? null,
        data.nationality ?? null,
        data.language ?? null,
        data.address_line1 ?? null,
        data.address_line2 ?? null,
        data.city ?? null,
        data.state ?? null,
        data.country_code ?? null,
        data.postal_code ?? null,
        data.company_id ?? null,
        data.vip_level,
        data.tags,
        JSON.stringify(data.preferences),
        actor.id,
      ]
    );
    const guest = rows[0];

    const linkHotelId = data.hotel_id ?? hotelId;
    if (linkHotelId) {
      await client.query(
        `INSERT INTO guest_hotel_links (guest_id, hotel_id)
         VALUES ($1, $2)
         ON CONFLICT (guest_id, hotel_id) DO NOTHING`,
        [guest.id, linkHotelId]
      );
    }

    return { guest, duplicate_candidates: duplicates };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.create',
    entity: 'guest',
    entityId: result.guest.id,
    hotelId: data.hotel_id ?? hotelId,
    meta: { first_name: result.guest.first_name, has_duplicates: result.duplicate_candidates.length > 0 },
  });
  return result;
}

export async function getGuestById(guestId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');

  await assertGuestVisible({ query }, actor, resolvedId, 'guest.read');

  const { rows } = await query(
    `SELECT ${GUEST_DETAIL_COLUMNS} FROM guests WHERE id = $1 AND deleted_at IS NULL`,
    [resolvedId]
  );
  if (rows.length === 0) throw new AppError(404, 'Guest not found');

  const [consentsRes, alertNotesRes] = await Promise.all([
    query(
      `SELECT DISTINCT ON (consent_type)
         consent_type, granted, source, created_at
       FROM guest_consents
       WHERE guest_id = $1
       ORDER BY consent_type, created_at DESC, id DESC`,
      [resolvedId]
    ),
    query(
      `SELECT id, hotel_id, note, is_alert, created_at
       FROM guest_notes
       WHERE guest_id = $1 AND is_alert = TRUE
       ORDER BY created_at DESC`,
      [resolvedId]
    ),
  ]);

  return {
    ...rows[0],
    resolved_from: resolvedId !== guestId ? guestId : undefined,
    consents: consentsRes.rows,
    alert_notes: alertNotesRes.rows,
  };
}

export async function updateGuest(guestId, data, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');

  await assertGuestVisible({ query }, actor, resolvedId, 'guest.edit');

  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${GUEST_DETAIL_COLUMNS} FROM guests WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [resolvedId]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Guest not found');

    const nextEmail = data.email !== undefined ? normalizeEmail(data.email) : existing.email;
    const nextPhone = data.phone !== undefined ? data.phone : existing.phone;
    const nextPhoneE164 =
      data.phone !== undefined || data.default_country !== undefined
        ? normalizePhoneE164(nextPhone, data.default_country ?? existing.country_code ?? 'IN')
        : existing.phone_e164;

    const { rows } = await client.query(
      `UPDATE guests
       SET title = $2, first_name = $3, last_name = $4, email = $5,
           phone = $6, phone_e164 = $7, date_of_birth = $8::date,
           gender = $9, nationality = $10, language = $11,
           address_line1 = $12, address_line2 = $13, city = $14, state = $15,
           country_code = $16, postal_code = $17, company_id = $18,
           vip_level = $19, tags = $20::text[], preferences = $21::jsonb,
           is_blacklisted = $22, blacklist_reason = $23, updated_at = NOW()
       WHERE id = $1
       RETURNING ${GUEST_DETAIL_COLUMNS}`,
      [
        resolvedId,
        data.title !== undefined ? data.title : existing.title,
        data.first_name ?? existing.first_name,
        data.last_name !== undefined ? data.last_name : existing.last_name,
        nextEmail,
        nextPhone,
        nextPhoneE164,
        data.date_of_birth !== undefined ? data.date_of_birth : existing.date_of_birth,
        data.gender !== undefined ? data.gender : existing.gender,
        data.nationality !== undefined ? data.nationality : existing.nationality,
        data.language !== undefined ? data.language : existing.language,
        data.address_line1 !== undefined ? data.address_line1 : existing.address_line1,
        data.address_line2 !== undefined ? data.address_line2 : existing.address_line2,
        data.city !== undefined ? data.city : existing.city,
        data.state !== undefined ? data.state : existing.state,
        data.country_code !== undefined ? data.country_code : existing.country_code,
        data.postal_code !== undefined ? data.postal_code : existing.postal_code,
        data.company_id !== undefined ? data.company_id : existing.company_id,
        data.vip_level ?? existing.vip_level,
        data.tags ?? existing.tags,
        JSON.stringify(data.preferences ?? existing.preferences),
        data.is_blacklisted ?? existing.is_blacklisted,
        data.blacklist_reason !== undefined ? data.blacklist_reason : existing.blacklist_reason,
      ]
    );
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.update',
    entity: 'guest',
    entityId: resolvedId,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteOrAnonymizeGuest(guestId, actor, { anonymize = false, confirm = false } = {}) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');

  await assertGuestVisible({ query }, actor, resolvedId, 'guest.delete');

  if (anonymize) {
    if (!confirm) {
      throw new AppError(400, 'Anonymization is irreversible; pass confirm=true');
    }

    await tx(async (client) => {
      const { rowCount } = await client.query(
        `SELECT 1 FROM guests WHERE id = $1 FOR UPDATE`,
        [resolvedId]
      );
      if (rowCount === 0) throw new AppError(404, 'Guest not found');

      await client.query(
        `UPDATE guests
         SET title = NULL, first_name = 'Anonymized', last_name = 'Guest',
             email = NULL, phone = NULL, phone_e164 = NULL, date_of_birth = NULL,
             gender = NULL, address_line1 = NULL, address_line2 = NULL,
             city = NULL, state = NULL, postal_code = NULL,
             preferences = '{}'::jsonb, tags = '{}'::text[],
             anonymized_at = NOW(), deleted_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [resolvedId]
      );

      await client.query(
        `DELETE FROM guest_documents WHERE guest_id = $1`,
        [resolvedId]
      );
    });

    await writeAuditLog({
      actorId: actor.id,
      action: 'guest.anonymize',
      entity: 'guest',
      entityId: resolvedId,
    });
    return { anonymized: true };
  }

  const { rowCount } = await query(
    `UPDATE guests SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL`,
    [resolvedId]
  );
  if (rowCount === 0) throw new AppError(404, 'Guest not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.delete',
    entity: 'guest',
    entityId: resolvedId,
  });
  return { deleted: true };
}

export async function getGuestStays(guestId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');

  const visibility = await assertGuestVisible({ query }, actor, resolvedId, 'guest.read');

  const params = [resolvedId];
  let hotelClause = '';
  if (!visibility.all) {
    params.push(visibility.hotelIds);
    hotelClause = `AND ghl.hotel_id = ANY($2::uuid[])`;
  }

  const { rows } = await query(
    `SELECT ghl.hotel_id, h.name AS hotel_name, h.code AS hotel_code,
            ghl.first_stay_date::text AS first_stay_date,
            ghl.last_stay_date::text AS last_stay_date,
            ghl.stay_count, ghl.total_spend
     FROM guest_hotel_links ghl
     JOIN hotels h ON h.id = ghl.hotel_id
     WHERE ghl.guest_id = $1 ${hotelClause}
     ORDER BY ghl.last_stay_date DESC NULLS LAST`,
    params
  );
  return rows;
}

export async function listGuestNotes(guestId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest.read');

  const { rows } = await query(
    `SELECT id, guest_id, hotel_id, note, is_alert, created_by, created_at
     FROM guest_notes
     WHERE guest_id = $1
     ORDER BY is_alert DESC, created_at DESC`,
    [resolvedId]
  );
  return rows;
}

export async function addGuestNote(guestId, data, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest.edit');

  const { rows } = await query(
    `INSERT INTO guest_notes (guest_id, hotel_id, note, is_alert, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, guest_id, hotel_id, note, is_alert, created_by, created_at`,
    [resolvedId, data.hotel_id ?? null, data.note, data.is_alert, actor.id]
  );

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.note_create',
    entity: 'guest_note',
    entityId: rows[0].id,
    hotelId: data.hotel_id ?? null,
    meta: { guest_id: resolvedId, is_alert: data.is_alert },
  });
  return rows[0];
}

export async function putGuestConsents(guestId, consents, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest.edit');

  const saved = await tx(async (client) => {
    const inserted = [];
    for (const c of consents) {
      const { rows } = await client.query(
        `INSERT INTO guest_consents (guest_id, consent_type, granted, source, recorded_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, guest_id, consent_type, granted, source, created_at`,
        [resolvedId, c.consent_type, c.granted, c.source ?? null, actor.id]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.consent_update',
    entity: 'guest',
    entityId: resolvedId,
    meta: { consent_types: consents.map((c) => `${c.consent_type}:${c.granted}`) },
  });
  return saved;
}

export async function hasMarketingConsent(guestId, consentType) {
  const { rows } = await query(
    `SELECT granted
     FROM guest_consents
     WHERE guest_id = $1 AND consent_type = $2
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [guestId, consentType]
  );
  return Boolean(rows[0]?.granted);
}

export async function listGuestDocuments(guestId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest_document.read');

  const { rows } = await query(
    `SELECT id, guest_id, doc_type, number_last4, issuing_country,
            expiry_date::text AS expiry_date, file_key, verified_at, created_at
     FROM guest_documents
     WHERE guest_id = $1 AND deleted_at IS NULL
     ORDER BY created_at DESC`,
    [resolvedId]
  );
  return rows;
}

export async function createGuestDocument(guestId, data, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest_document.create');

  const encrypted = encryptSecret(data.number);
  const last4 = getLast4(data.number);
  const fileKey = `guests/${resolvedId}/docs/${crypto.randomUUID()}`;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  const { rows } = await query(
    `INSERT INTO guest_documents (
       guest_id, doc_type, number_encrypted, number_last4, issuing_country,
       expiry_date, file_key, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8)
     RETURNING id, guest_id, doc_type, number_last4, issuing_country,
               expiry_date::text AS expiry_date, file_key, created_at`,
    [
      resolvedId,
      data.doc_type,
      encrypted,
      last4,
      data.issuing_country ?? null,
      data.expiry_date ?? null,
      fileKey,
      actor.id,
    ]
  );

  const warning =
    data.expiry_date && data.departure_date && data.expiry_date < data.departure_date
      ? 'Document expires before departure date'
      : null;

  // Never log the plaintext or encrypted document number.
  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_document.create',
    entity: 'guest_document',
    entityId: rows[0].id,
    meta: { guest_id: resolvedId, doc_type: data.doc_type, last4 },
  });

  return {
    ...rows[0],
    warning,
    upload_url: `https://storage.local/upload/${fileKey}?expires=${encodeURIComponent(expiresAt)}`,
  };
}

export async function revealGuestDocument(guestId, docId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest_document.read');

  const { rows } = await query(
    `SELECT id, guest_id, doc_type, number_encrypted, number_last4,
            issuing_country, expiry_date::text AS expiry_date
     FROM guest_documents
     WHERE id = $1 AND guest_id = $2 AND deleted_at IS NULL`,
    [docId, resolvedId]
  );
  const doc = rows[0];
  if (!doc) throw new AppError(404, 'Document not found');

  const number = decryptSecret(doc.number_encrypted);

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_document.reveal',
    entity: 'guest_document',
    entityId: docId,
    meta: { guest_id: resolvedId, doc_type: doc.doc_type, last4: doc.number_last4 },
  });

  return {
    id: doc.id,
    guest_id: doc.guest_id,
    doc_type: doc.doc_type,
    number,
    number_last4: doc.number_last4,
    issuing_country: doc.issuing_country,
    expiry_date: doc.expiry_date,
  };
}

export async function deleteGuestDocument(guestId, docId, actor) {
  const resolvedId = await resolveSurvivingGuestId({ query }, guestId);
  if (!resolvedId) throw new AppError(404, 'Guest not found');
  await assertGuestVisible({ query }, actor, resolvedId, 'guest_document.delete');

  const { rows } = await query(
    `UPDATE guest_documents
     SET deleted_at = NOW(), file_key = NULL
     WHERE id = $1 AND guest_id = $2 AND deleted_at IS NULL
     RETURNING id, doc_type, number_last4`,
    [docId, resolvedId]
  );
  if (rows.length === 0) throw new AppError(404, 'Document not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest_document.delete',
    entity: 'guest_document',
    entityId: docId,
    meta: { guest_id: resolvedId, doc_type: rows[0].doc_type },
  });
}

export async function mergeGuests(survivorId, duplicateIds, actor) {
  const uniqueDupIds = [...new Set(duplicateIds.filter((id) => id !== survivorId))];
  if (uniqueDupIds.length === 0) {
    throw new AppError(400, 'At least one distinct duplicate guest ID is required');
  }

  const merged = await tx(async (client) => {
    const allIds = [survivorId, ...uniqueDupIds].sort();
    const { rows: lockedRows } = await client.query(
      `SELECT id, is_blacklisted, blacklist_reason, merged_into_id, deleted_at
       FROM guests
       WHERE id = ANY($1::uuid[])
       ORDER BY id ASC
       FOR UPDATE`,
      [allIds]
    );
    const byId = new Map(lockedRows.map((r) => [r.id, r]));
    const survivor = byId.get(survivorId);
    if (!survivor || survivor.deleted_at || survivor.merged_into_id) {
      throw new AppError(404, 'Surviving guest not found or already merged');
    }

    let inheritBlacklist = survivor.is_blacklisted;
    let inheritReason = survivor.blacklist_reason;

    for (const dupId of uniqueDupIds) {
      const dup = byId.get(dupId);
      if (!dup || dup.merged_into_id) {
        throw new AppError(400, `Duplicate guest ${dupId} not found or already merged`);
      }
      if (dup.is_blacklisted && !inheritBlacklist) {
        inheritBlacklist = true;
        inheritReason = dup.blacklist_reason || 'Inherited during profile merge';
      }

      await client.query(`UPDATE reservations SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      await client.query(
        `INSERT INTO reservation_guests (reservation_room_id, guest_id, guest_type, is_primary)
         SELECT reservation_room_id, $1, guest_type, is_primary
         FROM reservation_guests
         WHERE guest_id = $2
         ON CONFLICT (reservation_room_id, guest_id) DO NOTHING`,
        [survivorId, dupId]
      );
      await client.query(`DELETE FROM reservation_guests WHERE guest_id = $1`, [dupId]);

      await client.query(`UPDATE guest_documents SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      await client.query(`UPDATE guest_notes SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      await client.query(`UPDATE guest_consents SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      await client.query(`UPDATE guest_feedback SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      await client.query(`UPDATE guest_requests SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);

      // Merge hotel links by summing stay counts & spend.
      await client.query(
        `INSERT INTO guest_hotel_links (guest_id, hotel_id, first_stay_date, last_stay_date, stay_count, total_spend)
         SELECT $1, hotel_id, first_stay_date, last_stay_date, stay_count, total_spend
         FROM guest_hotel_links
         WHERE guest_id = $2
         ON CONFLICT (guest_id, hotel_id) DO UPDATE SET
           first_stay_date = LEAST(guest_hotel_links.first_stay_date, EXCLUDED.first_stay_date),
           last_stay_date = GREATEST(guest_hotel_links.last_stay_date, EXCLUDED.last_stay_date),
           stay_count = guest_hotel_links.stay_count + EXCLUDED.stay_count,
           total_spend = guest_hotel_links.total_spend + EXCLUDED.total_spend`,
        [survivorId, dupId]
      );
      await client.query(`DELETE FROM guest_hotel_links WHERE guest_id = $1`, [dupId]);

      // Merge loyalty points & re-point immutable ledger rows.
      const { rows: dupLoyRows } = await client.query(
        `SELECT points_balance, lifetime_points FROM guest_loyalty WHERE guest_id = $1 FOR UPDATE`,
        [dupId]
      );
      if (dupLoyRows.length > 0) {
        const dl = dupLoyRows[0];
        const { rows: survLoyRows } = await client.query(
          `SELECT guest_id, points_balance, lifetime_points FROM guest_loyalty WHERE guest_id = $1 FOR UPDATE`,
          [survivorId]
        );
        if (survLoyRows.length === 0) {
          await client.query(`UPDATE guest_loyalty SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
        } else {
          const newBalance = survLoyRows[0].points_balance + dl.points_balance;
          const newLifetime = survLoyRows[0].lifetime_points + dl.lifetime_points;
          const newTierId = await evaluateTierForLifetimePoints(client, newLifetime);
          await client.query(
            `UPDATE guest_loyalty
             SET points_balance = $2, lifetime_points = $3, tier_id = $4
             WHERE guest_id = $1`,
            [survivorId, newBalance, newLifetime, newTierId]
          );
          await client.query(`DELETE FROM guest_loyalty WHERE guest_id = $1`, [dupId]);
        }
        await client.query(`UPDATE loyalty_transactions SET guest_id = $1 WHERE guest_id = $2`, [survivorId, dupId]);
      }

      await client.query(
        `UPDATE guests SET merged_into_id = $1, deleted_at = NOW(), updated_at = NOW() WHERE id = $2`,
        [survivorId, dupId]
      );
    }

    if (inheritBlacklist !== survivor.is_blacklisted) {
      await client.query(
        `UPDATE guests SET is_blacklisted = TRUE, blacklist_reason = $2, updated_at = NOW() WHERE id = $1`,
        [survivorId, inheritReason]
      );
    }

    return { survivor_id: survivorId, merged_ids: uniqueDupIds, is_blacklisted: inheritBlacklist };
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'guest.merge',
    entity: 'guest',
    entityId: survivorId,
    meta: merged,
  });
  return merged;
}

import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';

const COMPANY_COLUMNS = `
  id, name, tax_registration_no, contact_name, contact_email, contact_phone,
  address, country_code, credit_days, credit_limit, default_rate_plan_id,
  is_active, notes, created_at
`;

export async function listCompanies({ search } = {}) {
  const params = [];
  let where = '';
  if (search) {
    params.push(search.toLowerCase());
    where = `WHERE lower(name) % $1 OR lower(name) LIKE '%' || $1 || '%'`;
  }

  const { rows } = await query(
    `SELECT ${COMPANY_COLUMNS} FROM companies ${where} ORDER BY name ASC LIMIT 100`,
    params
  );
  return rows;
}

export async function createCompany(data, actor) {
  if (data.default_rate_plan_id) {
    const { rowCount } = await query(
      `SELECT 1 FROM rate_plans WHERE id = $1 AND deleted_at IS NULL`,
      [data.default_rate_plan_id]
    );
    if (rowCount === 0) throw new AppError(400, 'Default rate plan not found');
  }

  const { rows } = await query(
    `INSERT INTO companies (
       name, tax_registration_no, contact_name, contact_email, contact_phone,
       address, country_code, credit_days, credit_limit, default_rate_plan_id,
       is_active, notes
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING ${COMPANY_COLUMNS}`,
    [
      data.name,
      data.tax_registration_no ?? null,
      data.contact_name ?? null,
      data.contact_email ?? null,
      data.contact_phone ?? null,
      data.address ?? null,
      data.country_code ?? null,
      data.credit_days,
      data.credit_limit ?? null,
      data.default_rate_plan_id ?? null,
      data.is_active,
      data.notes ?? null,
    ]
  );
  const company = rows[0];

  await writeAuditLog({
    actorId: actor.id,
    action: 'company.create',
    entity: 'company',
    entityId: company.id,
    meta: { name: company.name },
  });
  return company;
}

export async function updateCompany(id, data, actor) {
  const updated = await tx(async (client) => {
    const { rows: existingRows } = await client.query(
      `SELECT ${COMPANY_COLUMNS} FROM companies WHERE id = $1 FOR UPDATE`,
      [id]
    );
    const existing = existingRows[0];
    if (!existing) throw new AppError(404, 'Company not found');

    if (data.default_rate_plan_id) {
      const { rowCount } = await client.query(
        `SELECT 1 FROM rate_plans WHERE id = $1 AND deleted_at IS NULL`,
        [data.default_rate_plan_id]
      );
      if (rowCount === 0) throw new AppError(400, 'Default rate plan not found');
    }

    const { rows } = await client.query(
      `UPDATE companies
       SET name = $2, tax_registration_no = $3, contact_name = $4,
           contact_email = $5, contact_phone = $6, address = $7,
           country_code = $8, credit_days = $9, credit_limit = $10,
           default_rate_plan_id = $11, is_active = $12, notes = $13
       WHERE id = $1
       RETURNING ${COMPANY_COLUMNS}`,
      [
        id,
        data.name ?? existing.name,
        data.tax_registration_no !== undefined ? data.tax_registration_no : existing.tax_registration_no,
        data.contact_name !== undefined ? data.contact_name : existing.contact_name,
        data.contact_email !== undefined ? data.contact_email : existing.contact_email,
        data.contact_phone !== undefined ? data.contact_phone : existing.contact_phone,
        data.address !== undefined ? data.address : existing.address,
        data.country_code !== undefined ? data.country_code : existing.country_code,
        data.credit_days ?? existing.credit_days,
        data.credit_limit !== undefined ? data.credit_limit : existing.credit_limit,
        data.default_rate_plan_id !== undefined ? data.default_rate_plan_id : existing.default_rate_plan_id,
        data.is_active ?? existing.is_active,
        data.notes !== undefined ? data.notes : existing.notes,
      ]
    );
    return rows[0];
  });

  await writeAuditLog({
    actorId: actor.id,
    action: 'company.update',
    entity: 'company',
    entityId: id,
    meta: { updatedFields: Object.keys(data) },
  });
  return updated;
}

export async function deleteCompany(id, actor) {
  const { rows } = await query(
    `DELETE FROM companies WHERE id = $1 RETURNING id, name`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Company not found');

  await writeAuditLog({
    actorId: actor.id,
    action: 'company.delete',
    entity: 'company',
    entityId: id,
    meta: { name: rows[0].name },
  });
}

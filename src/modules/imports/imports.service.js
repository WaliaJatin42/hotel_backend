import { query, tx } from '../../database/db.js';
import { writeAuditLog } from '../../common/audit.js';
import { AppError } from '../../common/errors.js';
import { IMPORTERS } from './importers.js';

export function getImportTemplate(entityType) {
  const imp = IMPORTERS[entityType];
  if (!imp) throw new AppError(404, `Unknown importer: ${entityType}`);
  const header = imp.columns.join(',');
  const exampleRow = imp.columns.map((c) => imp.example[c] ?? '').join(',');
  return {
    entity_type: entityType,
    columns: imp.columns,
    csv_template: `${header}\n${exampleRow}`,
  };
}

function mapRow(raw, mapping) {
  if (!mapping || Object.keys(mapping).length === 0) return raw;
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[mapping[k] ?? k] = v;
  }
  return out;
}

/**
 * Dry-run validation: writes ONLY to import_jobs & import_rows, NEVER to live tables.
 */
export async function createAndValidateImportJob(data, actor) {
  const imp = IMPORTERS[data.entity_type];
  if (!imp) throw new AppError(400, `Unsupported entity_type: ${data.entity_type}`);
  if (data.entity_type !== 'stock_items' && !data.hotel_id) {
    throw new AppError(400, `hotel_id is required for '${data.entity_type}' import`);
  }

  const job = await tx(async (client) => {
    const { rows: jRows } = await client.query(
      `INSERT INTO import_jobs (
         hotel_id, entity_type, source_file_key, external_system, mapping,
         mode, status, total_rows, created_by
       )
       VALUES ($1,$2,$3,$4,$5::jsonb,'validate','validating',$6,$7)
       RETURNING id, hotel_id, entity_type, source_file_key, external_system, mode, status, total_rows, created_at`,
      [data.hotel_id ?? null, data.entity_type, data.source_file_key, data.external_system, JSON.stringify(data.mapping), data.rows.length, actor.id]
    );
    const created = jRows[0];

    let validCount = 0;
    let invalidCount = 0;
    for (let i = 0; i < data.rows.length; i += 1) {
      const mapped = mapRow(data.rows[i], data.mapping);
      const parsed = imp.schema.safeParse(mapped);
      if (parsed.success) {
        validCount += 1;
        await client.query(
          `INSERT INTO import_rows (job_id, row_no, raw, status) VALUES ($1,$2,$3::jsonb,'valid')`,
          [created.id, i + 1, JSON.stringify(mapped)]
        );
      } else {
        invalidCount += 1;
        const errs = parsed.error.issues.map((iss) => `${iss.path.join('.')}: ${iss.message}`);
        await client.query(
          `INSERT INTO import_rows (job_id, row_no, raw, status, errors) VALUES ($1,$2,$3::jsonb,'invalid',$4::jsonb)`,
          [created.id, i + 1, JSON.stringify(mapped), JSON.stringify(errs)]
        );
      }
    }

    const { rows: done } = await client.query(
      `UPDATE import_jobs
       SET status = 'validated', valid_rows = $2, invalid_rows = $3
       WHERE id = $1
       RETURNING id, hotel_id, entity_type, external_system, mode, status,
                 total_rows, valid_rows, invalid_rows, imported_rows, created_at`,
      [created.id, validCount, invalidCount]
    );
    return done[0];
  });

  await writeAuditLog({ actorId: actor.id, action: 'import.validate', entity: 'import_job', entityId: job.id, hotelId: job.hotel_id, meta: { entity_type: job.entity_type, valid_rows: job.valid_rows, invalid_rows: job.invalid_rows } });
  return job;
}

export async function getImportJob(id) {
  const { rows } = await query(
    `SELECT id, hotel_id, entity_type, source_file_key, external_system, mapping, mode,
            status, total_rows, valid_rows, invalid_rows, imported_rows,
            error_report_key, created_by, created_at, finished_at
     FROM import_jobs WHERE id = $1`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Import job not found');
  return rows[0];
}

export async function getImportJobErrors(id) {
  await getImportJob(id);
  const { rows } = await query(
    `SELECT row_no, raw, status, errors FROM import_rows
     WHERE job_id = $1 AND status = 'invalid' ORDER BY row_no ASC LIMIT 200`,
    [id]
  );
  return rows;
}

export async function commitImportJob(id, actor) {
  const job = await getImportJob(id);
  if (job.status !== 'validated') {
    throw new AppError(409, `Import job must be 'validated' before commit (current: ${job.status})`);
  }
  const imp = IMPORTERS[job.entity_type];

  const { rows: validRows } = await query(
    `SELECT row_no, raw FROM import_rows WHERE job_id = $1 AND status = 'valid' ORDER BY row_no ASC`,
    [id]
  );

  let imported = 0;
  let failed = 0;

  for (const r of validRows) {
    const parsed = imp.schema.safeParse(r.raw);
    if (!parsed.success) {
      failed += 1;
      continue;
    }
    try {
      await tx(async (client) => {
        let existingInternalId = null;
        if (parsed.data.external_id) {
          const { rows: ext } = await client.query(
            `SELECT internal_id FROM import_external_ids
             WHERE entity_type = $1 AND external_system = $2 AND external_id = $3`,
            [job.entity_type, job.external_system, parsed.data.external_id]
          );
          existingInternalId = ext[0]?.internal_id ?? null;
        }

        const targetId = await imp.commit(client, {
          hotelId: job.hotel_id,
          data: parsed.data,
          existingInternalId,
          actor,
          externalSystem: job.external_system,
        });

        if (parsed.data.external_id && !existingInternalId) {
          await client.query(
            `INSERT INTO import_external_ids (entity_type, external_system, external_id, internal_id, job_id)
             VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (entity_type, external_system, external_id) DO NOTHING`,
            [job.entity_type, job.external_system, parsed.data.external_id, targetId, id]
          );
        }

        await client.query(
          `UPDATE import_rows SET status = 'imported', target_id = $3 WHERE job_id = $1 AND row_no = $2`,
          [id, r.row_no, targetId]
        );
      });
      imported += 1;
    } catch (err) {
      failed += 1;
      await query(
        `UPDATE import_rows SET status = 'invalid', errors = $3::jsonb WHERE job_id = $1 AND row_no = $2`,
        [id, r.row_no, JSON.stringify([err?.message || 'Commit error'])]
      );
    }
  }

  const finalStatus = failed === validRows.length && validRows.length > 0 ? 'failed' : 'completed';
  const { rows: done } = await query(
    `UPDATE import_jobs
     SET mode = 'commit', status = $2, imported_rows = $3,
         invalid_rows = invalid_rows + $4, finished_at = NOW()
     WHERE id = $1
     RETURNING id, hotel_id, entity_type, status, total_rows, valid_rows, invalid_rows, imported_rows, finished_at`,
    [id, finalStatus, imported, failed]
  );

  await writeAuditLog({ actorId: actor.id, action: 'import.commit', entity: 'import_job', entityId: id, hotelId: job.hotel_id, meta: { imported, failed } });
  return done[0];
}

export async function rollbackImportJob(id, actor) {
  const job = await getImportJob(id);
  if (job.status !== 'completed') {
    throw new AppError(409, `Only completed import jobs can be rolled back (current: ${job.status})`);
  }
  const imp = IMPORTERS[job.entity_type];

  const deletedCount = await tx(async (client) => {
    const { rows: extRows } = await client.query(
      `SELECT internal_id FROM import_external_ids WHERE job_id = $1`, [id]
    );
    const ids = extRows.map((e) => e.internal_id);
    if (ids.length > 0) {
      try {
        await client.query(imp.rollbackSql, [ids]);
      } catch (err) {
        if (err?.code === '23503') {
          throw new AppError(409, 'Rollback blocked because dependent records exist');
        }
        throw err;
      }
      await client.query(`DELETE FROM import_external_ids WHERE job_id = $1`, [id]);
    }
    await client.query(`UPDATE import_jobs SET status = 'rolled_back' WHERE id = $1`, [id]);
    return ids.length;
  });

  await writeAuditLog({ actorId: actor.id, action: 'import.rollback', entity: 'import_job', entityId: id, hotelId: job.hotel_id, meta: { rolled_back_records: deletedCount } });
  return { id, status: 'rolled_back', rolled_back_records: deletedCount };
}
